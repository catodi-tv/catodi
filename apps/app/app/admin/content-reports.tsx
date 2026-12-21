// Admin → Content reports (products/video/reports-content): wrong matches, bad subtitles, audio out of sync… by state.
// An open one is closed as fixed or won't fix with what was done; the reporter sees that in their settings.
import type { Schemas } from "@catodi/client";
import { Button, Choice, Field, Notice, Row, Section } from "@catodi/ui-core";
import { router } from "expo-router";
import { useState } from "react";
import { AdminPage } from "../../src/admin-ui";
import { api, call } from "../../src/api";
import { Pills } from "../../src/cards";
import { useAction, useLoad } from "../../src/hooks";
import { problemKey, reportStateKey } from "../../src/household";
import { t, when } from "../../src/i18n";

type Report = Schemas["ContentReport"];
type State = Report["state"];

export default function ContentReports() {
  const [state, setState] = useState<State>("open");
  const reports = useLoad(
    () => call(api().GET("/api/v1/content-reports", { params: { query: { state, limit: 200 } } })),
    [state],
  );
  return (
    <AdminPage title={t("adminContentReports")}>
      <Choice<State>
        label={t("reportsShow")}
        value={state}
        onChange={setState}
        options={(Object.keys(reportStateKey) as State[]).map((s) => ({ value: s, label: t(reportStateKey[s]) }))}
      />
      {reports.data && !reports.data.items.length ? <Notice text={t("reportsNone")} /> : null}
      {reports.data?.items.map((r) => (
        <One key={r.id} r={r} done={reports.reload} />
      ))}
      <Notice text={reports.error ?? null} danger />
    </AdminPage>
  );
}

function One({ r, done }: { r: Report; done: () => void }) {
  const [resolution, setResolution] = useState("");
  const act = useAction();
  const resolve = (state: "fixed" | "wont-fix") =>
    act.run(async () => {
      await call(
        api().POST("/api/v1/content-reports/{cr}/resolve", {
          params: { path: { cr: r.id } },
          body: { state, resolution: resolution.trim() },
        }),
      );
      done();
    });
  return (
    <Section title={`${r.name} · ${t(problemKey[r.problem])}`}>
      <Row
        title={t("contentLine", { person: r.reporter.name, when: when(r.createdAt) })}
        detail={[r.note, r.resolution].filter(Boolean).join("\n") || undefined}
        onPress={() => router.push({ pathname: "/title/[ti]", params: { ti: r.titleId } })}
      />
      {r.state === "open" ? (
        <>
          <Field label={t("reportResolution")} value={resolution} onChangeText={setResolution} maxLength={1000} />
          <Pills>
            <Button
              label={t("contentFixed")}
              onPress={() => resolve("fixed")}
              disabled={act.busy || !resolution.trim()}
            />
            <Button
              label={t("contentWontFix")}
              onPress={() => resolve("wont-fix")}
              disabled={act.busy || !resolution.trim()}
            />
          </Pills>
          <Notice text={act.error} danger />
        </>
      ) : null}
    </Section>
  );
}
