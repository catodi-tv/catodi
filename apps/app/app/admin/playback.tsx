// Admin → Playback (products/video/reports/spec.md): who plays what now (stop asks again), the problem reports that
// are not solved (the same problem once, with a count) or the solved ones, and every worker's last self-test against the expected results. Now playing refreshes every 10 s.
import { Badge, Choice, color, Empty, Notice, Progress, Row, radius, Section, space, type } from "@catodi/ui-core";
import { router } from "expo-router";
import { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { groupReports } from "../../src/admin";
import { AdminPage } from "../../src/admin-ui";
import { api, call } from "../../src/api";
import { useAction, useLoad } from "../../src/hooks";
import { platformName, t, when } from "../../src/i18n";
import { clock, modeKey, triggerKey } from "../../src/player";
import { Confirm } from "../../src/ui";

type State = "open" | "resolved";

const triggers = (ts: readonly string[]) => ts.map((x) => (triggerKey[x] ? t(triggerKey[x]) : x)).join(", ");

export default function Playback() {
  const now = useLoad(() => call(api().GET("/api/v1/playback-sessions")), []);
  const [state, setState] = useState<State>("open");
  // shortcut: the newest 200, a page's most; add "Show more" when a household has more open at once.
  const reports = useLoad(
    () => call(api().GET("/api/v1/playback-reports", { params: { query: { state, limit: 200 } } })),
    [state],
  );
  const selftests = useLoad(() => call(api().GET("/api/v1/playback/selftests")), []);
  const act = useAction();
  const reloadNow = now.reload;
  useEffect(() => {
    const timer = setInterval(reloadNow, 10_000);
    return () => clearInterval(timer);
  }, [reloadNow]);
  const stop = (ps: string) =>
    act.run(async () => {
      await call(api().POST("/api/v1/playback-sessions/{ps}/stop", { params: { path: { ps } } }));
      now.reload();
    });

  return (
    <AdminPage title={t("adminPlayback")} loading={!now.data && !now.error}>
      <Section title={t("nowPlaying")}>
        {now.data && !now.data.items.length ? <Notice text={t("nowPlayingNone")} /> : null}
        {now.data?.items.map((s) => (
          <View key={s.id} style={styles.card}>
            <View style={styles.text}>
              <Text style={type.t3}>
                {[s.item.titleName, s.item.name !== s.item.titleName ? s.item.name : null]
                  .filter(Boolean)
                  .join(" · ") || s.item.id}
              </Text>
              <Text style={type.meta}>
                {[
                  t("nowPlayingLine", {
                    person:
                      s.profileName && s.profileName !== s.person.name
                        ? `${s.person.name} (${s.profileName})`
                        : s.person.name,
                    device: `${s.device.name} (${platformName(s.device.platform)})`,
                    position: clock(s.positionMs),
                    duration: clock(s.durationMs ?? 0),
                  }),
                  s.paused ? t("nowPlayingPaused") : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </Text>
              <Text style={[type.caption, { color: s.mode === "transcode" ? color.requested : color.available }]}>
                {[t(modeKey[s.mode]), s.worker ? `${s.worker.name} · ${s.worker.backend}` : null]
                  .filter(Boolean)
                  .join(" · ")}
              </Text>
              {/* Progress is a poster's overlay (absolute, 10 px in from the edges): its own strip under the text. */}
              {s.durationMs ? (
                <View style={styles.progress}>
                  <Progress value={s.positionMs / s.durationMs} />
                </View>
              ) : null}
            </View>
            <Confirm label={t("nowPlayingStop")} ask={t("nowPlayingStopAsk")} onConfirm={() => stop(s.id)} />
          </View>
        ))}
      </Section>

      <Section title={t("reportsTitle")}>
        <Choice<State>
          label={t("reportsShow")}
          value={state}
          onChange={setState}
          options={[
            { value: "open", label: t("reportsOpen") },
            { value: "resolved", label: t("reportsSolved") },
          ]}
        />
        {reports.data && !reports.data.items.length ? <Notice text={t("reportsNone")} /> : null}
        {groupReports(reports.data?.items ?? []).map((r) => (
          <Row
            key={r.id}
            title={r.itemName || r.sessionId}
            detail={[
              t("reportLine", {
                person: r.person.name,
                platform: platformName(r.platform),
                when: when(r.createdAt),
                triggers: triggers(r.triggers),
              }),
              [t(modeKey[r.mode as keyof typeof modeKey] ?? "playerModeTranscode"), r.errorCode]
                .filter(Boolean)
                .join(" · "),
              r.ids.length > 1 ? t("reportTimes", { n: r.ids.length, since: when(r.since) }) : null,
              ...r.notes,
            ]
              .filter(Boolean)
              .join("\n")}
            // The player went on by itself after its worker went away: the report says so at a glance.
            end={r.recoveredBy ? <Badge label={t("reportRecovered")} kind="new" /> : undefined}
            onPress={() => router.push({ pathname: "/admin/reports/[rp]", params: { rp: r.id } })}
          />
        ))}
      </Section>

      <Section title={t("selftestTitle")}>
        {selftests.data && !selftests.data.items.length ? <Empty title={t("selftestNone")} /> : null}
        {selftests.data?.items.map((w) => {
          const count = (o: string) => w.cases.filter((c) => c.outcome === o).length;
          const off = w.cases.filter((c) => c.outcome !== c.expected && c.outcome !== "skipped");
          return (
            <Row
              key={w.workerId}
              title={[w.workerName, w.device].filter(Boolean).join(" · ")}
              detail={[
                t("selftestLine", {
                  backend: w.backend,
                  when: w.at ? when(w.at) : t("selftestNever"),
                  pass: count("pass"),
                  fail: count("fail"),
                  unsupported: count("unsupported"),
                }),
                off.length
                  ? t("selftestOff", {
                      // Case ids only; the outcome and code are in the worker's own report, not on every row.
                      cases:
                        off
                          .slice(0, 3)
                          .map((c) => c.id)
                          .join(", ") + (off.length > 3 ? ` +${off.length - 3}` : ""),
                    })
                  : null,
              ]
                .filter(Boolean)
                .join("\n")}
            />
          );
        })}
      </Section>
      <Notice text={act.error ?? now.error ?? reports.error ?? selftests.error ?? null} danger />
    </AdminPage>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space[4],
    padding: space[4],
    borderRadius: radius.md,
    backgroundColor: color.ink2,
  },
  text: { flexGrow: 1, flexShrink: 1, flexBasis: 260, minWidth: 200, gap: space[1] },
  progress: { height: 14, marginHorizontal: -10 },
});
