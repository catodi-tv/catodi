// Admin → one health count: the files, albums or playlists behind it (`?kind=`), only to read. An assistant fixes them
// (MCP music_health names the same ones).
import { Button, color, Icon, Row, type } from "@catodi/ui-core";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";
import { Text, View } from "react-native";
import { type HealthIssue, healthLines } from "../../src/admin";
import { AdminSubPage } from "../../src/admin-page";
import { music, type Page } from "../../src/api";
import { HEALTH } from "../../src/health-counts";
import { t } from "../../src/i18n";
import { go } from "../../src/shell";
import { Failed, ListSkeleton } from "../../src/ui";

/** The server's codes in an issue's detail. */
const WORDS = {
  title: "musicSortTitle",
  artist: "musicArtistKicker",
  album: "musicKindAlbum",
  "same-audio": "musicHealthSameAudio",
  "same-album-position": "musicHealthSamePlace",
} as const;

export default function Health() {
  const params = useLocalSearchParams<{ kind?: string }>();
  const kind = params.kind && params.kind in HEALTH ? (params.kind as keyof typeof HEALTH) : "untagged";
  const q = useInfiniteQuery({
    queryKey: ["admin", "health", kind],
    initialPageParam: "",
    getNextPageParam: (p: Page<HealthIssue>) => p.nextCursor ?? undefined,
    queryFn: ({ pageParam }) =>
      music<Page<HealthIssue>>("GET", "/api/v1/music-health/issues", undefined, {
        kind,
        limit: 50,
        cursor: pageParam || undefined,
      }),
  });
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  const words = (codes: string[]) => codes.map((c) => (c in WORDS ? t(WORDS[c as keyof typeof WORDS]) : c)).join(", ");
  return (
    <AdminSubPage title={t(HEALTH[kind])} back="/admin">
      {q.error ? <Failed compact q={q} /> : null}
      {q.isPending ? <ListSkeleton rows={6} height={64} /> : null}
      {q.data && !items.length ? <Text style={type.body}>{t("musicHealthNone")}</Text> : null}
      {items.map((i) => {
        const { title, codes, lines } = healthLines(i);
        const why = codes.length
          ? kind === "untagged"
            ? t("musicHealthMissing", { tags: words(codes) })
            : words(codes)
          : "";
        const { albumId } = i;
        return (
          <Row
            key={i.id}
            title={title}
            detail={[...lines, why].filter(Boolean).join("\n")}
            end={albumId ? <Icon name="next" tint={color.sand} /> : null}
            onPress={albumId ? () => go(`/album/${albumId}`) : undefined}
          />
        );
      })}
      {q.hasNextPage ? (
        <View style={{ alignSelf: "flex-start" }}>
          <Button
            label={t("musicShowMore")}
            variant="outline"
            disabled={q.isFetchingNextPage}
            onPress={() => q.fetchNextPage()}
          />
        </View>
      ) : null}
    </AdminSubPage>
  );
}
