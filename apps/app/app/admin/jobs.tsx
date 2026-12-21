// Admin → Tasks (W14.8): the background jobs with plain names, how far they are, when they started and, for a failed
// one, why. The words are packages/account/admin.ts, the same as in Catodi Music. Refreshes every 10 s.
import { jobLine, jobName, jobStateKey, tidyJobs } from "@catodi/account";
import { Button, Empty, Notice, Row } from "@catodi/ui-core";
import { useEffect } from "react";
import { View } from "react-native";
import { AdminPage, Status } from "../../src/admin-ui";
import { api, call } from "../../src/api";
import { useAction, useLoad } from "../../src/hooks";
import { lang, t } from "../../src/i18n";

export default function Jobs() {
  const list = useLoad(() => call(api().GET("/api/v1/jobs", { params: { query: {} } })), []);
  const act = useAction();
  const reload = list.reload;
  useEffect(() => {
    const timer = setInterval(reload, 10_000);
    return () => clearInterval(timer);
  }, [reload]);
  const jobs = tidyJobs(list.data?.items ?? []);
  const post = (jb: string, what: "run-now" | "cancel") =>
    act.run(async () => {
      await call(
        what === "cancel"
          ? api().POST("/api/v1/jobs/{jb}/cancel", { params: { path: { jb } } })
          : api().POST("/api/v1/jobs/{jb}/run-now", { params: { path: { jb } } }),
      );
      reload();
    });

  return (
    <AdminPage title={t("adminJobs")} loading={!list.data && !list.error}>
      {list.data && !jobs.length ? <Empty title={t("jobsEmpty")} /> : null}
      {jobs.length ? (
        <View style={{ gap: 8 }}>
          {jobs.map((j) => (
            <Row
              key={j.id}
              title={jobName(j.kind, lang())}
              detail={jobLine(j, Date.now(), lang())}
              end={
                <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
                  {j.state === "queued" ? (
                    <Button label={t("jobRunNow")} onPress={() => post(j.id, "run-now")} disabled={act.busy} />
                  ) : null}
                  {j.state === "running" ? (
                    <Button label={t("jobCancel")} onPress={() => post(j.id, "cancel")} danger disabled={act.busy} />
                  ) : null}
                  <View>
                    <Status
                      kind={j.state === "failed" ? "danger" : j.state === "done" ? "ok" : "plain"}
                      text={t(jobStateKey(j.state))}
                    />
                  </View>
                </View>
              }
            />
          ))}
        </View>
      ) : null}
      <Notice text={act.error ?? list.error ?? null} danger />
    </AdminPage>
  );
}
