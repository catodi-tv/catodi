// Favourites (MUSIC-37): the profile's hearted songs, albums and artists as three tabs, newest liked first or by the
// sort menu (most played, popularity, newest release, A–Z); the artists' tab also has the ones it follows, newest first. Tab and sort live in the address (`?tab=albums&sort=title`), so Home's
// "Deine Alben · Alle zeigen" lands on the albums and a reload keeps the order.
import { Button, type MenuAt, MenuPopover, space, type } from "@catodi/ui-core";
import { useInfiniteQuery } from "@tanstack/react-query";
import { router, useLocalSearchParams } from "expo-router";
import { type ComponentRef, type ReactNode, useRef, useState } from "react";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { type Album, type Artist, music, type Page, type Track } from "../src/api";
import { Chips } from "../src/chips";
import { t } from "../src/i18n";
import { TrackListPage } from "../src/tracklist";
import { AlbumCard, ArtistCard, DetailSkeleton, Failed, Head, Scroll } from "../src/ui";

type Tab = "songs" | "albums" | "artists";
type Sort = "liked" | "played" | "popular" | "released" | "title";
const SORTS: [Sort, () => string][] = [
  ["liked", () => t("musicSortLiked")],
  ["played", () => t("musicSortPlayed")],
  ["popular", () => t("musicSortPopularity")],
  ["released", () => t("musicSortReleased")],
  ["title", () => t("musicSortAZ")],
];

function Tabs({ tab, sort }: { tab: Tab; sort: Sort }) {
  const btn = useRef<ComponentRef<typeof View>>(null);
  const [menuAt, setMenuAt] = useState<MenuAt | null>(null);
  return (
    <View style={styles.tabs}>
      <Chips<Tab>
        label={t("musicLiked")}
        value={tab}
        onChange={(v) => router.setParams({ tab: v === "songs" ? undefined : v })}
        options={[
          { value: "songs", label: t("musicSongs") },
          { value: "albums", label: t("musicAlbums") },
          { value: "artists", label: t("musicArtists") },
        ]}
      />
      {/* The artists' tab is two lists of a few cards: nothing to sort. */}
      {tab === "artists" ? null : (
        <View ref={btn} collapsable={false}>
          <Button
            label={SORTS.find(([k]) => k === sort)?.[1]() ?? ""}
            icon="down"
            variant="outline"
            onPress={() =>
              btn.current?.measureInWindow((x, y, w, h) => setMenuAt({ x: x + w, y: y + h + 4, from: "button" }))
            }
          />
        </View>
      )}
      <MenuPopover
        label={t("musicSortBy")}
        at={menuAt}
        onClose={() => setMenuAt(null)}
        sections={[
          {
            items: SORTS.map(([k, label]) => ({
              label: label(),
              selected: k === sort,
              onPress: () => router.setParams({ sort: k === "liked" ? undefined : k }),
            })),
          },
        ]}
      />
    </View>
  );
}

/** The paths are the keys src/taste.ts refreshes after a heart. */
const ALBUMS = "/api/v1/me/favourites/album";
const ARTISTS = "/api/v1/me/favourites/artist";

/** A paged list of cards. */
function useCards<T>(key: string[], path: string, query: { sort?: Sort } = {}) {
  const q = useInfiniteQuery({
    queryKey: key,
    initialPageParam: "",
    getNextPageParam: (p: Page<T>) => p.nextCursor ?? undefined,
    queryFn: ({ pageParam }) =>
      music<Page<T>>("GET", path, undefined, { ...query, limit: 60, cursor: pageParam || undefined }),
  });
  return { q, items: q.data?.pages.flatMap((p) => p.items) ?? [] };
}

/** The tabs and the heading the two card tabs share, and their grid: two columns on phones (as the Library), else 176px. */
function CardsPage({ tab, sort, title, children }: { tab: Tab; sort: Sort; title: string; children: ReactNode }) {
  const { width } = useWindowDimensions();
  const phone = width < 768;
  return (
    <Scroll width={width}>
      <Tabs tab={tab} sort={sort} />
      <Text
        role="heading"
        aria-level={1}
        style={[type.display, { fontSize: phone ? 30 : 48, lineHeight: phone ? 34 : 52 }]}
      >
        {title}
      </Text>
      {children}
    </Scroll>
  );
}

function Grid<T extends { id: string }>({
  cards: { q, items },
  card,
}: {
  cards: ReturnType<typeof useCards<T>>;
  card: (item: T, width: number) => ReactNode;
}) {
  const { width } = useWindowDimensions();
  const phone = width < 768;
  const size = phone ? Math.floor((width - 3 * space[4]) / 2) : 176;
  return (
    <>
      <View style={[styles.grid, { gap: phone ? space[4] : space[6] }]}>{items.map((i) => card(i, size))}</View>
      {q.hasNextPage ? (
        <Button
          label={t("musicShowMore")}
          variant="outline"
          onPress={() => q.fetchNextPage()}
          disabled={q.isFetchingNextPage}
        />
      ) : null}
    </>
  );
}

const useLoadingCards = () => {
  const { width } = useWindowDimensions();
  return <DetailSkeleton width={width} cover={width < 768 ? 160 : 200} />;
};

function LikedAlbums({ sort }: { sort: Sort }) {
  const albums = useCards<Album>([ALBUMS, sort], ALBUMS, { sort });
  const loading = useLoadingCards();
  if (!albums.q.data) return albums.q.error ? <Failed q={albums.q} /> : loading;
  return (
    <CardsPage tab="albums" sort={sort} title={t("musicLikedAlbums")}>
      {!albums.items.length ? <Text style={type.meta}>{t("musicLikedAlbumsEmpty")}</Text> : null}
      <Grid cards={albums} card={(a, width) => <AlbumCard key={a.id} album={a} width={width} />} />
    </CardsPage>
  );
}

function LikedArtists() {
  const follows = useCards<Artist>(["follows", "list"], "/api/v1/me/follows");
  const liked = useCards<Artist>([ARTISTS], ARTISTS);
  const loading = useLoadingCards();
  const failed = [follows.q, liked.q].find((q) => !q.data && q.error);
  if (failed) return <Failed q={failed} />;
  if (!follows.q.data || !liked.q.data) return loading;
  return (
    <CardsPage tab="artists" sort="liked" title={t("musicArtists")}>
      {!follows.items.length && !liked.items.length ? (
        <Text style={type.meta}>{t("musicLikedArtistsEmpty")}</Text>
      ) : null}
      {(
        [
          [t("musicFollowedArtists"), follows],
          [t("musicLikedArtists"), liked],
        ] as const
      ).map(([title, cards]) =>
        cards.items.length ? (
          <View key={title} style={styles.section}>
            <Head title={title} />
            <Grid cards={cards} card={(a, width) => <ArtistCard key={a.id} artist={a} width={width} />} />
          </View>
        ) : null,
      )}
    </CardsPage>
  );
}

export default function Liked() {
  const params = useLocalSearchParams<{ tab?: string; sort?: string }>();
  const sort = SORTS.find(([k]) => k === params.sort)?.[0] ?? "liked";
  if (params.tab === "albums") return <LikedAlbums sort={sort} />;
  if (params.tab === "artists") return <LikedArtists />;
  return (
    <TrackListPage<Track>
      title={t("musicLikedSongs")}
      icon="heart"
      path="/api/v1/me/favourites/track"
      query={{ sort }}
      trackOf={(tr) => tr}
      empty={t("musicLikedEmpty")}
      top={<Tabs tab="songs" sort={sort} />}
    />
  );
}

const styles = StyleSheet.create({
  tabs: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space[3] },
  section: { gap: 14 },
  grid: { flexDirection: "row", flexWrap: "wrap" },
});
