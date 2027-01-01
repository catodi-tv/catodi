// Podcasts (boards DeskPodcasts, PodcastShowDesk): the profile's podcasts and a feed address to subscribe to. The
// server fetches every feed and episode itself. First the newest episodes of all of them. From 1200 px the list and what
// is open sit side by side.
import {
  Button,
  color,
  Field,
  Focusable,
  Icon,
  Notice,
  type PressState,
  radius,
  space,
  stateFill,
  type,
} from "@catodi/ui-core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { router } from "expo-router";
import { useState } from "react";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { errorKey, music } from "../src/api";
import { LatestEpisodes } from "../src/episodes";
import { t } from "../src/i18n";
import { type Podcast, PodcastShow } from "../src/podcast-show";
import { sideBySide } from "../src/podcasts";
import { podcastsQuery } from "../src/shell";
import { Cover, Failed, ListSkeleton, Scroll, useOnce } from "../src/ui";

export type { Podcast };

export default function Podcasts() {
  const { width } = useWindowDimensions();
  const qc = useQueryClient();
  const [feed, setFeed] = useState("");
  // The server's refusal of this address, under the field until it is edited (MUS-17: a toast was gone too soon).
  const [refused, setRefused] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const q = useQuery(podcastsQuery);
  // Off on this server (podcasts.enabled): what is stored still plays, nothing new can be added.
  const off = q.data?.enabled === false;
  const wide = sideBySide(width);
  const items = q.data?.items ?? [];
  const open = (id: string) => (wide ? setPicked(id) : router.navigate(`/podcast/${id}` as never));
  const shown = wide ? items.find((p) => p.id === picked) : undefined;
  const latest = wide && !shown;
  const { busy, once } = useOnce();
  const subscribe = once(async () => {
    try {
      const p = await music<Podcast>("POST", "/api/v1/me/podcasts", { feedUrl: feed.trim() });
      setFeed("");
      setAdding(false);
      qc.invalidateQueries({ queryKey: ["podcasts"] });
      open(p.id);
    } catch (e) {
      setRefused(t(errorKey(e)));
    }
  });
  const isFeed = /^https?:\/\//.test(feed.trim());
  const field = !off && (adding || (q.data && !items.length)) && (
    <View style={styles.add}>
      <Field
        label={t("musicFeedAddress")}
        value={feed}
        onChangeText={(v) => {
          setFeed(v);
          setRefused(null);
        }}
        keyboardType="url"
        autoCapitalize="none"
        // Plain words ("planet money") left Subscribe greyed out without a word why (tour M35).
        error={feed.trim() && !isFeed ? t("musicFeedPaste") : refused}
        onSubmitEditing={() => isFeed && subscribe()}
      />
      <View style={styles.buttons}>
        <Button label={t("musicSubscribe")} primary disabled={busy || !isFeed} onPress={subscribe} />
      </View>
    </View>
  );
  const list = (
    <View style={[styles.col, wide && styles.listCol]}>
      <Text role="heading" aria-level={1} style={[type.t1, { fontSize: width < 768 ? 26 : 30 }]}>
        {t("musicYourPodcasts")}
      </Text>
      {q.error ? <Failed compact q={q} /> : null}
      {q.isPending ? <ListSkeleton rows={3} height={72} /> : null}
      <View style={styles.list}>
        {items.length ? (
          <Focusable
            accessibilityRole="link"
            aria-current={latest ? "true" : undefined}
            onPress={() => (wide ? setPicked(null) : router.navigate("/podcast/new" as never))}
            style={(s: PressState) => [
              styles.row,
              { backgroundColor: stateFill(latest ? color.glowFill : color.ink2, color.cream, s) },
            ]}
          >
            <View style={styles.newIcon}>
              <Icon name="list" tint={color.amber} />
            </View>
            <View style={styles.grow}>
              <Text style={type.label}>{t("musicNewEpisodes")}</Text>
              <Text style={type.meta}>{t("musicNewEpisodesNote")}</Text>
            </View>
          </Focusable>
        ) : null}
        {items.map((p) => (
          <Focusable
            key={p.id}
            accessibilityRole="link"
            aria-label={p.title}
            aria-current={shown?.id === p.id ? "true" : undefined}
            onPress={() => open(p.id)}
            style={(s: PressState) => [
              styles.row,
              { backgroundColor: stateFill(shown?.id === p.id ? color.glowFill : color.ink2, color.cream, s) },
            ]}
          >
            <Cover art={p.artUrl ? { url: p.artUrl, seedColor: null } : null} size={48} title={p.title} />
            <View style={styles.grow}>
              <Text style={type.label}>{p.title}</Text>
              <Text style={type.meta}>
                {[p.author, t("musicEpisodesCount", { n: p.episodes, unplayed: p.unplayed })]
                  .filter(Boolean)
                  .join(" · ")}
              </Text>
              {p.lastError ? <Text style={[type.meta, { color: color.danger }]}>{t("musicFeedDown")}</Text> : null}
            </View>
          </Focusable>
        ))}
        {q.data && !items.length && !off ? <Text style={type.meta}>{t("musicNoPodcasts")}</Text> : null}
      </View>
      {off ? <Notice text={t("podcast.off")} /> : null}
      {off
        ? null
        : field || (
            <View style={styles.list}>
              <Button label={`+ ${t("musicAddFeed")}`} variant="outline" onPress={() => setAdding(true)} />
            </View>
          )}
    </View>
  );
  return (
    <Scroll width={width}>
      {wide ? (
        <View style={styles.cols}>
          {list}
          {shown ? (
            <PodcastShow
              key={shown.id}
              pc={shown.id}
              onOpen={setPicked}
              onGone={() => {
                setPicked(null);
                qc.invalidateQueries({ queryKey: ["podcasts"] });
              }}
            />
          ) : items.length ? (
            <LatestEpisodes />
          ) : null}
        </View>
      ) : (
        list
      )}
    </Scroll>
  );
}

const styles = StyleSheet.create({
  cols: { flexDirection: "row", gap: space[8], alignItems: "flex-start" },
  col: { gap: space[4] },
  listCol: { width: 360 },
  list: { gap: space[2], maxWidth: 640 },
  row: {
    minHeight: 64,
    flexDirection: "row",
    alignItems: "center",
    gap: space[3],
    paddingHorizontal: space[4],
    paddingVertical: space[2],
    borderRadius: radius.md,
  },
  newIcon: { width: 48, height: 48, alignItems: "center", justifyContent: "center" },
  grow: { flex: 1, gap: 2 },
  add: { gap: space[3], maxWidth: 560 },
  buttons: { flexDirection: "row", alignSelf: "flex-start" },
});
