// The managers' queue (core/requests spec §2, §9; board QueueDesk): everyone's pending requests to approve or decline
// (with a reason the requester sees), failed ones to retry or cancel, and what is on its way. The tab shows the
// pending badge.
import { Button, Empty, Field, Notice, Page, space } from "@catodi/ui-core";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { api, call, errorKey } from "../../src/api";
import { Pills } from "../../src/cards";
import { t } from "../../src/i18n";
import { canManage, type Request } from "../../src/requests";
import { Overline, RequestRow, RequestTabs, useRequestAction, useRequests } from "../../src/requests-ui";
import { useSession } from "../../src/session";
import { Failed } from "../../src/ui";

type Act = { rq: string; action: "approve" | "decline" | "retry" | "cancel"; reason?: string };

export default function Queue() {
  const { me } = useSession();
  const allowed = canManage(me);
  const list = useRequests({ status: "pending,failed,approved,processing", mine: false }, allowed);
  const [declining, setDeclining] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const act = useRequestAction(({ rq, action, reason: why }: Act) => {
    const path = { params: { path: { rq } } };
    if (action === "approve") return call(api().POST("/api/v1/requests/{rq}/approve", { ...path, body: {} }));
    if (action === "decline")
      return call(api().POST("/api/v1/requests/{rq}/decline", { ...path, body: why ? { reason: why } : {} }));
    if (action === "retry") return call(api().POST("/api/v1/requests/{rq}/retry", path));
    return call(api().POST("/api/v1/requests/{rq}/cancel", path));
  });
  const items = list.data?.items ?? [];
  const group = (s: Request["status"][]) => items.filter((r) => s.includes(r.status));
  const busy = act.isPending;

  const decline = (rq: string) => {
    act.mutate({ rq, action: "decline", reason: reason.trim() || undefined });
    setDeclining(null);
    setReason("");
  };

  const actions = (r: Request) => {
    if (r.status === "pending" && declining === r.id)
      return (
        <View style={styles.decline}>
          <Field
            label={t("requestDeclineReason")}
            value={reason}
            onChangeText={setReason}
            onSubmitEditing={() => decline(r.id)}
            autoFocus
          />
          <Pills>
            <Button
              label={t("requestDecline")}
              variant="outline"
              danger
              disabled={busy}
              onPress={() => decline(r.id)}
            />
            <Button label={t("cancel")} variant="ghost" onPress={() => setDeclining(null)} />
          </Pills>
        </View>
      );
    if (r.status === "pending")
      return (
        <>
          <Button
            label={t("requestApprove")}
            primary
            disabled={busy}
            onPress={() => act.mutate({ rq: r.id, action: "approve" })}
          />
          <Button label={t("requestDecline")} disabled={busy} onPress={() => setDeclining(r.id)} />
        </>
      );
    return (
      <>
        {r.status === "failed" ? (
          <Button
            label={t("requestRetry")}
            variant="outline"
            disabled={busy}
            onPress={() => act.mutate({ rq: r.id, action: "retry" })}
          />
        ) : null}
        <Button
          label={t("requestCancel")}
          variant="ghost"
          disabled={busy}
          onPress={() => act.mutate({ rq: r.id, action: "cancel" })}
        />
      </>
    );
  };

  const section = (title: string, rows: Request[]) =>
    rows.length ? (
      <Overline title={title}>
        {rows.map((r) => (
          <RequestRow key={r.id} r={r} who end={actions(r)} />
        ))}
      </Overline>
    ) : null;

  return (
    <Page title={t("requestsQueue")} maxWidth={1100}>
      <RequestTabs />
      {!allowed ? (
        <Notice text={t("access.forbidden")} danger />
      ) : (
        <>
          <Failed of={list} />
          <Notice text={act.error ? t(errorKey(act.error)) : null} danger />
          {list.data && items.length === 0 ? <Empty title={t("requestsQueueEmpty")} /> : null}
          {section(t("requestPending"), group(["pending"]))}
          {section(t("requestFailed"), group(["failed"]))}
          {section(t("requestsOnTheWay"), group(["approved", "processing"]))}
        </>
      )}
    </Page>
  );
}

const styles = StyleSheet.create({ decline: { width: 480, maxWidth: "100%", gap: space[3] } });
