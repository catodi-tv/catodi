// Charts (board DeskCharts): ListenBrainz' community Top 100 for a week, month, year or all time, with what the
// library has. A track the library has plays (the chart's tracks the library has are the context); one it lacks can
// have its album requested (the best release group MusicBrainz names for the recording).
import { Button, Choice, color, radius, Switch, space, type } from "@catodi/ui-core";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { router } from "expo-router";
import { useState } from "react";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { ago } from "../src/admin";
import { api, call, errorKey, music, type Track } from "../src/api";
import { lang, t } from "../src/i18n";
import { RequestButton } from "../src/missing";
import { usePlayer } from "../src/player";
import { useMayRequest, useToast } from "../src/shell";
import { Failed, ListSkeleton, Scroll, TrackRow, useTrackRows } from "../src/ui";

type Range = "week" | "month" | "year" | "all";
type Entry = {
  rank: number;
  title: string;
  artist: string;
  recordingMbid: string | null;
  listens: number | null;
  track: Track | null;
};
type Chart = { range: Range; entries: Entry[]; fetchedAt: string | null; stale: boolean };

export default function Charts() {
  const { width } = useWindowDimensions();
  const mayAlbum = useMayRequest("album");
  const player = usePlayer();
  const toast = useToast();
  const [range, setRange] = useState<Range>("week");
  const [mine, setMine] = useState(false);
  const [asked, setAsked] = useState<Set<number>>(new Set());
  const q = useQuery({
    queryKey: ["charts", range],
    queryFn: () => music<Chart>("GET", "/api/v1/charts", undefined, { range }),
    // Another period: the last list stays (dimmed) until its chart is here.
    placeholderData: keepPreviousData,
  });
  const entries = (q.data?.entries ?? []).filter((e) => !mine || e.track);
  const have = entries.flatMap((e) => (e.track ? [e.track] : []));
  const row = useTrackRows(have);
  const plays = (e: Entry) => (e.listens != null ? t("musicPlaysCount", { n: e.listens.toLocaleString(lang()) }) : "");
  const ctx = { kind: "chart" as const, id: range, title: t("musicCommunityTop") };
  const requestAlbum = async (e: Entry) => {
    // No recording ID to look the album up by: the search finds it in the catalogue, by name.
    if (!e.recordingMbid) return router.push({ pathname: "/search", params: { q: `${e.artist} ${e.title}` } });
    try {
      const groups = await music<{ items: { subject: string; titleId: string | null }[] }>(
        "GET",
        `/api/v1/music/recordings/${e.recordingMbid}/release-groups`,
      );
      const best = groups.items.find((g) => !g.titleId);
      if (!best) return toast(t("musicNothingToRequest"));
      await call(api().POST("/api/v1/requests", { body: { subject: best.subject } }));
      setAsked((s) => new Set(s).add(e.rank));
      toast(t("musicRequested"));
    } catch (err) {
      toast(t(errorKey(err)));
    }
  };
  return (
    <Scroll width={width}>
      <View style={styles.head}>
        <Text role="heading" aria-level={1} style={[type.t1, { fontSize: width < 768 ? 26 : 30 }]}>
          {t("musicCommunityTop")}
        </Text>
        <Text style={type.meta}>
          {q.data?.fetchedAt
            ? t("musicChartsFrom", { when: ago(q.data.fetchedAt, Date.now(), lang()) })
            : t("musicChartsSource")}
          {q.data?.stale ? ` · ${t("musicChartsStale")}` : ""}
        </Text>
      </View>
      <View style={styles.filters}>
        <Choice
          label={t("musicCharts")}
          value={range}
          onChange={setRange}
          options={[
            { value: "week", label: t("musicThisWeek") },
            { value: "month", label: t("musicMonth") },
            { value: "year", label: t("musicYear") },
            { value: "all", label: t("musicAllTime") },
          ]}
        />
        <Switch label={t("musicOnlyMine")} value={mine} onChange={setMine} />
        <Text style={type.label} onPress={() => setMine(!mine)}>
          {t("musicOnlyMine")}
        </Text>
      </View>
      {q.error ? <Failed compact q={q} /> : null}
      {q.isPending ? <ListSkeleton /> : null}
      <View role="list" aria-label={t("musicCommunityTop")} style={q.isPlaceholderData ? { opacity: 0.55 } : null}>
        {entries.map((e) =>
          e.track ? (
            <TrackRow
              key={e.rank}
              n={e.rank}
              {...row(e.track)}
              extra={plays(e)}
              playing={player.current?.id === e.track.id}
              onPress={() => player.play(have, have.indexOf(e.track as Track), ctx)}
            />
          ) : (
            <View key={e.rank} role="listitem" style={styles.missing}>
              <Text style={styles.n}>{e.rank}</Text>
              <View style={styles.grow}>
                <Text style={[type.label, { color: color.sand }]} numberOfLines={1}>
                  {e.title}
                </Text>
                <Text style={type.meta} numberOfLines={1}>
                  {[e.artist, plays(e)].filter(Boolean).join(" · ")}
                </Text>
              </View>
              {mayAlbum ? (
                asked.has(e.rank) ? (
                  <Text style={type.meta}>{t("musicRequested")}</Text>
                ) : e.recordingMbid ? (
                  <RequestButton label={t("musicRequestAlbum")} variant="ghost" onSend={() => requestAlbum(e)} />
                ) : (
                  // No recording ID: it only opens the search, nothing to confirm.
                  <Button label={t("musicRequestAlbum")} variant="ghost" onPress={() => requestAlbum(e)} />
                )
              ) : null}
            </View>
          ),
        )}
      </View>
    </Scroll>
  );
}

const styles = StyleSheet.create({
  head: { gap: space[2] },
  filters: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space[3] },
  missing: {
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: color.line,
    borderRadius: radius.sm,
    minHeight: 56,
    flexDirection: "row",
    alignItems: "center",
    gap: space[3],
    paddingHorizontal: space[3],
  },
  n: { width: 24, textAlign: "right", color: color.dust },
  grow: { flex: 1, minWidth: 0 },
});
