// Admin → Playback → one report: who, what device, how it was decided and why, the worker, each ffmpeg attempt's
// argv and stderr tail (already redacted by the server), the player's errors; resolve it with what was done. MCP
// `playback_reports` and `playback_diagnose` go deeper.
import type { Key } from "@catodi/i18n";
import { Button, Field, Notice, Row, Section, type } from "@catodi/ui-core";
import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { Platform, StyleSheet, Text } from "react-native";
import { groupReports } from "../../../src/admin";
import { AdminPage } from "../../../src/admin-ui";
import { api, call } from "../../../src/api";
import { useAction, useLoad } from "../../../src/hooks";
import { platformName, t, when } from "../../../src/i18n";
import { modeKey, triggerKey } from "../../../src/player";

export default function Report() {
  const { rp } = useLocalSearchParams<{ rp: string }>();
  const report = useLoad(() => call(api().GET("/api/v1/playback-reports/{rp}", { params: { path: { rp } } })), [rp]);
  const [resolution, setResolution] = useState("");
  const act = useAction();
  const r = report.data;
  // The same problem again (the list shows them as one): solved together.
  const open = useLoad(
    () => call(api().GET("/api/v1/playback-reports", { params: { query: { state: "open", limit: 200 } } })),
    [],
  );
  const same = groupReports(open.data?.items ?? []).find((g) => g.ids.includes(rp))?.ids ?? [rp];
  const resolve = () =>
    act.run(async () => {
      for (const id of same)
        await call(
          api().POST("/api/v1/playback-reports/{rp}/resolve", { params: { path: { rp: id } }, body: { resolution } }),
        );
      report.reload();
    });

  return (
    <AdminPage title={t("reportsTitle")}>
      {r ? (
        <>
          <Row
            title={r.person.name}
            detail={[
              when(r.createdAt),
              r.triggers.map((x) => (triggerKey[x] ? t(triggerKey[x]) : x)).join(", "),
              r.note ? `${t("reportNote")}: ${r.note}` : null,
              r.resolution ? `${t("reportsSolved")}: ${r.resolution}` : null,
            ]
              .filter(Boolean)
              .join("\n")}
          />
          {r.recoveredBy ? (
            <Section title={t("reportRecovered")}>
              <Text style={type.body}>{t("reportRecoveredLine")}</Text>
              {r.recoveredReport ? (
                <Row
                  title={t("reportRecoveredOpen")}
                  detail={r.recoveredBy}
                  onPress={() =>
                    router.push({ pathname: "/admin/reports/[rp]", params: { rp: r.recoveredReport ?? "" } })
                  }
                />
              ) : (
                <Text style={type.meta}>{`${t("reportRecoveredFine")} · ${r.recoveredBy}`}</Text>
              )}
            </Section>
          ) : null}
          <Section title={t("reportDevice")}>
            <Text style={type.body}>
              {[r.client.deviceName, platformName(r.client.platform), r.client.os, r.client.model, r.client.appVersion]
                .filter(Boolean)
                .join(" · ")}
            </Text>
          </Section>
          <Section title={t("reportDecision")}>
            <Text style={type.body}>{t(modeKey[r.decision.mode as keyof typeof modeKey] ?? "playerError")}</Text>
            {r.decision.reasons.map((x) => (
              <Text key={x.code} style={type.meta}>
                {t(`playback.reason.${x.code}` as Key, x.params ?? {})}
              </Text>
            ))}
          </Section>
          {r.worker ? (
            <Section title={t("reportWorker")}>
              <Text style={type.body}>
                {[r.worker.name, r.worker.backend, r.worker.device, r.worker.driver, r.worker.ffmpeg]
                  .filter(Boolean)
                  .join(" · ")}
              </Text>
            </Section>
          ) : null}
          {r.ffmpeg.map((f) => (
            <Section
              key={`${f.jobId}-${f.attempt}`}
              title={t("reportFfmpeg", { n: f.attempt, code: f.exitCode ?? f.signal ?? "?" })}
            >
              <Text selectable style={[type.meta, styles.mono]}>
                {f.argv.join(" ")}
              </Text>
              <Text selectable style={[type.meta, styles.mono]}>
                {f.stderrTail}
              </Text>
            </Section>
          ))}
          {r.player.errors.length ? (
            <Section title={t("reportPlayerErrors")}>
              {r.player.errors.map((e) => (
                <Text key={`${e.code}-${e.message}`} style={type.meta}>
                  {`${e.code}: ${e.message}`}
                </Text>
              ))}
            </Section>
          ) : null}
          {r.state !== "resolved" ? (
            <Section title={t("reportResolve")}>
              {same.length > 1 ? <Text style={type.body}>{t("reportSame", { n: same.length })}</Text> : null}
              <Field label={t("reportResolution")} value={resolution} onChangeText={setResolution} maxLength={2000} />
              <Button label={t("reportResolve")} onPress={resolve} primary disabled={act.busy || !resolution.trim()} />
            </Section>
          ) : null}
        </>
      ) : null}
      <Notice text={act.error ?? report.error ?? null} danger />
    </AdminPage>
  );
}

const styles = StyleSheet.create({
  mono: { fontFamily: Platform.select({ ios: "Menlo", android: "monospace", default: "ui-monospace, monospace" }) },
});
