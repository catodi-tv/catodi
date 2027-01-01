// Admin → Workers: transcode workers waiting to join (approve when the code matches the worker's log) and the ones
// that joined: working or offline, and how the last self-test went (revoke).
import { Button, Empty, Notice, Row, Section } from "@catodi/ui-core";
import { parallelKeys, workerRows } from "../../src/admin";
import { AdminPage, Status } from "../../src/admin-ui";
import { api, call } from "../../src/api";
import { useAction, useLoad } from "../../src/hooks";
import { t, when } from "../../src/i18n";
import { Confirm } from "../../src/ui";

export default function Workers() {
  const list = useLoad(() => call(api().GET("/api/v1/workers")), []);
  const tests = useLoad(() => call(api().GET("/api/v1/playback/selftests")), []);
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
  const rows = workerRows(list.data?.workers ?? [], tests.data?.items ?? [], t);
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
      {list.data && !rows.length && !waiting.length ? (
        <Empty title={t("workersNone")} body={t("workersNoneBody")} />
      ) : null}
      {rows.length ? (
        <Section title={t("workersRegistered")}>
          {rows.map(({ w, name, testedAt, off }) => (
            <Row
              key={w.id}
              title={name}
              detail={[
                w.stale
                  ? t("workerStale", { when: when(w.lastSeenAt) })
                  : w.parallel &&
                    t("workerParallel", {
                      list: parallelKeys(w.parallel)
                        .map(([key, n]) => t(key, { n }))
                        .join(", "),
                    }),
                !testedAt
                  ? t("workerTestNone")
                  : off.length
                    ? t("workerTestOff", {
                        when: when(testedAt),
                        cases: off.slice(0, 3).join(", ") + (off.length > 3 ? ` +${off.length - 3}` : ""),
                      })
                    : t("workerTestOk", { when: when(testedAt) }),
              ]
                .filter(Boolean)
                .join("\n")}
              end={
                <>
                  <Status kind={w.stale ? "danger" : "ok"} text={t(w.stale ? "workerOffline" : "workerWorking")} />
                  {w.sameHost ? null : (
                    <Confirm label={t("workerRevoke")} ask={t("workerRevokeAsk")} onConfirm={() => revoke(w.id)} />
                  )}
                </>
              }
            />
          ))}
        </Section>
      ) : null}
      <Notice text={act.error ?? list.error ?? tests.error ?? null} danger />
    </AdminPage>
  );
}
