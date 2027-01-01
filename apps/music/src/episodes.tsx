// Podcast episodes as rows, and the newest ones of every podcast in one list. An episode plays like a track
// (usePlayer) and keeps the queue: it goes in after the current song, the rest follows it.
import {
  Badge,
  Button,
  color,
  Focusable,
  Icon,
  type MenuAt,
  MenuPopover,
  type PressState,
  radius,
  space,
  stateFill,
  type,
} from "@catodi/ui-core";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { type ComponentRef, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { errorKey, music, type Page } from "./api.ts";
import { lengthText } from "./home.ts";
import { lang, t } from "./i18n.ts";
import { usePlayer } from "./player.tsx";
import { type Episode, episodeTrack, fraction, minutesLeft, plain } from "./podcasts.ts";
import { useToast } from "./shell.tsx";
import { Cover, Failed, ListSkeleton, trackMenu, useOnce } from "./ui.tsx";

/** What an episode says about its show (contract `MusicLatestEpisode`). */
type Show = { podcast: string; author: string | null; artUrl: string | null };

/** `cover`: the show's picture and name on the row, for a list of several shows. */
export function EpisodeRow({ e, show, cover = false }: { e: Episode; show: Show; cover?: boolean }) {
  const player = usePlayer();
  const toast = useToast();
  const qc = useQueryClient();
  const [at, setAt] = useState<MenuAt | null>(null);
  const more = useRef<ComponentRef<typeof View>>(null);
  const { once } = useOnce();
  const track = episodeTrack({ ...e, ...show, durationMs: e.durationMs ?? 0 });
  const current = player.queue.items[player.queue.at]?.track.id === e.id;
  const sounding = current && player.playing;
  const left = minutesLeft(e);
  const time = left
    ? t("musicMinLeft", { n: left })
    : e.durationMs
      ? lengthText([e.durationMs], lang())
      : t("musicPlayEpisode");
  const about = plain(e.description);
  const markPlayed = once(async () => {
    try {
      await music("PUT", `/api/v1/me/episodes/${e.id}/progress`, {
        positionMs: e.durationMs ?? 0,
        completed: true,
        updatedAt: new Date().toISOString(),
      });
      qc.invalidateQueries({ queryKey: ["podcast", e.podcastId] });
      qc.invalidateQueries({ queryKey: ["podcasts"] });
    } catch (err) {
      toast(t(errorKey(err)));
    }
  });
  const [queue, ...rest] = trackMenu(track, player, toast);
  const sections = [
    ...(queue ? [queue] : []),
    ...(e.progress?.completed
      ? []
      : [{ items: [{ label: t("musicMarkPlayed"), icon: "check" as const, onPress: () => void markPlayed() }] }]),
    // On the show's own page "Go to podcast" leads nowhere new.
    ...(cover ? rest : rest.slice(1)),
  ];
  return (
    <View style={styles.row}>
      {cover ? <Cover art={track.art} size={56} title={show.podcast} /> : null}
      <View style={styles.grow}>
        <Text style={type.meta} numberOfLines={1}>
          {[
            e.publishedAt ? new Date(e.publishedAt).toLocaleDateString(lang(), { dateStyle: "medium" }) : null,
            cover ? show.podcast : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </Text>
        <Text style={[type.label, current && { color: color.amber }]} numberOfLines={2}>
          {e.title}
        </Text>
        {about ? (
          <Text style={type.meta} numberOfLines={2}>
            {about}
          </Text>
        ) : null}
        <View style={styles.foot}>
          <Button
            label={time}
            name={sounding ? t("musicPause") : `${t("musicPlayCard", { title: e.title })}, ${time}`}
            icon={sounding ? "pause" : "play"}
            variant="outline"
            onPress={() => (sounding ? player.toggle() : player.playNow(track))}
          />
          {left ? (
            <View style={styles.bar}>
              <View style={[styles.barFill, { width: `${fraction(e) * 100}%` }]} />
            </View>
          ) : null}
          {e.progress?.completed ? (
            // In a View: a badge alone sits at the row's top.
            <View>
              <Badge label={t("musicEpisodePlayed")} />
            </View>
          ) : null}
        </View>
      </View>
      <View ref={more} collapsable={false}>
        <Focusable
          accessibilityRole="button"
          aria-label={t("musicTrackMore", { title: e.title })}
          onPress={() =>
            more.current?.measureInWindow((x, y, w, h) =>
              setAt({ x: x + w, y: y + h + space[1], up: y, from: "button" }),
            )
          }
          style={(s: PressState) => [styles.more, { backgroundColor: stateFill("transparent", color.sand, s) }]}
        >
          <Icon name="more" tint={color.sand} />
        </Focusable>
      </View>
      <MenuPopover
        label={t("musicTrackMore", { title: e.title })}
        sections={sections}
        at={at}
        onClose={() => setAt(null)}
      />
    </View>
  );
}

/** What was started and the newest episodes of every podcast. Under the podcasts' key, so their changes reach it. */
export function LatestEpisodes() {
  const q = useInfiniteQuery({
    queryKey: ["podcasts", "latest"],
    initialPageParam: "",
    getNextPageParam: (p: Page<Episode & Show>) => p.nextCursor ?? undefined,
    queryFn: ({ pageParam }) =>
      music<Page<Episode & Show>>("GET", "/api/v1/me/episodes", undefined, {
        limit: 50,
        cursor: pageParam || undefined,
      }),
  });
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <View style={styles.latest}>
      <View style={{ gap: space[1] }}>
        <Text role="heading" aria-level={1} style={type.t1}>
          {t("musicNewEpisodes")}
        </Text>
        <Text style={type.meta}>{t("musicNewEpisodesNote")}</Text>
      </View>
      {q.error ? <Failed compact q={q} /> : null}
      {q.isPending ? <ListSkeleton rows={5} height={96} /> : null}
      <View style={styles.list}>
        {items.map((e) => (
          <EpisodeRow key={e.id} e={e} show={e} cover />
        ))}
      </View>
      {q.data && !items.length ? <Text style={type.body}>{t("musicNewEpisodesNone")}</Text> : null}
      {q.hasNextPage ? (
        <Button
          label={t("musicShowMore")}
          variant="outline"
          disabled={q.isFetchingNextPage}
          onPress={() => q.fetchNextPage()}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  latest: { gap: space[6], flex: 1 },
  list: { gap: space[6], maxWidth: 880 },
  row: { flexDirection: "row", gap: space[3] },
  grow: { flex: 1, gap: 4 },
  foot: { flexDirection: "row", alignItems: "center", gap: space[3], marginTop: space[1] },
  more: { width: 44, height: 44, alignItems: "center", justifyContent: "center", borderRadius: radius.pill },
  bar: { flex: 1, height: 3, borderRadius: 2, backgroundColor: color.line, maxWidth: 240 },
  barFill: { height: 3, borderRadius: 2, backgroundColor: color.amber },
});
