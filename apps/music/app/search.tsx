// Search (board DeskSearch): one field, then artists, albums and songs from the library, best first, and the
// profile's playlists and podcasts by name. "All" shows the first of each, a kind's own tab all of it, more as it
// scrolls. A song plays the found songs from there. Below, what the download app or MusicBrainz finds and the library
// lacks, to request (albums, songs or artists, one kind at a time), for people who may request.
import {
  Button,
  Choice,
  color,
  Empty,
  Focusable,
  hoverOutline,
  Icon,
  isTV,
  linkPress,
  radius,
  Skeleton,
  space,
  type,
  useMountFocus,
  useNear,
} from "@catodi/ui-core";
import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { router, useIsFocused, useLocalSearchParams } from "expo-router";
import { type ReactNode, useEffect, useState } from "react";
import { ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from "react-native";
import { type Album, type Artist, music, type SearchResult, type Track } from "../src/api";
import { Chips } from "../src/chips";
import { t } from "../src/i18n";
import { cardHeight, LongList, songHeight, useCardGrid } from "../src/longlist";
import { usePlayer } from "../src/player";
import { type MusicKind, Requestables } from "../src/requests";
import { finds, topResult } from "../src/search";
import { go, podcastsQuery, TabTitle, useRequestKinds, useToast } from "../src/shell";
import {
  AlbumByline,
  AlbumCard,
  ArtistCard,
  albumMeta,
  albumSource,
  artistSource,
  Byline,
  CardPlay,
  Cover,
  Failed,
  Head,
  ListSkeleton,
  loaded,
  playFrom,
  Scroll,
  Shelf,
  SquareCard,
  TrackRow,
  trackArtists,
  useTrackRows,
} from "../src/ui";
import { type Playlist, PlaylistCard } from "./playlists";

/** The kinds the server searches, a page at a time. */
type Kind = "artists" | "albums" | "tracks";
type Hit = Artist | Album | Track;
type Tab = "all" | Kind | "playlists" | "podcasts";
const PAGE = 50;
/** Where a song of the results plays: all the songs found. */
const foundSongs = (q: string) => ({
  list: { path: "/api/v1/search/tracks/ids", query: { q } },
  ctx: { kind: "search" as const, id: null, title: q },
});

export default function Search() {
  const params = useLocalSearchParams<{ q?: string }>();
  const { width } = useWindowDimensions();
  const phone = width < 768;
  // Once: a width change must not re-focus. Not on a TV: the TV keyboard would cover the page; selecting opens it.
  const [focusAtMount] = useState(() => !phone && !isTV);
  const field = useMountFocus(focusAtMount);
  // A field still focused under the next page made its ScrollView spend the first tap on blurring it (AND-4).
  const focused = useIsFocused();
  useEffect(() => {
    if (!focused) field.current?.blur();
  }, [focused, field]);
  const player = usePlayer();
  const toast = useToast();
  const [kind, setKind] = useState<MusicKind>("album");
  const [text, setText] = useState(params.q ?? "");
  const [q, setQ] = useState(text.trim());
  // A new `q` from outside (the header, Back, a link) replaces the words; our own write-back below does not.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a changed address counts, not a changed q
  useEffect(() => {
    if (params.q !== undefined && params.q !== q) setText(params.q);
  }, [params.q]);
  // The address follows what is on screen (replaced, not pushed), so reload, Back and a shared link show it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only our own new q writes, never an address change
  useEffect(() => {
    if ((params.q ?? "") !== q) router.setParams({ q: q || undefined });
  }, [q]);
  useEffect(() => {
    const id = setTimeout(() => setQ(text.trim()), 250);
    return () => clearTimeout(id);
  }, [text]);
  const r = useQuery({
    queryKey: ["search", q],
    enabled: q.length > 0,
    queryFn: () => music<SearchResult>("GET", "/api/v1/search", undefined, { q, limit: 12 }),
    // The last results stay (dimmed) while the next words' results are on their way: no flash of skeletons per key.
    placeholderData: keepPreviousData,
  });
  const card = phone ? 140 : 164;
  const grid = useCardGrid();
  const pad = phone ? space[4] : space[8];
  const songs = foundSongs(q);
  const res = q ? r.data : undefined;
  const row = useTrackRows(res?.tracks ?? []);
  const top = res && q ? topResult(res, q) : null;
  // The debounce and the call both count: nothing happens for about a second otherwise, with no sign of it.
  const busy = text.trim().length > 0 && (text.trim() !== q || r.isFetching);
  // Playlists and podcasts: the lists the sidebar and their pages have, so only what the profile may see.
  const mine = useQuery({
    queryKey: ["playlists"],
    queryFn: () => music<{ items: Playlist[] }>("GET", "/api/v1/me/playlists"),
  });
  const shows = useQuery(podcastsQuery);
  const playlists = (mine.data?.items ?? []).filter((p) => finds(q, [p.name]));
  const podcasts = (shows.data?.items ?? []).filter((p) => finds(q, [p.title, p.author]));
  const none =
    !busy &&
    res &&
    !res.artists.length &&
    !res.albums.length &&
    !res.tracks.length &&
    !playlists.length &&
    !podcasts.length;
  const [picked, setTab] = useState<Tab>("all");
  const tab =
    (picked === "playlists" && !playlists.length) || (picked === "podcasts" && !podcasts.length) ? "all" : picked;
  const wide = width >= 1024;
  const show = (k: typeof tab) => tab === "all" || tab === k;
  const kinds = useRequestKinds();
  const request = q.length >= 2 && kinds.length > 0;
  // A kind with no target is not offered; the chosen one falls back to the first that has one.
  const asked = kinds.includes(kind) ? kind : (kinds[0] ?? kind);
  return (
    <Scroll width={width}>
      <TabTitle title={t("musicNavSearch")} />
      <View style={styles.field}>
        <Icon name="search" tint={color.sand} />
        <TextInput
          aria-label={t("musicSearchLabel")}
          placeholder={t("musicSearchPlaceholder")}
          placeholderTextColor={color.sand}
          value={text}
          onChangeText={setText}
          ref={field}
          autoCorrect={false}
          style={styles.input}
        />
        {text ? (
          <Focusable
            accessibilityRole="button"
            aria-label={t("musicSearchClear")}
            onPress={() => {
              setText("");
              setQ("");
            }}
            style={styles.clear}
          >
            <Icon name="close" tint={color.sand} />
          </Focusable>
        ) : null}
      </View>
      {!q ? <Text style={type.meta}>{t("musicSearchHint")}</Text> : null}
      {!q && phone ? (
        <View style={{ flexDirection: "row" }}>
          <Button label={t("musicDiscover")} icon="compass" variant="outline" onPress={() => go("/discover")} />
        </View>
      ) : null}
      {res && !none ? (
        // Edge to edge: with playlists and podcasts found too, the tabs are wider than a phone.
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={[styles.tabs, { marginHorizontal: -pad }]}
          contentContainerStyle={{ paddingHorizontal: pad }}
        >
          <Chips<Tab>
            label={t("musicNavSearch")}
            value={tab}
            onChange={setTab}
            options={[
              { value: "all", label: t("musicSearchAll") },
              { value: "artists", label: t("musicArtists") },
              { value: "albums", label: t("musicAlbums") },
              { value: "tracks", label: t("musicSongs") },
              ...(playlists.length ? [{ value: "playlists" as const, label: t("musicPlaylists") }] : []),
              ...(podcasts.length ? [{ value: "podcasts" as const, label: t("musicPodcasts") }] : []),
            ]}
          />
        </ScrollView>
      ) : null}
      {busy && !res ? (
        <View role="status" aria-label={t("musicSearching")} style={styles.section}>
          <Text style={type.meta}>{t("musicSearching")}</Text>
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} delay={0} style={{ height: 56, maxWidth: 640, borderRadius: radius.md }} />
          ))}
        </View>
      ) : null}
      {r.error ? <Failed compact q={r} /> : null}
      {none ? (
        <Empty title={t("musicNoResults", { q })} body={request ? t("musicNoResultsRequest") : undefined} />
      ) : null}
      <View style={[styles.results, busy && res ? { opacity: 0.55 } : null]}>
        {top && tab === "all" ? (
          <View style={[styles.cols, wide && { flexDirection: "row" }]}>
            <View style={[styles.section, wide && { width: 380 }]}>
              <Head title={t("musicTopResult")} />
              <TopCard top={top} />
            </View>
            {res?.tracks.length ? (
              <View style={[styles.section, { flex: 1, minWidth: 0 }]}>
                <Head title={t("musicSongs")} />
                <View>
                  {res.tracks.slice(0, wide ? 5 : 4).map((tr, i) => (
                    <TrackRow
                      key={tr.id}
                      {...row(tr)}
                      cover
                      playing={player.current?.id === tr.id}
                      onPress={() => playFrom(player, toast, songs.list, res.tracks, i, songs.ctx)}
                    />
                  ))}
                </View>
              </View>
            ) : null}
          </View>
        ) : null}
        {res && (tab === "artists" || tab === "albums" || tab === "tracks") ? (
          <Found key={tab} q={q} kind={tab} />
        ) : null}
        {res?.artists.length && tab === "all" ? (
          <View style={styles.section}>
            <Head title={t("musicArtists")} />
            <Shelf label={t("musicArtists")}>
              {res.artists.map((a) => (
                <ArtistCard key={a.id} artist={a} width={card} />
              ))}
            </Shelf>
          </View>
        ) : null}
        {res?.albums.length && tab === "all" ? (
          <View style={styles.section}>
            <Head title={t("musicAlbums")} />
            <Shelf label={t("musicAlbums")}>
              {res.albums.map((a) => (
                <AlbumCard key={a.id} album={a} width={card} />
              ))}
            </Shelf>
          </View>
        ) : null}
        {res && playlists.length && show("playlists") ? (
          <Cards title={t("musicPlaylists")} all={tab === "playlists"}>
            {playlists.map((p) => (
              <PlaylistCard key={p.id} p={p} card={tab === "all" ? card : grid.card} />
            ))}
          </Cards>
        ) : null}
        {res && podcasts.length && show("podcasts") ? (
          <Cards title={t("musicPodcasts")} all={tab === "podcasts"}>
            {podcasts.map((p) => {
              const size = tab === "all" ? card : grid.card;
              return (
                <SquareCard
                  key={p.id}
                  title={p.title}
                  meta={p.author ?? undefined}
                  href={`/podcast/${p.id}`}
                  width={size}
                  art={
                    <Cover
                      art={p.artUrl ? { url: p.artUrl, seedColor: null } : null}
                      size={size}
                      title={p.title}
                      round={radius.md}
                    />
                  }
                />
              );
            })}
          </Cards>
        ) : null}
      </View>
      {request ? (
        <View style={styles.section}>
          <Choice
            label={t("musicSearchKind")}
            value={asked}
            onChange={setKind}
            options={kinds.map((k) => ({ value: k, label: t(KIND_LABEL[k]) }))}
          />
          <Requestables q={q} kind={asked} />
        </View>
      ) : null}
    </Scroll>
  );
}

/** Cards of one kind: a sideways row among the other kinds, a grid on the kind's own tab. */
function Cards({ title, all, children }: { title: string; all: boolean; children: ReactNode }) {
  const { gap } = useCardGrid();
  return (
    <View style={styles.section}>
      <Head title={title} />
      {all ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap }}>{children}</View>
      ) : (
        <Shelf label={title}>{children}</Shelf>
      )}
    </View>
  );
}

/** Everything of one kind the search finds: the next page comes while it scrolls towards the end. */
function Found({ q, kind }: { q: string; kind: Kind }) {
  const { fontScale } = useWindowDimensions();
  const player = usePlayer();
  const toast = useToast();
  const r = useInfiniteQuery({
    queryKey: ["search", q, kind],
    initialPageParam: "",
    getNextPageParam: (p: SearchResult) => p.nextCursor ?? undefined,
    queryFn: ({ pageParam }) =>
      music<SearchResult>("GET", "/api/v1/search", undefined, { q, kind, limit: PAGE, cursor: pageParam || undefined }),
    placeholderData: keepPreviousData,
  });
  // An album found by two of its editions can come on two pages: it shows once.
  const items = [...new Map(r.data?.pages.flatMap((p): Hit[] => p[kind]).map((x) => [x.id, x])).values()];
  const row = useTrackRows(kind === "tracks" ? (items as Track[]) : [], { batch: PAGE });
  const songs = foundSongs(q);
  const grid = useCardGrid();
  const one = kind === "tracks";
  if (!r.data) return r.error ? <Failed compact q={r} /> : <ListSkeleton rows={6} height={56} />;
  if (!items.length) return <Text style={type.meta}>{t("musicNoResults", { q })}</Text>;
  return (
    <>
      <LongList
        count={items.length}
        cols={one ? 1 : grid.cols}
        gap={one ? 0 : grid.gap}
        height={one ? songHeight(fontScale) : cardHeight(grid.card, fontScale, kind === "albums" ? 2 : 1)}
        onShown={(s) => {
          if (s.to >= items.length && r.hasNextPage && !r.isFetching) void r.fetchNextPage();
        }}
      >
        {(i) => {
          const it = items[i];
          if (!it) return null;
          if ("durationMs" in it && "albumId" in it)
            return (
              <View key={it.id} style={{ flex: 1, minWidth: 0 }}>
                <TrackRow
                  {...row(it)}
                  cover
                  playing={player.current?.id === it.id}
                  onPress={() => playFrom(player, toast, songs.list, items as Track[], i, songs.ctx)}
                />
              </View>
            );
          return "title" in it ? (
            <AlbumCard key={it.id} album={it} width={grid.card} />
          ) : (
            <ArtistCard key={it.id} artist={it} width={grid.card} />
          );
        }}
      </LongList>
      {r.isFetchNextPageError ? <Failed compact q={r} /> : null}
    </>
  );
}

/**
 * The best match, by the card rule: cover and name open its page (an album, an artist; a song opens its album), the
 * round play button on the cover plays it (desktop, hover or focus). The artists under the name are links of their
 * own. One Tab stop for the name; the cover is the pointer's larger target for the same link.
 */
function TopCard({ top }: { top: NonNullable<ReturnType<typeof topResult>> }) {
  const player = usePlayer();
  const toast = useToast();
  const { near, events } = useNear();
  const [hot, setHot] = useState(false);
  const [title, meta, href, art] =
    top.kind === "artist"
      ? [top.item.name, t("musicArtistKicker"), `/artist/${top.item.id}`, top.item.art]
      : top.kind === "album"
        ? [top.item.title, albumMeta(top.item), `/album/${top.item.id}`, top.item.art]
        : [top.item.title, trackArtists(top.item), `/album/${top.item.albumId}`, top.item.art];
  const play =
    top.kind === "track"
      ? () => player.play([top.item], 0, { kind: "search", id: null, title })
      : loaded(player, toast, top.kind === "album" ? albumSource(top.item) : artistSource(top.item)).play;
  const open = linkPress(href, () => router.push(href as never));
  const hover = { onHoverIn: () => setHot(true), onHoverOut: () => setHot(false) };
  const round = top.kind === "artist" ? 48 : radius.md;
  return (
    <View style={styles.top} {...events}>
      <Focusable aria-hidden tabIndex={-1} onPress={open} {...hover} style={{ borderRadius: round }}>
        <View style={[{ borderRadius: round }, hot && hoverOutline]}>
          <Cover art={art} size={96} title={title} round={round} initials={top.kind === "artist"} />
        </View>
      </Focusable>
      <View style={{ flex: 1, minWidth: 0, gap: space[1] }}>
        <Focusable
          accessibilityRole="link"
          aria-label={`${title}, ${meta}`}
          {...({ href } as object)}
          onPress={open}
          {...hover}
          style={{ alignSelf: "flex-start", maxWidth: "100%", borderRadius: radius.xs }}
        >
          <Text style={[type.t2, hot && { textDecorationLine: "underline" }]} numberOfLines={2}>
            {title}
          </Text>
        </Focusable>
        {top.kind === "artist" ? (
          <Text style={type.meta}>{meta}</Text>
        ) : top.kind === "album" ? (
          <AlbumByline album={top.item} />
        ) : (
          <Byline artists={top.item.artists.filter((x) => x.role === "main" || x.role === "featured")} />
        )}
      </View>
      <CardPlay
        title={title}
        shown={near}
        onPress={play}
        style={{ left: space[3] + 96 - 44 - space[1], top: space[3] + 96 - 44 - space[1], right: undefined }}
      />
    </View>
  );
}

const KIND_LABEL = { album: "musicAlbums", track: "musicSongs", artist: "musicArtists" } as const;

const styles = StyleSheet.create({
  top: {
    maxWidth: 640,
    flexDirection: "row",
    alignItems: "center",
    gap: space[4],
    padding: space[3],
    borderRadius: radius.md,
    backgroundColor: color.ink2,
  },
  clear: { width: 44, height: 44, alignItems: "center", justifyContent: "center", borderRadius: 9999 },
  field: {
    maxWidth: 640,
    minHeight: 52,
    flexDirection: "row",
    alignItems: "center",
    gap: space[3],
    paddingHorizontal: space[4],
    borderRadius: 9999,
    backgroundColor: color.ink2,
    boxShadow: `inset 0 0 0 1px ${color.line}`,
  },
  input: { ...type.bodyLg, flex: 1, minHeight: 52, color: color.cream },
  section: { gap: 14 },
  results: { gap: space[8] },
  tabs: { flexGrow: 0 },
  cols: { gap: space[8] },
});
