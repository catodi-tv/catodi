// Nothing is playing (boards DeskEmpty, PhoneEmptyNow): the cat, a plain sentence, "play your daily mix" as the one
// action, and on a phone the last two albums heard.
import { Button, color, Empty, Focusable, linkPress, space, type } from "@catodi/ui-core";
import { useQuery } from "@tanstack/react-query";
import { router } from "expo-router";
import { StyleSheet, Text, View } from "react-native";
import { type HistoryEntry, type Mix, music, type Page, type Track } from "./api.ts";
import { recentOnce } from "./home.ts";
import { t } from "./i18n.ts";
import { usePlayer } from "./player.tsx";
import { useToast } from "./shell.tsx";
import { Cover, loaded } from "./ui.tsx";

export function NothingPlaying({ phone }: { phone: boolean }) {
  const player = usePlayer();
  const toast = useToast();
  const mixes = useQuery({ queryKey: ["mixes"], queryFn: () => music<{ items: Mix[] }>("GET", "/api/v1/me/mixes") });
  const history = useQuery({
    queryKey: ["history"],
    queryFn: () => music<Page<HistoryEntry>>("GET", "/api/v1/me/history", undefined, { limit: 200 }),
  });
  const daily = mixes.data?.items.find((m) => m.kind === "daily");
  const recent = recentOnce(
    (history.data?.items ?? []).map((h) => {
      const tr = h.track as unknown as Track;
      return { id: tr.albumId, title: tr.albumTitle, art: tr.art };
    }),
    2,
  );
  const play = daily
    ? loaded(player, toast, {
        title: t("musicMixDailyTitle"),
        ctx: { kind: "mix", id: daily.id, title: t("musicMixDailyTitle") },
        tracks: async () => (await music<Mix & { tracks: Track[] }>("GET", `/api/v1/me/mixes/${daily.id}`)).tracks,
      }).play
    : null;
  return (
    <View style={styles.page}>
      <Empty
        level={1}
        title={t("musicNothingTitle")}
        body={t("musicNothingBody")}
        action={play ? <Button label={t("musicPlayDaily")} primary onPress={play} /> : undefined}
      />
      {phone && recent.length ? (
        <View style={styles.recent}>
          <Text style={[type.overline, { color: color.dust }]}>{t("musicRecentlyHeard")}</Text>
          {recent.map((a) => (
            <Focusable
              key={a.id}
              accessibilityRole="link"
              aria-label={a.title}
              {...({ href: `/album/${a.id}` } as object)}
              onPress={linkPress(`/album/${a.id}`, () => router.push(`/album/${a.id}` as never))}
              style={styles.row}
            >
              <Cover art={a.art} size={48} title={a.title} />
              <Text style={type.label} numberOfLines={1}>
                {a.title}
              </Text>
            </Focusable>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, justifyContent: "center", padding: space[4], gap: space[6] },
  recent: { gap: space[2], alignSelf: "stretch" },
  row: { minHeight: 56, flexDirection: "row", alignItems: "center", gap: space[3] },
});
