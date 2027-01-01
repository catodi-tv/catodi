// Admin → Health (products/video/health), board AdminHealth: four tiles (files, missing, unmatched, unreadable),
// the problems of one kind as a table (unmatched titles open identify), each library's last scan, and the request
// targets with a status word. A disc image's row offers to repackage it (disc-repack.tsx); any other unreadable
// file can go to the trash. A missing file's entry leaves by itself after 30 days, or now ("Forget").
import { spaceLine, spaceLow } from "@catodi/account";
import type { Schemas } from "@catodi/client";
import { Button, Choice, color, Notice, Row, Section, space, type } from "@catodi/ui-core";
import { router } from "expo-router";
import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { codeKey } from "../../src/admin";
import { AdminPage, Stat, Stats, Status, Table } from "../../src/admin-ui";
import { api, call } from "../../src/api";
import { DiscRepack } from "../../src/disc-repack";
import { useFileChanges } from "../../src/file-change";
import { useAction, useLoad } from "../../src/hooks";
import { issueKey } from "../../src/household";
import { lang, t, when } from "../../src/i18n";
import { Confirm } from "../../src/ui";

type Kind = Schemas["HealthIssueKind"];
const counted: Record<Kind, "missing" | "unmatched" | "probeFailed"> = {
  missing: "missing",
  unmatched: "unmatched",
  "probe-failed": "probeFailed",
};

export default function Health() {
  const health = useLoad(() => call(api().GET("/api/v1/library-health")), []);
  const [kind, setKind] = useState<Kind>("missing");
  // ponytail: the oldest 200 issues of a kind; a cursor when a household has more.
  const issues = useLoad(
    () => call(api().GET("/api/v1/library-health/issues", { params: { query: { kind, limit: 200 } } })),
    [kind],
  );
  const act = useAction();
  const reload = () => {
    issues.reload();
    health.reload();
  };
  const files = useFileChanges(reload);
  const trash = (file: string, path: string) => () => files.ask({ change: { action: "trash", file }, name: path });
  const [done, setDone] = useState<string | null>(null);
  const h = health.data;
  // One action per count (W14.8): scan what is missing again, identify what is unmatched, read what failed again.
  const scanMissing = () =>
    act.run(async () => {
      for (const l of h?.libraries.filter((x) => x.missing > 0) ?? [])
        await call(api().POST("/api/v1/libraries/{lb}/scans", { params: { path: { lb: l.id } } }));
      health.reload();
    });
  // Only Catodi's entries: an admin who deleted the files need not look at them for 30 days.
  const forget = (files: string[]) =>
    act.run(async () => {
      const gone = await call(api().POST("/api/v1/library-health/forget-missing", { body: { files } }));
      setDone(gone.files < files.length ? t("healthForgetBack") : null);
      reload();
    });
  const retry = () =>
    act.run(async () => {
      await call(api().POST("/api/v1/library-health/retry-unreadable"));
      setDone(t("healthRetried"));
      health.reload();
    });
  const repacking = !!issues.data?.items.some((i) => i.disc?.state === "waiting" || i.disc?.state === "running");
  useEffect(() => {
    if (!repacking) return;
    const id = setInterval(issues.reload, 5000);
    return () => clearInterval(id);
  }, [repacking, issues.reload]);
  const missing = issues.data?.items.flatMap((i) => (i.kind === "missing" && i.fileId ? [i.fileId] : [])) ?? [];
  const libName = (lb: string) => h?.libraries.find((l) => l.id === lb)?.name ?? "";
  const n = (v: number) => v.toLocaleString(lang());
  const codeText = (code: string | null) => {
    const key = codeKey(code);
    return key ? t(key) : (code ?? "");
  };

  return (
    <AdminPage title={t("adminHealth")} loading={!h && !health.error}>
      {h ? (
        <Stats>
          <Stat
            label={t("healthFiles")}
            value={n(h.totals.files)}
            note={t("healthInLibraries", { n: h.libraries.length })}
          />
          <Stat
            label={t("healthMissing")}
            value={n(h.totals.missing)}
            tint={h.totals.missing ? color.danger : color.sand}
            note={h.totals.missing ? t("healthMissingNote") : undefined}
            action={
              h.totals.missing ? (
                <Button label={t("healthActScan")} variant="outline" onPress={scanMissing} disabled={act.busy} />
              ) : undefined
            }
          />
          <Stat
            label={t("healthUnmatched")}
            value={n(h.totals.unmatched)}
            tint={h.totals.unmatched ? color.requested : color.sand}
            note={h.totals.unmatched ? t("healthUnmatchedNote") : undefined}
            action={
              h.totals.unmatched ? (
                <Button
                  label={t("healthActIdentify")}
                  variant="outline"
                  onPress={() => router.push("/admin/identify")}
                />
              ) : undefined
            }
          />
          <Stat
            label={t("healthProbeFailed")}
            value={n(h.totals.probeFailed)}
            tint={color.sand}
            action={
              h.totals.probeFailed ? (
                <Button label={t("healthActRetry")} variant="outline" onPress={retry} disabled={act.busy} />
              ) : undefined
            }
          />
        </Stats>
      ) : null}
      <Notice text={done} />
      {files.view}
      {h ? (
        <Notice
          text={
            h.analysisQueue.queued + h.analysisQueue.running ? t("healthQueue", h.analysisQueue) : t("healthQueueIdle")
          }
        />
      ) : null}
      {h?.thumbnails.total ? (
        <Notice text={t("healthThumbnails", { done: n(h.thumbnails.done), total: n(h.thumbnails.total) })} />
      ) : null}
      <Section title={t("healthIssues")}>
        <Choice<Kind>
          label={t("healthShow")}
          value={kind}
          onChange={setKind}
          options={(Object.keys(issueKey) as Kind[]).map((k) => ({
            value: k,
            label: h ? `${t(issueKey[k])} · ${n(h.totals[counted[k]])}` : t(issueKey[k]),
          }))}
        />
        {issues.data && !issues.data.items.length ? <Notice text={t("healthNoIssues")} /> : null}
        {kind === "missing" && missing.length > 1 ? (
          <Confirm
            label={t("healthForgetAll", { n: missing.length })}
            ask={t("healthForgetAsk")}
            onConfirm={() => forget(missing)}
          />
        ) : null}
        {issues.data?.items.length ? (
          <Table
            label={t(issueKey[kind])}
            columns={[
              { label: t("healthTitle"), flex: 1.2 },
              { label: t("healthWhere"), flex: 2.4 },
              { label: t("healthSince") },
            ]}
            rows={issues.data.items.map((i) => ({
              key: `${i.kind}/${i.fileId ?? i.titleId}/${i.path}`,
              onPress:
                i.kind === "unmatched" && i.titleId
                  ? () => router.push({ pathname: "/admin/identify/[ti]", params: { ti: i.titleId ?? "" } })
                  : undefined,
              cells: [
                <Text key="n" style={type.label}>
                  {i.name ?? "–"}
                </Text>,
                <View key="w" style={{ gap: space[1] }}>
                  <Text style={[type.mono, { color: color.sand }]}>{`${libName(i.libraryId)} · ${i.path}`}</Text>
                  {i.disc ? (
                    <DiscRepack issue={i} reload={reload} onTrash={trash(i.fileId ?? "", i.path)} />
                  ) : i.code ? (
                    <Text style={[type.caption, { color: color.danger }]}>{codeText(i.code)}</Text>
                  ) : null}
                  {i.kind === "missing" && i.fileId ? (
                    <View style={{ alignSelf: "flex-start" }}>
                      <Button
                        label={t("healthForget")}
                        name={`${t("healthForget")}: ${i.path}`}
                        variant="outline"
                        onPress={() => forget([i.fileId as string])}
                        disabled={act.busy}
                      />
                    </View>
                  ) : null}
                  {i.kind === "probe-failed" && i.fileId && !i.disc ? (
                    <View style={{ alignSelf: "flex-start" }}>
                      <Button
                        label={t("filesDelete")}
                        name={`${t("filesDelete")}: ${i.path}`}
                        variant="outline"
                        danger
                        onPress={trash(i.fileId, i.path)}
                      />
                    </View>
                  ) : null}
                </View>,
                when(i.since),
              ],
            }))}
          />
        ) : null}
      </Section>
      {h?.folders.length ? (
        <Section title={t("healthFree")}>
          {h.folders.map((f) => (
            <Row
              key={`${f.libraryId}${f.path}`}
              title={f.path}
              detail={`${libName(f.libraryId)} · ${spaceLine(f, lang())}`}
              end={spaceLow(f) ? <Status kind="danger" text={t("healthFreeLow")} /> : null}
            />
          ))}
        </Section>
      ) : null}
      {h?.libraries.length ? (
        <Section title={t("healthLibraries")}>
          {h.libraries.map((l) => (
            <Row
              key={l.id}
              title={l.name}
              detail={[
                t("healthLibraryLine", {
                  files: n(l.files),
                  missing: n(l.missing),
                  unmatched: n(l.unmatched),
                  probeFailed: n(l.probeFailed),
                  duplicates: n(l.duplicates),
                  versions: n(l.versions),
                }),
                l.lastScan
                  ? t(l.lastScan.state === "done" ? "healthScanDone" : "healthScanFailed", {
                      when: when(l.lastScan.at),
                      code: codeText(l.lastScan.code),
                    }) + (l.lastScan.skipped ? ` · ${t("scanSkipped", { n: l.lastScan.skipped })}` : "")
                  : t("healthScanNever"),
              ].join("\n")}
            />
          ))}
        </Section>
      ) : null}
      {h?.requestTargets.length ? (
        <Section title={t("healthTargets")}>
          {h.requestTargets.map((x) => (
            <Row
              key={x.id}
              title={x.name}
              detail={x.checkedAt ? t("healthTargetSince", { when: when(x.checkedAt) }) : undefined}
              end={
                !x.enabled ? (
                  <Status kind="plain" text={t("healthTargetOff")} />
                ) : x.ok == null ? (
                  <Status kind="plain" text={t("healthTargetUnknown")} />
                ) : x.ok ? (
                  <Status kind="ok" text={t("healthTargetOk")} />
                ) : (
                  <Status kind="danger" text={x.code ? codeText(x.code) : t("errorGeneric")} />
                )
              }
            />
          ))}
        </Section>
      ) : null}
      <Notice text={act.error ?? health.error ?? issues.error ?? null} danger />
    </AdminPage>
  );
}
