// One podcast (board PodcastShowDesk): title, description, check for new episodes, unsubscribe with an undo, and the
// episodes (all or unplayed) with their progress. The listener never sees where the server keeps files (answer 25).
// An episode plays like a track (usePlayer); one that is not on the server yet is fetched when played.
import { Badge, Button, Choice, color, radius, space, type } from "@catodi/ui-core";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { ago } from "./admin.ts";
import { errorKey, music, type Page } from "./api.ts";
import { lang, t } from "./i18n.ts";
import { usePlayer } from "./player.tsx";
import { type Episode, episodeTrack, fraction, minutesLeft, plain } from "./podcasts.ts";
import { clock } from "./queue.ts";
import { useToast } from "./shell.tsx";
import { Cover, Failed, ListSkeleton, useOnce } from "./ui.tsx";

export type Podcast = {
  id: string;
  title: string;
  author: string | null;
  description: string | null;
  artUrl: string | null;
  feedUrl: string;
  lastRefreshAt: string | null;
  lastError: string | null;
  episodes: number;
  unplayed: number;
};

export function PodcastShow({ pc, onOpen, onGone }: { pc: string; onOpen: (id: string) => void; onGone: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const player = usePlayer();
  const [unplayed, setUnplayed] = useState<"all" | "unplayed">("all");
  const [gone, setGone] = useState<Podcast | null>(null);
  const { busy, once } = useOnce();
  const head = useQuery({
    queryKey: ["podcast", pc],
    queryFn: () => music<Podcast>("GET", `/api/v1/me/podcasts/${pc}`),
    enabled: !gone,
  });
  const eps = useInfiniteQuery({
    queryKey: ["podcast", pc, "episodes", unplayed],
    initialPageParam: "",
    enabled: !gone,
    getNextPageParam: (p: Page<Episode>) => p.nextCursor ?? undefined,
    queryFn: ({ pageParam }) =>
      music<Page<Episode>>("GET", `/api/v1/me/podcasts/${pc}/episodes`, undefined, {
        limit: 50,
        cursor: pageParam || undefined,
        unplayed: unplayed === "unplayed" ? "true" : undefined,
      }),
  });
  const p = head.data;
  const refresh = once(async () => {
    try {
      await music("POST", `/api/v1/me/podcasts/${pc}/refresh`);
      toast(t("musicChecking"));
    } catch (e) {
      toast(t(errorKey(e)));
    }
    qc.invalidateQueries({ queryKey: ["podcast", pc] });
  });
  const play = (p: Podcast, e: Episode) =>
    player.play(
      [
        episodeTrack({
          id: e.id,
          podcastId: p.id,
          title: e.title,
          podcast: p.title,
          author: p.author,
          durationMs: e.durationMs ?? 0,
          explicit: e.explicit,
          artUrl: p.artUrl,
        }),
      ],
      0,
      null,
    );
  const markPlayed = once(async (e: Episode) => {
    try {
      await music("PUT", `/api/v1/me/episodes/${e.id}/progress`, {
        positionMs: e.durationMs ?? 0,
        completed: true,
        updatedAt: new Date().toISOString(),
      });
      qc.invalidateQueries({ queryKey: ["podcast", pc] });
      qc.invalidateQueries({ queryKey: ["podcasts"] });
    } catch (err) {
      toast(t(errorKey(err)));
    }
  });
  const unsubscribe = once(async (x: Podcast) => {
    try {
      await music("DELETE", `/api/v1/me/podcasts/${pc}`);
      setGone(x);
      qc.invalidateQueries({ queryKey: ["podcasts"] });
    } catch (e) {
      toast(t(errorKey(e)));
    }
  });
  const undo = once(async (x: Podcast) => {
    try {
      const again = await music<Podcast>("POST", "/api/v1/me/podcasts", { feedUrl: x.feedUrl });
      qc.invalidateQueries({ queryKey: ["podcasts"] });
      setGone(null);
      onOpen(again.id);
    } catch (e) {
      toast(t(errorKey(e)));
    }
  });
  if (gone)
    return (
      <View style={styles.note}>
        <Text style={type.body}>{t("musicUnsubscribed", { title: gone.title })}</Text>
        <View style={styles.buttons}>
          <Button label={t("musicUndo")} variant="outline" disabled={busy} onPress={() => undo(gone)} />
          <Button label={t("musicPodcasts")} variant="ghost" onPress={onGone} />
        </View>
      </View>
    );
  if (!head.data && head.error) return <Failed q={head} />;
  if (!p) return <ListSkeleton rows={5} height={72} />;
  const items = eps.data?.pages.flatMap((x) => x.items) ?? [];
  const about = plain(p.description);
  // "Play latest": the newest episode that is not finished (else the newest).
  const latest = items.find((e) => !e.progress?.completed) ?? items[0];
  return (
    <View style={styles.show}>
      <View style={styles.facts}>
        <Cover art={p.artUrl ? { url: p.artUrl, seedColor: null } : null} size={160} title={p.title} />
        <Text style={[type.overline, { color: color.sand }]}>{p.author ?? t("musicPodcasts")}</Text>
        <Text role="heading" aria-level={1} style={[type.display, { fontSize: 36 }]}>
          {p.title}
        </Text>
        <Text style={type.meta}>
          {[
            t("musicEpisodesCount", { n: p.episodes, unplayed: p.unplayed }),
            p.lastRefreshAt ? t("musicChecked", { when: ago(p.lastRefreshAt, Date.now(), lang()) }) : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </Text>
        {p.lastError ? <Text style={[type.meta, { color: color.danger }]}>{t("musicFeedDown")}</Text> : null}
        {about ? (
          <Text style={[type.body, { maxWidth: 640 }]} numberOfLines={3}>
            {about}
          </Text>
        ) : null}
        <View style={styles.buttons}>
          {latest ? <Button label={t("musicPlayLatest")} primary onPress={() => play(p, latest)} /> : null}
          <Button label={t("musicCheckNew")} variant="outline" disabled={busy} onPress={refresh} />
          <Button label={t("musicUnsubscribe")} variant="ghost" disabled={busy} onPress={() => unsubscribe(p)} />
        </View>
      </View>
      <Choice
        label={t("musicEpisodes")}
        value={unplayed}
        onChange={setUnplayed}
        options={[
          { value: "all", label: t("musicAll") },
          { value: "unplayed", label: t("musicUnplayed") },
        ]}
      />
      <View style={styles.list}>
        {items.map((e) => {
          const left = minutesLeft(e);
          return (
            <View key={e.id} style={styles.row}>
              <View style={styles.grow}>
                <Text style={type.label} numberOfLines={2}>
                  {e.title}
                </Text>
                <Text style={type.meta}>
                  {[
                    e.publishedAt ? new Date(e.publishedAt).toLocaleDateString(lang(), { dateStyle: "medium" }) : null,
                    left ? t("musicMinLeft", { n: left }) : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </Text>
                {left ? (
                  <View style={styles.bar}>
                    <View style={[styles.barFill, { width: `${fraction(e) * 100}%` }]} />
                  </View>
                ) : null}
              </View>
              {/* Fixed columns: "Mark as played" and "Played" differ in width, and the rows shifted (tour M35). */}
              <View style={styles.mark}>
                {e.progress?.completed ? (
                  <Badge label={t("musicEpisodePlayed")} />
                ) : (
                  <Button label={t("musicMarkPlayed")} variant="ghost" disabled={busy} onPress={() => markPlayed(e)} />
                )}
              </View>
              <Button label={t("musicPlayEpisode")} variant="outline" onPress={() => play(p, e)} />
              <Text style={[type.meta, styles.clock]}>{e.durationMs ? clock(e.durationMs) : ""}</Text>
            </View>
          );
        })}
      </View>
      {eps.hasNextPage ? (
        <Button label={t("musicShowMore")} variant="outline" onPress={() => eps.fetchNextPage()} />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  show: { gap: space[6], flex: 1 },
  facts: { gap: 10 },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: 10, marginTop: space[2] },
  note: { gap: space[3], padding: space[4], borderRadius: radius.md, backgroundColor: color.ink2, maxWidth: 560 },
  list: { gap: space[1], maxWidth: 880 },
  row: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: space[3], minHeight: 64 },
  grow: { flex: 1, minWidth: 200, gap: 4 },
  mark: { width: 200, alignItems: "flex-end" },
  clock: { width: 64, textAlign: "right", fontVariant: ["tabular-nums"] },
  bar: { height: 3, borderRadius: 2, backgroundColor: color.line, maxWidth: 240 },
  barFill: { height: 3, borderRadius: 2, backgroundColor: color.amber },
});
