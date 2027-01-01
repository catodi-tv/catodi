// Admin → Tasks (W14.8): the background jobs with plain names in parts (`splitJobs`): what runs, what comes up and when,
// and how each ended last, failures first. The words and parts are packages/account/admin.ts, the same as in Catodi
// Music. Refreshes every 10 s.
import { jobLine, jobName, jobStateKey, splitJobs } from "@catodi/account";
import { Button, Empty, Notice, Row, Section } from "@catodi/ui-core";
import { useEffect } from "react";
import { AdminPage, Status } from "../../src/admin-ui";
import { api, call } from "../../src/api";
import { useAction, useLoad } from "../../src/hooks";
import { lang, t, when } from "../../src/i18n";

export default function Jobs() {
  const list = useLoad(() => call(api().GET("/api/v1/jobs", { params: { query: {} } })), []);
  const act = useAction();
  const reload = list.reload;
  useEffect(() => {
    const timer = setInterval(reload, 10_000);
    return () => clearInterval(timer);
  }, [reload]);
  const now = Date.now();
  const { running, coming, recent } = splitJobs(list.data?.items ?? [], lang());
  const runNow = (ids: string[]) =>
    act.run(async () => {
      for (const jb of ids) await call(api().POST("/api/v1/jobs/{jb}/run-now", { params: { path: { jb } } }));
      reload();
    });
  const cancel = (jb: string) =>
    act.run(async () => {
      await call(api().POST("/api/v1/jobs/{jb}/cancel", { params: { path: { jb } } }));
      reload();
    });

  return (
    <AdminPage title={t("adminJobs")} loading={!list.data && !list.error}>
      {list.data && !list.data.items.length ? <Empty title={t("jobsEmpty")} /> : null}
      {running.length ? (
        <Section title={t("musicJobRunning")}>
          {running.map((j) => (
            <Row
              key={j.id}
              title={jobName(j.kind, lang())}
              detail={jobLine(j, now, lang())}
              end={<Button label={t("jobCancel")} onPress={() => cancel(j.id)} danger disabled={act.busy} />}
            />
          ))}
        </Section>
      ) : null}
      {coming.length ? (
        <Section title={t("musicJobsComing")}>
          {coming.map((j) => {
            const due = Date.parse(j.runAt) <= now;
            return (
              <Row
                key={j.id}
                title={jobName(j.kind, lang())}
                detail={
                  due
                    ? [t("musicJobNext"), j.waiting > 1 ? t("jobsInLine", { n: j.waiting }) : null]
                        .filter(Boolean)
                        .join(" · ")
                    : when(j.runAt)
                }
                end={
                  due ? undefined : <Button label={t("jobRunNow")} onPress={() => runNow(j.ids)} disabled={act.busy} />
                }
              />
            );
          })}
        </Section>
      ) : null}
      {recent.length ? (
        <Section title={t("musicJobsRecent")}>
          {recent.map((j) => (
            <Row
              key={j.id}
              title={jobName(j.kind, lang())}
              detail={jobLine(j, now, lang())}
              end={
                <Status
                  kind={j.state === "failed" ? "danger" : j.state === "done" ? "ok" : "plain"}
                  text={t(jobStateKey(j.state))}
                />
              }
            />
          ))}
        </Section>
      ) : null}
      <Notice text={act.error ?? list.error ?? null} danger />
    </AdminPage>
  );
}
