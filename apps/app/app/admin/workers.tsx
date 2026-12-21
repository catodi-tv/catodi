// Admin → Workers: transcode workers waiting to join (approve when the code matches the worker's log) and the ones
// that joined (revoke).
import { Button, Empty, Notice, Row, Section } from "@catodi/ui-core";
import { parallelKeys } from "../../src/admin";
import { AdminPage } from "../../src/admin-ui";
import { api, call } from "../../src/api";
import { useAction, useLoad } from "../../src/hooks";
import { t, when } from "../../src/i18n";
import { Confirm } from "../../src/ui";

export default function Workers() {
  const list = useLoad(() => call(api().GET("/api/v1/workers")), []);
  const act = useAction();
  const approve = (userCode: string) =>
    act.run(async () => {
      await call(api().POST("/api/v1/workers/enrolments/approve", { body: { userCode } }));
      list.reload();
    });
  const revoke = (wk: string) =>
    act.run(async () => {
      await call(api().DELETE("/api/v1/workers/{wk}", { params: { path: { wk } } }));
      list.reload();
    });

  const waiting = list.data?.enrolments ?? [];
  const workers = (list.data?.workers ?? []).filter((w) => !w.stale);
  // Workers that went quiet (an old container id after a redeploy) sit apart so they do not read as the live ones.
  const gone = (list.data?.workers ?? []).filter((w) => w.stale);
  return (
    <AdminPage title={t("adminWorkers")}>
      {waiting.length ? (
        <Section title={t("workersWaiting")}>
          <Notice text={t("workersWaitingBody")} />
          {waiting.map((e) => (
            <Row
              key={e.userCode}
              title={e.name}
              detail={t("workersCode", { code: e.userCode, when: when(e.expiresAt) })}
              end={
                <Button label={t("workerApprove")} onPress={() => approve(e.userCode)} primary disabled={act.busy} />
              }
            />
          ))}
        </Section>
      ) : null}
      {list.data && !workers.length && !gone.length && !waiting.length ? (
        <Empty title={t("workersNone")} body={t("workersNoneBody")} />
      ) : null}
      {[
        { list: workers, title: "workersRegistered" as const },
        { list: gone, title: "workersGone" as const },
      ].map((g) =>
        g.list.length ? (
          <Section key={g.title} title={t(g.title)}>
            {g.list.map((w) => (
              <Row
                key={w.id}
                title={w.name}
                detail={[
                  t(w.stale ? "workerStale" : "workerSeen", {
                    backend: w.capabilities.backend,
                    when: when(w.lastSeenAt),
                  }),
                  w.sameHost ? t("workerSameHost") : null,
                  w.parallel && !w.stale
                    ? t("workerParallel", {
                        list: parallelKeys(w.parallel)
                          .map(([key, n]) => t(key, { n }))
                          .join(", "),
                      })
                    : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
                end={
                  w.sameHost ? null : (
                    <Confirm label={t("workerRevoke")} ask={t("workerRevokeAsk")} onConfirm={() => revoke(w.id)} />
                  )
                }
              />
            ))}
          </Section>
        ) : null,
      )}
      <Notice text={act.error ?? list.error ?? null} danger />
    </AdminPage>
  );
}
