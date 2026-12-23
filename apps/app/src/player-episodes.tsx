// The player's episode list (PG-9): a series' seasons as tabs and the season's episodes as the title page's rows
// (watched state, progress), the one playing now marked; a tap plays another episode without leaving the player.
import { Button, color, EpisodeRow, radius, shadow, space, Tabs, type } from "@catodi/ui-core";
import { router } from "expo-router";
import { type ComponentRef, useEffect, useRef, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { serverBase } from "./api.ts";
import { lang, t } from "./i18n.ts";
import { artUrl } from "./library.ts";
import { useSeasonItems, useTitleScreen } from "./screens.ts";
import { episodeView, seasonLabel, shownSeasons } from "./title.ts";

export function EpisodesSheet(p: { titleId: string; season: number; itemId: string; onClose: () => void }) {
  const [season, setSeason] = useState(p.season);
  const s = useTitleScreen(p.titleId, season).data;
  const shown = s?.season;
  // The title screen carries a season's first 60 episodes: the one playing may be further on.
  const rest = useSeasonItems(p.titleId, shown?.number ?? 0, !!shown && shown.total > shown.items.length);
  const first = shown?.items ?? [];
  // The list waits for the whole season when the first part lacks the one playing: it opens there, once.
  const waits = rest.isPending && rest.isEnabled && season === p.season && !first.some((e) => e.id === p.itemId);
  const items = waits ? [] : (rest.data?.items ?? first);
  const list = useRef<ComponentRef<typeof ScrollView>>(null);
  const at = useRef<number | null>(null);
  // Android drops the scroll while a long list is still being built: again until it reports one.
  const scrolled = useRef(false);
  const ready = items.length > 0;
  useEffect(() => {
    if (!ready) return;
    let left = 20;
    const again = setInterval(() => {
      if (scrolled.current || left-- <= 0) clearInterval(again);
      else if (at.current) list.current?.scrollTo({ y: at.current, animated: false });
    }, 100);
    return () => clearInterval(again);
  }, [ready]);
  const played = new Map((rest.data?.played ?? shown?.played ?? []).map((x) => [x.itemId, x]));
  const tabs = s ? shownSeasons(s.seasons, shown?.number, Date.now(), lang(), t) : [];
  return (
    <View role="dialog" aria-label={t("playerEpisodes")} style={styles.sheet}>
      <Text style={[type.overline, { color: color.sand }]}>{t("playerEpisodes")}</Text>
      {tabs.length > 1 ? (
        <Tabs
          label={t("titleSeasons")}
          arrows={{ back: t("rowBack"), next: t("rowNext") }}
          ground={color.ink2}
          items={tabs.map((x) => ({
            label: seasonLabel(x, t),
            current: x.number === shown?.number,
            onPress: () => {
              at.current = null;
              setSeason(x.number);
            },
          }))}
        />
      ) : null}
      {/* By season: another one starts at its top. */}
      <ScrollView
        key={shown?.number}
        ref={list}
        style={styles.list}
        contentContainerStyle={styles.rows}
        scrollEventThrottle={100}
        onScroll={() => {
          scrolled.current = true;
        }}
      >
        {items.map((e) => {
          const now = e.id === p.itemId;
          const v = episodeView(e, s?.nextUp ?? null, s?.defaults.lang ?? null, t, played.get(e.id));
          return (
            <View
              key={e.id}
              // The list opens on the episode playing.
              onLayout={
                now
                  ? (ev) => {
                      at.current = ev.nativeEvent.layout.y;
                      list.current?.scrollTo({ y: at.current, animated: false });
                    }
                  : undefined
              }
            >
              <EpisodeRow
                still={e.still ? artUrl(e.still.url, serverBase()) : null}
                progress={now ? null : v.progress}
                kicker={
                  now && e.number != null
                    ? `${t("episodeKicker", { n: e.number })} · ${t("playerEpisodeNow")}`
                    : v.kicker
                }
                title={v.title}
                meta={v.meta}
                next={now}
                focus={now}
                missing={v.missing}
                onPress={() =>
                  now
                    ? p.onClose()
                    : router.replace({ pathname: "/play/[it]", params: { it: e.id, start: String(v.startMs) } })
                }
              />
            </View>
          );
        })}
      </ScrollView>
      <Button label={t("playerClose")} onPress={p.onClose} icon="close" />
    </View>
  );
}

const styles = StyleSheet.create({
  sheet: {
    gap: space[3],
    padding: space[4],
    borderRadius: radius.lg,
    backgroundColor: color.ink2,
    boxShadow: shadow.float,
    maxHeight: "100%",
    flexShrink: 1,
  },
  list: { flexShrink: 1 },
  rows: { gap: space[2] },
});
