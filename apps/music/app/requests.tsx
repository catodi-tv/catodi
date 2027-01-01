// Wünsche (board DeskRequests): the person's own requests with cover, status and age, and for managers the ones
// waiting to be decided and everyone's. Cancel while pending; managers approve, decline (with an optional reason) and
// send failed ones again; the requester sees why one failed and tries again once a day (answers 26-29).

import { useEvents } from "@catodi/account-ui/events";
import type { Schemas } from "@catodi/client";
import { Badge, Button, Choice, color, Empty, Field, radius, space, type } from "@catodi/ui-core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { router } from "expo-router";
import { useState } from "react";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { ago } from "../src/admin";
import { api, call, errorKey } from "../src/api";
import { lang, t } from "../src/i18n";
import { RequestArt } from "../src/requests";
import { useSession } from "../src/session";
import { useHasTarget, useShowRequests, useToast } from "../src/shell";
import { Failed, ListSkeleton, Scroll, useOnce } from "../src/ui";
import { againKey, rowActions, statusKey } from "../src/wishes";

type Request = Schemas["Request"];
type Tab = "mine" | "waiting" | "all";

export default function Requests() {
  const { width } = useWindowDimensions();
  const { me } = useSession();
  const manager = me?.role === "manager" || me?.role === "admin";
  const [tab, setTab] = useState<Tab>("mine");
  const [declining, setDeclining] = useState<string | null>(null);
  const [why, setWhy] = useState("");
  const [find, setFind] = useState("");
  const qc = useQueryClient();
  const toast = useToast();
  const open = useShowRequests();
  const ready = useHasTarget();
  const query =
    tab === "waiting" ? { status: "pending", mine: "false" as const } : tab === "all" ? { mine: "false" as const } : {};
  const r = useQuery({
    queryKey: ["requests", tab],
    queryFn: () => call(api().GET("/api/v1/requests", { params: { query: { ...query, limit: 100 } } })),
  });
  const counts = useQuery({
    queryKey: ["requests", "counts"],
    enabled: manager,
    queryFn: () => call(api().GET("/api/v1/requests/counts")),
  });
  useEvents(["request.created", "request.changed", "request.approved", "request.available"], () =>
    qc.invalidateQueries({ queryKey: ["requests"] }),
  );
  // One decision at a time: the buttons grey while it goes out, so a double tap sends nothing twice.
  const { busy, once } = useOnce();
  const act = once(async (send: () => Promise<unknown>) => {
    try {
      await send();
    } catch (e) {
      toast(t(errorKey(e)));
    }
    // The search and the artist's page show what is asked for, too.
    await Promise.all([["requests"], ["requestable"]].map((queryKey) => qc.invalidateQueries({ queryKey })));
  });
  const rq = (id: string) => ({ params: { path: { rq: id } } });
  const actions = (x: Request) => {
    const a = rowActions(x, { id: me?.person.id ?? "", manager });
    return (
      <View style={styles.actions}>
        {a.open ? (
          <Button
            label={t(x.kind === "artist" ? "musicGoToArtist" : "musicRequestOpen")}
            variant="outline"
            onPress={() => router.navigate(a.open as never)}
          />
        ) : null}
        {a.decide ? (
          <>
            <Button
              label={t("requestApprove")}
              variant="outline"
              disabled={busy}
              onPress={() => act(() => call(api().POST("/api/v1/requests/{rq}/approve", { ...rq(x.id), body: {} })))}
            />
            <Button label={t("requestDecline")} variant="ghost" onPress={() => setDeclining(x.id)} />
          </>
        ) : null}
        {a.retry ? (
          <Button
            label={manager ? t("requestRetry") : t("musicRequestTryAgain")}
            variant="outline"
            disabled={busy}
            onPress={() => act(() => call(api().POST("/api/v1/requests/{rq}/retry", rq(x.id))))}
          />
        ) : null}
        {a.cancel || a.stop ? (
          <Button
            label={t(a.stop ? "totpTurnOff" : "requestCancel")}
            variant="ghost"
            disabled={busy}
            onPress={() => act(() => call(api().POST("/api/v1/requests/{rq}/cancel", rq(x.id))))}
          />
        ) : null}
      </View>
    );
  };
  const decline = async (id: string) => {
    const reason = why.trim();
    setDeclining(null);
    setWhy("");
    await act(() => call(api().POST("/api/v1/requests/{rq}/decline", { ...rq(id), body: reason ? { reason } : {} })));
  };
  const search = () => find.trim() && router.push(`/search?q=${encodeURIComponent(find.trim())}` as never);
  const items = r.data?.items ?? [];
  const waiting = counts.data?.pending ?? 0;
  return (
    <Scroll width={width}>
      <Text role="heading" aria-level={1} style={[type.t1, { fontSize: width < 768 ? 26 : 30 }]}>
        {t("requestsTitle")}
      </Text>
      {/* Reached by a typed or shared link while the nav hides Requests (MUS-7): say so instead of a dead search. */}
      {!open ? <Empty title={t("musicRequestsOff")} body={t("musicRequestsOffBody")} /> : null}
      {/* The page had no way to find something new (tour M38): the search, whose "Not in the library" requests. */}
      {open && ready ? (
        <View style={styles.search}>
          <Field label={t("musicRequestsSearch")} value={find} onChangeText={setFind} onSubmitEditing={search} />
          <View style={styles.actions}>
            <Button label={t("navSearch")} icon="search" primary disabled={!find.trim()} onPress={search} />
          </View>
        </View>
      ) : null}
      {/* A manager sees the page without a request service too: say why nothing can be asked for, and where to add one. */}
      {open && !ready ? (
        <Empty
          title={t("musicRequestsNoTarget")}
          body={t(me?.role === "admin" ? "musicTargetsHint" : "musicRequestsNoTargetBody")}
          action={
            me?.role === "admin" ? (
              <Button label={t("musicRequestsSetUp")} primary onPress={() => router.push("/admin/requests")} />
            ) : undefined
          }
        />
      ) : null}
      {manager ? (
        <Choice
          label={t("requestsTitle")}
          value={tab}
          onChange={setTab}
          options={[
            { value: "mine", label: t("requestsMine") },
            { value: "waiting", label: waiting ? t("requestsQueueBadge", { n: waiting }) : t("requestsQueue") },
            { value: "all", label: t("musicRequestsAll") },
          ]}
        />
      ) : null}
      {r.error ? <Failed compact q={r} /> : null}
      {r.isPending ? <ListSkeleton rows={4} height={72} /> : null}
      {open && ready && r.data && !items.length ? (
        <Empty
          title={tab === "waiting" ? t("requestsQueueEmpty") : t("requestsNone")}
          body={t("musicRequestsNoneBody")}
        />
      ) : null}
      <View style={styles.list}>
        {items.map((x) => {
          const a = rowActions(x, { id: me?.person.id ?? "", manager });
          return (
            <View key={x.id} style={styles.card}>
              <View style={styles.row}>
                <RequestArt of={x} />
                <View style={styles.grow}>
                  <Text style={type.label}>{x.name}</Text>
                  <Text style={type.meta}>
                    {[
                      x.year,
                      tab !== "mine" ? t("requestBy", { name: x.requester.name }) : null,
                      ago(x.createdAt, Date.now(), lang()),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </Text>
                  {x.scope.releases ? (
                    <Text style={type.meta}>
                      {t(x.scope.releases === "new" ? "musicRequestNewAlbums" : "musicRequestAll")}
                    </Text>
                  ) : null}
                  {x.again ? (
                    <Text style={type.meta}>{t("againLine", { why: t(againKey(x.again.problem)) })}</Text>
                  ) : null}
                  {a.approverLine ? (
                    <Text style={[type.meta, { color: color.sand }]}>{t("musicRequestApprover")}</Text>
                  ) : null}
                  {x.reason ? (
                    <Text style={[type.meta, { color: color.sand }]}>
                      {t("musicRequestReason", { reason: x.reason })}
                    </Text>
                  ) : null}
                  {x.status === "failed" && x.detail ? (
                    <Text style={[type.meta, { color: color.danger }]}>{t(x.detail.code as never)}</Text>
                  ) : null}
                  {a.wait ? <Text style={type.meta}>{t("musicRequestTryTomorrow")}</Text> : null}
                </View>
                <Badge
                  label={t(a.on ? "musicNewAlbumsOn" : statusKey(x.status))}
                  kind={x.status === "available" ? "new" : "requested"}
                />
                {actions(x)}
              </View>
              {declining === x.id ? (
                <View style={styles.reason}>
                  <Field label={t("requestDeclineReason")} value={why} onChangeText={setWhy} />
                  <View style={styles.actions}>
                    <Button
                      label={t("requestDecline")}
                      variant="outline"
                      disabled={busy}
                      onPress={() => decline(x.id)}
                    />
                    <Button label={t("musicWrappedClose")} variant="ghost" onPress={() => setDeclining(null)} />
                  </View>
                </View>
              ) : null}
            </View>
          );
        })}
      </View>
    </Scroll>
  );
}

const styles = StyleSheet.create({
  list: { gap: space[2], maxWidth: 880 },
  search: { maxWidth: 560, gap: space[3] },
  card: { gap: space[3], padding: space[3], borderRadius: radius.md, backgroundColor: color.ink2 },
  row: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: space[3] },
  reason: { gap: space[2] },
  grow: { flex: 1, minWidth: 180, gap: 2 },
  actions: { flexDirection: "row", gap: space[2] },
});
