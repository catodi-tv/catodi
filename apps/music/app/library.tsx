// The library (board Library1900): albums or artists as a grid, newest first, 60 at a time. On phones it also
// leads to what the four tabs leave out (playlists, charts, podcasts, requests, Wrapped), in one sideways row of chips.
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
import { useInfiniteQuery } from "@tanstack/react-query";
import { router, useLocalSearchParams } from "expo-router";
import { type ComponentRef, useEffect, useRef, useState } from "react";
import { ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { type Album, type Artist, isWeb, music, type Page, type Track } from "../src/api";
import { firstOfEach, LETTERS, letterOf, reached, target } from "../src/az";
import { Chips } from "../src/chips";
import { t } from "../src/i18n";
import { usePlayer } from "../src/player";
import { go, MORE, useNav } from "../src/shell";
import { AlbumCard, ArtistCard, Failed, Scroll, TrackRow, useTrackRows } from "../src/ui";

const KINDS = ["albums", "artists", "tracks", "genres"] as const;
type Kind = (typeof KINDS)[number];
type Genre = { id: string; name: string; albumCount: number; trackCount: number };
type Sort = "addedAt" | "title" | "artist" | "year";
/** Newest and year run downwards, names upwards. */
const ORDER: Record<Sort, "asc" | "desc"> = { addedAt: "desc", year: "desc", title: "asc", artist: "asc" };

export default function Library() {
  const { width } = useWindowDimensions();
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
  const q = useInfiniteQuery({
    queryKey: ["library", kind, sort],
    initialPageParam: "",
    getNextPageParam: (p: Page<Album | Artist | Track | Genre>) => p.nextCursor ?? undefined,
    queryFn: ({ pageParam }) =>
      music<Page<Album | Artist | Track | Genre>>(
        "GET",
        `/api/v1/${kind}`,
        undefined,
        kind === "albums"
          ? { sort, order: ORDER[sort], limit: 60, cursor: pageParam || undefined }
          : kind === "artists"
            ? { sort: "name", order: "asc", limit: 60, cursor: pageParam || undefined }
            : { limit: 60, cursor: pageParam || undefined },
      ),
  });
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  const tracks = kind === "tracks" ? (items as Track[]) : [];
  // The A–Z rail: for lists sorted by a name (not newest, year or genres), on desktop.
  const named =
    kind === "artists" || kind === "tracks" || (kind === "albums" && (sort === "title" || sort === "artist"));
  const nameOf = (it: Album | Artist | Track) =>
    "name" in it ? it.name : kind === "albums" && sort === "artist" ? ((it as Album).artists[0]?.name ?? "") : it.title;
  const names = named ? (items as (Album | Artist | Track)[]).map(nameOf) : [];
  const firsts = firstOfEach(names);
  const [goTo, setGoTo] = useState<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: scrolls once the list has grown to the letter
  useEffect(() => {
    if (!isWeb || !goTo) return;
    document
      .getElementById(`az-${goTo === "#" ? "num" : goTo}`)
      ?.scrollIntoView({ block: "start", behavior: "smooth" });
    setGoTo(null);
  }, [goTo]);
  const jump = async (letter: string) => {
    let pages = q.data?.pages ?? [];
    const last = () => {
      const l = pages.at(-1)?.items.at(-1);
      return l ? nameOf(l as Album | Artist | Track) : undefined;
    };
    while (!reached(letter, last()) && pages.at(-1)?.nextCursor) {
      const r = await q.fetchNextPage();
      pages = r.data?.pages ?? pages;
    }
    setGoTo(target(letter, firstOfEach(pages.flatMap((p) => p.items).map((i) => nameOf(i as Album | Artist | Track)))));
  };
  const anchor = (i: number) =>
    named && firsts[letterOf(names[i] ?? "")] === i
      ? { nativeID: `az-${letterOf(names[i] ?? "") === "#" ? "num" : letterOf(names[i] ?? "")}` }
      : {};
  const row = useTrackRows(tracks);
  const sorts: [Sort, string][] = [
    ["addedAt", t("musicSortAdded")],
    ["title", t("musicSortTitle")],
    ["artist", t("musicSortArtist")],
    ["year", t("musicSortYear")],
  ];
  // Cards fill the content width: 2 columns on phones, then about 176px each.
  const content = phone
    ? width - 2 * space[4]
    : width - (width >= 1200 ? 240 : 84) - (width >= 1440 ? 360 : 0) - 2 * space[8] - (named ? RAIL + space[3] : 0);
  const cols = phone ? 2 : Math.max(2, Math.floor((content + space[6]) / (176 + space[6])));
  const gap = phone ? space[4] : space[6];
  const card = Math.floor((content - gap * (cols - 1)) / cols);
  return (
    <Scroll width={width}>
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
          {q.isPending ? (
            // The first page of a tab may take a moment (covers still on their way share the connection).
            <View role="status" aria-label={t("loading")} style={{ gap: space[3] }}>
              {[0, 1, 2, 3, 4, 5].map((i) => (
                <Skeleton key={i} delay={0} style={{ height: 56, borderRadius: radius.md }} />
              ))}
            </View>
          ) : !q.data && q.error ? (
            <Failed compact q={q} />
          ) : !items.length ? (
            <Empty title={t("musicEmptyTitle")} body={t("musicEmptyBody")} />
          ) : kind === "tracks" ? (
            <View>
              {tracks.map((tr, i) => (
                <View key={tr.id} {...anchor(i)}>
                  <TrackRow
                    {...row(tr)}
                    cover
                    playing={player.current?.id === tr.id}
                    onPress={() => player.play(tracks, i, { kind: "tracks", id: null, title: t("musicNavLibrary") })}
                  />
                </View>
              ))}
            </View>
          ) : kind === "genres" ? (
            <View style={[styles.grid, { gap: space[3] }]}>
              {(items as Genre[]).map((g) => (
                <Focusable
                  key={g.id}
                  accessibilityRole="link"
                  aria-label={g.name}
                  {...navLink(`/genre/${g.id}`, go)}
                  style={(s: PressState) => [styles.genre, { backgroundColor: stateFill(color.ink2, color.cream, s) }]}
                >
                  {/* The tile opens the genre's page (MUSIC-36); playing it is a button there, never a plain click. */}
                  <View style={[styles.grow, { gap: 2 }]}>
                    <Text style={type.label} numberOfLines={1}>
                      {g.name}
                    </Text>
                    <Text style={type.meta} numberOfLines={1}>
                      {t("musicTracks", { n: g.trackCount })}
                    </Text>
                  </View>
                  <Icon name="next" size={18} tint={color.sand} />
                </Focusable>
              ))}
            </View>
          ) : (
            <View style={[styles.grid, { gap }]}>
              {(items as (Album | Artist)[]).map((it, i) => (
                <View key={it.id} {...anchor(i)}>
                  {"title" in it ? <AlbumCard album={it} width={card} /> : <ArtistCard artist={it} width={card} />}
                </View>
              ))}
            </View>
          )}
        </View>
        {named && !phone && items.length ? (
          <View role="navigation" aria-label={t("musicAZ")} style={[styles.rail, web({ position: "sticky", top: 0 })]}>
            {LETTERS.map((l) => (
              <Focusable
                key={l}
                accessibilityRole="link"
                aria-label={l}
                onPress={() => void jump(l)}
                style={(s: PressState) => [
                  styles.letter,
                  { backgroundColor: stateFill("transparent", color.cream, s) },
                ]}
              >
                <Text style={[type.caption, { color: l in firsts ? color.sand : color.dust, fontWeight: "700" }]}>
                  {l}
                </Text>
              </Focusable>
            ))}
          </View>
        ) : null}
      </View>
      {q.hasNextPage ? (
        <Button
          label={t("musicShowMore")}
          variant="outline"
          onPress={() => q.fetchNextPage()}
          disabled={q.isFetchingNextPage}
        />
      ) : null}
      <MenuPopover
        label={t("musicSortBy")}
        at={menuAt}
        onClose={() => setMenuAt(null)}
        sections={[{ items: sorts.map(([k, label]) => ({ label, selected: k === sort, onPress: () => setSort(k) })) }]}
      />
    </Scroll>
  );
}

const RAIL = 24;
const web = (props: Record<string, unknown>) => (isWeb ? (props as object) : {});

const styles = StyleSheet.create({
  withRail: { flexDirection: "row", gap: space[3], alignItems: "flex-start" },
  rail: { width: RAIL, alignItems: "center", alignSelf: "flex-start" },
  letter: { width: RAIL, minHeight: 20, alignItems: "center", justifyContent: "center", borderRadius: 6 },
  title: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: space[3] },
  grow: { flex: 1, minWidth: 0 },
  genre: {
    width: 200,
    flexDirection: "row",
    alignItems: "center",
    gap: space[3],
    padding: space[4],
    borderRadius: radius.md,
  },
  grid: { flexDirection: "row", flexWrap: "wrap" },
  yours: { flexDirection: "row", flexWrap: "wrap", gap: space[3] },
  yoursPhone: { flexWrap: "nowrap", paddingHorizontal: space[4] },
  // Edge to edge: the row scrolls under the page's side padding.
  yoursScroll: { marginHorizontal: -space[4], flexGrow: 0 },
});
