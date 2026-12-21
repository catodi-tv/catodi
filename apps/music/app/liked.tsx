// Favourites (MUSIC-37): the profile's hearted songs and albums as two tabs, newest liked first or by the sort menu
// (most played, newest release, A–Z). Tab and sort live in the address (`?tab=albums&sort=title`), so Home's
// "Deine Alben · Alle zeigen" lands on the albums and a reload keeps the order.
import { Button, type MenuAt, MenuPopover, space, type } from "@catodi/ui-core";
import { useInfiniteQuery } from "@tanstack/react-query";
import { router, useLocalSearchParams } from "expo-router";
import { type ComponentRef, useRef, useState } from "react";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { type Album, music, type Page, type Track } from "../src/api";
import { Chips } from "../src/chips";
import { t } from "../src/i18n";
import { TrackListPage } from "../src/tracklist";
import { AlbumCard, DetailSkeleton, Failed, Scroll } from "../src/ui";

type Tab = "songs" | "albums";
type Sort = "liked" | "played" | "released" | "title";
const SORTS: [Sort, () => string][] = [
  ["liked", () => t("musicSortLiked")],
  ["played", () => t("musicSortPlayed")],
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
        onChange={(v) => router.setParams({ tab: v === "albums" ? "albums" : undefined })}
        options={[
          { value: "songs", label: t("musicSongs") },
          { value: "albums", label: t("musicAlbums") },
        ]}
      />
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

function LikedAlbums({ sort }: { sort: Sort }) {
  const { width } = useWindowDimensions();
  const phone = width < 768;
  const path = "/api/v1/me/favourites/album";
  const q = useInfiniteQuery({
    queryKey: [path, sort],
    initialPageParam: "",
    getNextPageParam: (p: Page<Album>) => p.nextCursor ?? undefined,
    queryFn: ({ pageParam }) =>
      music<Page<Album>>("GET", path, undefined, { sort, limit: 60, cursor: pageParam || undefined }),
  });
  if (!q.data && q.error) return <Failed q={q} />;
  if (!q.data) return <DetailSkeleton width={width} cover={phone ? 160 : 200} />;
  const albums = q.data.pages.flatMap((p) => p.items);
  // Two columns on phones (as the Library), else the Library's 176px cards.
  const card = phone ? Math.floor((width - 3 * space[4]) / 2) : 176;
  return (
    <Scroll width={width}>
      <Tabs tab="albums" sort={sort} />
      <Text
        role="heading"
        aria-level={1}
        style={[type.display, { fontSize: phone ? 30 : 48, lineHeight: phone ? 34 : 52 }]}
      >
        {t("musicLikedAlbums")}
      </Text>
      {!albums.length ? <Text style={type.meta}>{t("musicLikedAlbumsEmpty")}</Text> : null}
      <View style={[styles.grid, { gap: phone ? space[4] : space[6] }]}>
        {albums.map((a) => (
          <AlbumCard key={a.id} album={a} width={card} />
        ))}
      </View>
      {q.hasNextPage ? (
        <Button
          label={t("musicShowMore")}
          variant="outline"
          onPress={() => q.fetchNextPage()}
          disabled={q.isFetchingNextPage}
        />
      ) : null}
    </Scroll>
  );
}

export default function Liked() {
  const params = useLocalSearchParams<{ tab?: string; sort?: string }>();
  const sort = SORTS.find(([k]) => k === params.sort)?.[0] ?? "liked";
  if (params.tab === "albums") return <LikedAlbums sort={sort} />;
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
  grid: { flexDirection: "row", flexWrap: "wrap" },
});
