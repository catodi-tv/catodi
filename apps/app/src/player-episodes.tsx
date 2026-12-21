// The player's episode list (PG-9): a series' seasons as tabs and the season's episodes as the title page's rows
// (watched state, progress), the one playing now marked; a tap plays another episode without leaving the player.
import { Button, color, EpisodeRow, radius, shadow, space, Tabs, type } from "@catodi/ui-core";
import { router } from "expo-router";
import { useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { serverBase } from "./api.ts";
import { lang, t } from "./i18n.ts";
import { artUrl } from "./library.ts";
import { useTitleScreen } from "./screens.ts";
import { episodeView, seasonLabel, shownSeasons } from "./title.ts";

export function EpisodesSheet(p: { titleId: string; season: number; itemId: string; onClose: () => void }) {
  const [season, setSeason] = useState(p.season);
  const s = useTitleScreen(p.titleId, season).data;
  const shown = s?.season;
  const played = new Map((shown?.played ?? []).map((x) => [x.itemId, x]));
  const tabs = s ? shownSeasons(s.seasons, shown?.number, Date.now(), lang(), t) : [];
  return (
    <View role="dialog" aria-label={t("playerEpisodes")} style={styles.sheet}>
      <Text style={[type.overline, { color: color.sand }]}>{t("playerEpisodes")}</Text>
      {tabs.length > 1 ? (
        <Tabs
          label={t("titleSeasons")}
          items={tabs.map((x) => ({
            label: seasonLabel(x, t),
            current: x.number === shown?.number,
            onPress: () => setSeason(x.number),
          }))}
        />
      ) : null}
      <ScrollView style={styles.list} contentContainerStyle={styles.rows}>
        {(shown?.items ?? []).map((e) => {
          const now = e.id === p.itemId;
          const v = episodeView(e, s?.nextUp ?? null, s?.defaults.lang ?? null, t, played.get(e.id));
          return (
            <EpisodeRow
              key={e.id}
              still={e.still ? artUrl(e.still.url, serverBase()) : null}
              progress={now ? null : v.progress}
              kicker={
                now && e.number != null ? `${t("episodeKicker", { n: e.number })} · ${t("playerEpisodeNow")}` : v.kicker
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
  },
  list: { flexShrink: 1 },
  rows: { gap: space[2] },
});
