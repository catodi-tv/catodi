// A page that is one paged list of songs (MUSIC-37: Liked songs, Listening history), laid out as a playlist
// (board PlaylistDesk): a tile, the title, the count so far, Play and Shuffle, the rows, "Show more".
import { Button, color, Icon, type IconName, radius, space, type } from "@catodi/ui-core";
import { useInfiniteQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { music, type Page, type Track } from "./api.ts";
import { t } from "./i18n.ts";
import { usePlayer } from "./player.tsx";
import { useToast } from "./shell.tsx";
import { DetailSkeleton, Failed, playFrom, Scroll, shuffleFrom, shuffleList, TrackRow, useTrackRows } from "./ui.tsx";

export function TrackListPage<T>({
  title,
  icon,
  path,
  trackOf,
  extraOf,
  keyOf,
  empty,
  top,
  query,
}: {
  title: string;
  icon: IconName;
  /** A paged route of `T`s; `<path>/ids` gives all of its songs by ID (the play queue). */
  path: string;
  trackOf: (row: T) => Track;
  /** Extra info after the row's artists and album. */
  extraOf?: (row: T) => string;
  /** The row's key when a song can be listed more than once (the history). */
  keyOf?: (row: T) => string;
  empty: string;
  /** Above the head (the Favourites tabs). */
  top?: ReactNode;
  /** More query parameters of the route (the Favourites sort). */
  query?: Record<string, string | undefined>;
}) {
  const { width } = useWindowDimensions();
  const phone = width < 768;
  const player = usePlayer();
  const toast = useToast();
  const q = useInfiniteQuery({
    queryKey: [path, query],
    initialPageParam: "",
    getNextPageParam: (p: Page<T>) => p.nextCursor ?? undefined,
    queryFn: ({ pageParam }) =>
      music<Page<T>>("GET", path, undefined, { ...query, limit: 100, cursor: pageParam || undefined }),
  });
  const rows = q.data?.pages.flatMap((p) => p.items) ?? [];
  const tracks = rows.map(trackOf);
  const row = useTrackRows(tracks);
  if (!q.data && q.error) return <Failed q={q} />;
  if (!q.data) return <DetailSkeleton width={width} cover={phone ? 160 : 200} />;
  const ctx = { kind: "tracks" as const, id: null, title };
  const size = phone ? 160 : 200;
  const list = { path: `${path}/ids`, query };
  const play = (i: number) => playFrom(player, toast, q.hasNextPage ? list : null, tracks, i, ctx);
  return (
    <Scroll width={width}>
      {top}
      <View style={[styles.head, phone && styles.headPhone]}>
        <View style={[styles.tile, { width: size, height: size }]}>
          <Icon name={icon} size={size / 3} tint={color.amber} />
        </View>
        <View style={styles.facts}>
          <Text
            role="heading"
            aria-level={1}
            style={[type.display, { fontSize: phone ? 30 : 48, lineHeight: phone ? 34 : 52 }]}
          >
            {title}
          </Text>
          <Text style={type.meta}>
            {q.hasNextPage ? t("musicTracksMore", { n: rows.length }) : t("musicTracks", { n: rows.length })}
          </Text>
          <View style={styles.buttons}>
            <Button label={t("play")} icon="play" primary large disabled={!tracks.length} onPress={() => play(0)} />
            <Button
              label={t("musicShuffle")}
              icon="shuffle"
              large
              disabled={!tracks.length}
              onPress={() => (q.hasNextPage ? shuffleList(player, toast, list, ctx) : shuffleFrom(player, tracks, ctx))}
            />
          </View>
        </View>
      </View>
      {!rows.length ? <Text style={type.meta}>{empty}</Text> : null}
      <View>
        {rows.map((r, i) => {
          const tr = tracks[i] as Track;
          return (
            <TrackRow
              key={keyOf?.(r) ?? tr.id}
              {...row(tr)}
              cover
              extra={extraOf?.(r)}
              playing={player.current?.id === tr.id}
              onPress={() => play(i)}
            />
          );
        })}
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

const styles = StyleSheet.create({
  head: { flexDirection: "row", alignItems: "flex-end", gap: space[8] },
  headPhone: { flexDirection: "column", alignItems: "flex-start", gap: space[4] },
  tile: { borderRadius: radius.md, backgroundColor: color.ink2, alignItems: "center", justifyContent: "center" },
  facts: { flex: 1, gap: 10, minWidth: 0, maxWidth: "100%" },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: 10, marginTop: space[2] },
});
