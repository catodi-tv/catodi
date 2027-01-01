// The library (board Library1900): albums or artists as a grid, newest first, songs as rows, at their full length:
// what is near the screen is drawn and loaded, 60 at a time, so a letter lands at once in any library. On phones it
// also leads to what the four tabs leave out (playlists, charts, podcasts, requests, Wrapped), in one sideways row of
// chips.
import {
  Button,
  color,
  Empty,
  Focusable,
  Icon,
  type MenuAt,
  MenuPopover,
  navLink,
  type PressState,
  radius,
  Skeleton,
  space,
  stateFill,
  type,
} from "@catodi/ui-core";
import { useQueries, useQuery } from "@tanstack/react-query";
import { router, useLocalSearchParams } from "expo-router";
import { type ComponentRef, useEffect, useRef, useState } from "react";
import { ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { type Album, type Artist, isWeb, music, type Page, type Track } from "../src/api";
import { LETTERS, target } from "../src/az";
import { Chips } from "../src/chips";
import { t } from "../src/i18n";
import { cardGrid, cardHeight, LongList, type LongListRef, type Shown, songHeight } from "../src/longlist";
import { usePlayer } from "../src/player";
import { LetterRail } from "../src/rail";
import { go, MORE, useNav, useToast } from "../src/shell";
import { AlbumCard, ArtistCard, Failed, playFrom, Scroll, shuffleList, TrackRow, useTrackRows } from "../src/ui";

const KINDS = ["albums", "artists", "tracks", "genres"] as const;
type Kind = (typeof KINDS)[number];
type Genre = { id: string; name: string; albumCount: number; trackCount: number };
type Entry = Album | Artist | Track | Genre;
type Index = { total: number; letters: Record<string, number> };
/** Rows per request. */
const PAGE = 60;
/** A list this long gets the letter rail on phones (a shorter one is a few flicks). */
const LONG = 60;
const ALL_SONGS = { path: "/api/v1/tracks/ids" };
type Sort = "addedAt" | "title" | "artist" | "year";
/** Newest and year run downwards, names upwards. */
const ORDER: Record<Sort, "asc" | "desc"> = { addedAt: "desc", year: "desc", title: "asc", artist: "asc" };

export default function Library() {
  const { width, fontScale } = useWindowDimensions();
  const phone = width < 768;
  const more = useNav(MORE);
  // Tab and sort live in the address (replaced, not pushed): a reload, Back from an album and a link keep them.
  const params = useLocalSearchParams<{ tab?: string; sort?: string }>();
  const kind: Kind = KINDS.includes(params.tab as Kind) ? (params.tab as Kind) : "albums";
  const sort: Sort = params.sort && Object.hasOwn(ORDER, params.sort) ? (params.sort as Sort) : "addedAt";
  const setKind = (tab: Kind) => router.setParams({ tab: tab === "albums" ? undefined : tab });
  const setSort = (s: Sort) => router.setParams({ sort: s === "addedAt" ? undefined : s });
  const [menuAt, setMenuAt] = useState<MenuAt | null>(null);
  const sortBtn = useRef<ComponentRef<typeof View>>(null);
  const player = usePlayer();
  const toast = useToast();
  const order = kind === "albums" ? { sort, order: ORDER[sort] } : undefined;
  const index = useQuery({
    queryKey: ["library", kind, order, "index"],
    queryFn: () => music<Index>("GET", "/api/v1/library-index", undefined, { of: kind, sort: order?.sort }),
  });
  const total = index.data?.total ?? 0;
  // What is on the page, and what is asked for: the same while scrolling; on the way through the list (the rail, the
  // scroll bar) only where it stops.
  const [shown, setShown] = useState<Shown>({ from: 0, to: PAGE, inside: false });
  const [want, setWant] = useState<Shown>(shown);
  useEffect(() => {
    const near = shown.from <= want.to && shown.to >= want.from;
    const timer = setTimeout(() => setWant(shown), near ? 0 : 80);
    return () => clearTimeout(timer);
  }, [shown, want]);
  const first = Math.floor(want.from / PAGE);
  const pages = useQueries({
    queries: Array.from({ length: Math.max(1, Math.ceil(want.to / PAGE) - first) }, (_, i) => ({
      queryKey: ["library", kind, order, first + i],
      queryFn: () =>
        music<Page<Entry>>("GET", `/api/v1/${kind}`, undefined, {
          ...order,
          limit: PAGE,
          cursor: first + i ? (first + i) * PAGE : undefined,
        }),
    })),
  });
  const pageOf = (i: number) => pages[Math.floor(i / PAGE) - first];
  const tracks = kind === "tracks" ? (pages.flatMap((p) => p.data?.items ?? []) as Track[]) : [];
  const list = useRef<LongListRef>(null);
  // The A–Z rail: for lists sorted by a name (not newest, year or genres).
  const letters = index.data?.letters ?? {};
  const named = Object.keys(letters).length > 0;
  const jump = (letter: string) => {
    const to = target(letter, letters);
    if (to) list.current?.jump(letters[to] ?? 0);
  };
  const row = useTrackRows(tracks, { batch: PAGE });
  const songs = { kind: "tracks" as const, id: null, title: t("musicNavLibrary") };
  const sorts: [Sort, string][] = [
    ["addedAt", t("musicSortAdded")],
    ["title", t("musicSortTitle")],
    ["artist", t("musicSortArtist")],
    ["year", t("musicSortYear")],
  ];
  const grid = cardGrid(width, named ? RAIL + space[3] : 0);
  const { card } = grid;
  const cols = kind === "tracks" ? 1 : grid.cols;
  const gap = kind === "tracks" ? 0 : kind === "genres" ? space[3] : grid.gap;
  const height =
    kind === "tracks"
      ? songHeight(fontScale)
      : kind === "genres"
        ? Math.max(72, 44 * fontScale + 2 * space[4])
        : cardHeight(card, fontScale, kind === "albums" ? 2 : 1);
  const touchRail = named && (phone || !isWeb) && total > LONG;
  const item = (i: number) => {
    const page = pageOf(i);
    const it = page?.data?.items[i % PAGE];
    const key = it?.id ?? i;
    if (!page?.data || !it)
      return page?.error && i % 8 === 0 ? (
        <Failed key={key} compact q={page} />
      ) : page?.data ? null : (
        <Skeleton
          key={key}
          style={kind === "albums" || kind === "artists" ? { width: card, height: card } : styles.hold}
        />
      );
    if (kind === "tracks")
      return (
        <View key={key} style={styles.grow}>
          <TrackRow
            {...row(it as Track)}
            cover
            playing={player.current?.id === it.id}
            onPress={() =>
              playFrom(player, toast, ALL_SONGS, page.data.items as Track[], i % PAGE, songs, i - (i % PAGE))
            }
          />
        </View>
      );
    if (kind === "genres") return <GenreTile key={key} genre={it as Genre} width={card} />;
    return "title" in it ? (
      <AlbumCard key={key} album={it as Album} width={card} />
    ) : (
      <ArtistCard key={key} artist={it as Artist} width={card} />
    );
  };
  return (
    <Scroll
      width={width}
      over={touchRail ? <LetterRail letters={letters} shown={shown.inside} onLetter={jump} /> : null}
    >
      <View style={styles.title}>
        <Text role="heading" aria-level={1} style={[type.t1, { fontSize: phone ? 26 : 30 }]}>
          {t("musicLibraryTitle")}
        </Text>
        <View style={styles.grow} />
        <Chips
          label={t("musicNavLibrary")}
          value={kind}
          onChange={setKind}
          options={[
            { value: "albums", label: t("musicAlbums") },
            { value: "artists", label: t("musicArtists") },
            { value: "tracks", label: t("musicSongs") },
            { value: "genres", label: t("musicGenres") },
          ]}
        />
        {kind === "albums" ? (
          <View ref={sortBtn} collapsable={false}>
            <Button
              label={sorts.find(([k]) => k === sort)?.[1] ?? ""}
              icon="down"
              variant="outline"
              onPress={() =>
                sortBtn.current?.measureInWindow((x, y, w, h) => setMenuAt({ x: x + w, y: y + h + 4, from: "button" }))
              }
            />
          </View>
        ) : null}
      </View>
      {/* On a phone the shortcuts and what the tabs leave out share one sideways row, so the albums start near the
          top (MUS-10: they started below the fold, half behind the mini player). */}
      <ScrollView
        horizontal={phone}
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={[styles.yours, phone && styles.yoursPhone]}
        style={phone && styles.yoursScroll}
      >
        {kind === "tracks" && total ? (
          <Button
            label={t("musicShuffleAll")}
            icon="shuffle"
            variant="outline"
            onPress={() => void shuffleList(player, toast, ALL_SONGS, songs)}
          />
        ) : null}
        <Button label={t("musicLikedSongs")} icon="heart" variant="outline" onPress={() => go("/liked")} />
        <Button label={t("musicLikedAlbums")} icon="heart" variant="outline" onPress={() => go("/liked?tab=albums")} />
        <Button label={t("musicHistory")} icon="history" variant="outline" onPress={() => go("/history")} />
        {phone
          ? more.map((m) => (
              <Button key={m.href} label={m.label()} icon={m.icon} variant="outline" onPress={() => go(m.href)} />
            ))
          : null}
      </ScrollView>
      <View style={styles.withRail}>
        <View style={styles.grow}>
          {index.isPending ? (
            // The first page of a tab may take a moment (covers still on their way share the connection).
            <View role="status" aria-label={t("loading")} style={{ gap: space[3] }}>
              {[0, 1, 2, 3, 4, 5].map((i) => (
                <Skeleton key={i} delay={0} style={{ height: 56, borderRadius: radius.md }} />
              ))}
            </View>
          ) : !index.data ? (
            <Failed compact q={index} />
          ) : !total ? (
            <Empty title={t("musicEmptyTitle")} body={t("musicEmptyBody")} />
          ) : (
            <LongList
              key={`${kind}|${sort}`}
              ref={list}
              count={total}
              cols={cols}
              gap={gap}
              height={height}
              onShown={setShown}
            >
              {item}
            </LongList>
          )}
        </View>
        {named && !touchRail && !phone ? (
          <View role="navigation" aria-label={t("musicAZ")} style={[styles.rail, web({ position: "sticky", top: 0 })]}>
            {LETTERS.map((l) => (
              <Focusable
                key={l}
                accessibilityRole="link"
                aria-label={l}
                onPress={() => jump(l)}
                style={(s: PressState) => [
                  styles.letter,
                  { backgroundColor: stateFill("transparent", color.cream, s) },
                ]}
              >
                <Text style={[type.caption, { color: l in letters ? color.sand : color.dust, fontWeight: "700" }]}>
                  {l}
                </Text>
              </Focusable>
            ))}
          </View>
        ) : null}
      </View>
      <MenuPopover
        label={t("musicSortBy")}
        at={menuAt}
        onClose={() => setMenuAt(null)}
        sections={[{ items: sorts.map(([k, label]) => ({ label, selected: k === sort, onPress: () => setSort(k) })) }]}
      />
    </Scroll>
  );
}

/** The tile opens the genre's page (MUSIC-36); playing it is a button there, never a plain click. */
const GenreTile = ({ genre, width }: { genre: Genre; width: number }) => (
  <Focusable
    accessibilityRole="link"
    aria-label={genre.name}
    {...navLink(`/genre/${genre.id}`, go)}
    style={(s: PressState) => [styles.genre, { width, backgroundColor: stateFill(color.ink2, color.cream, s) }]}
  >
    <View style={[styles.grow, { gap: 2 }]}>
      <Text style={type.label} numberOfLines={1}>
        {genre.name}
      </Text>
      <Text style={type.meta} numberOfLines={1}>
        {t("musicTracks", { n: genre.trackCount })}
      </Text>
    </View>
    <Icon name="next" size={18} tint={color.sand} />
  </Focusable>
);

const RAIL = 24;
const web = (props: Record<string, unknown>) => (isWeb ? (props as object) : {});

const styles = StyleSheet.create({
  withRail: { flexDirection: "row", gap: space[3], alignItems: "flex-start" },
  rail: { width: RAIL, alignItems: "center", alignSelf: "flex-start" },
  letter: { width: RAIL, minHeight: 20, alignItems: "center", justifyContent: "center", borderRadius: 6 },
  title: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: space[3] },
  grow: { flex: 1, minWidth: 0 },
  genre: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[3],
    padding: space[4],
    borderRadius: radius.md,
  },
  hold: { flex: 1, height: 48, borderRadius: radius.md },
  yours: { flexDirection: "row", flexWrap: "wrap", gap: space[3] },
  yoursPhone: { flexWrap: "nowrap", paddingHorizontal: space[4] },
  // Edge to edge: the row scrolls under the page's side padding.
  yoursScroll: { marginHorizontal: -space[4], flexGrow: 0 },
});
