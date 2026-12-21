// Admin → Backups (W14.8): how often and how many are kept (two settings), the backups in the folder, back up now,
// and Restore, which shows the commands that put a backup back (it needs a stopped server, so no button does it).
import { bytesText, restoreCommand } from "@catodi/account";
import { Button, Choice, Empty, Notice, Row, space, type } from "@catodi/ui-core";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { AdminPage } from "../../src/admin-ui";
import { api, call } from "../../src/api";
import { useAction, useLoad } from "../../src/hooks";
import { t, when } from "../../src/i18n";

const KEEP = [3, 7, 14, 30] as const;

export default function Backups() {
  const list = useLoad(() => call(api().GET("/api/v1/backups")), []);
  const [open, setOpen] = useState<string | null>(null);
  const [started, setStarted] = useState(false);
  const act = useAction();
  const b = list.data;
  const set = (values: Record<string, unknown>) =>
    act.run(async () => {
      await call(api().PATCH("/api/v1/settings", { body: { values } }));
      list.reload();
    });
  const now = () =>
    act.run(async () => {
      await call(api().POST("/api/v1/backups"));
      setStarted(true);
    });

  return (
    <AdminPage
      title={t("adminBackups")}
      subtitle={b ? t("backupsFolder", { folder: b.folder }) : null}
      loading={!b && !list.error}
      action={<Button label={t("backupNow")} onPress={now} primary disabled={act.busy} />}
    >
      {started ? <Notice text={t("backupStarted")} /> : null}
      {b ? (
        <View style={styles.schedule}>
          <Choice<"daily" | "weekly">
            label={t("backupEvery")}
            value={b.every}
            onChange={(every) => set({ "backup.every": every })}
            options={[
              { value: "daily", label: t("backupDaily") },
              { value: "weekly", label: t("backupWeekly") },
            ]}
          />
          <Choice<number>
            label={t("backupKeep")}
            value={b.keep}
            onChange={(keep) => set({ "backup.keep": keep })}
            options={[...new Set([...KEEP, b.keep])].sort((x, y) => x - y).map((n) => ({ value: n, label: String(n) }))}
          />
        </View>
      ) : null}
      {b && !b.files.length ? <Empty title={t("backupNone")} body={t("backupStarted")} /> : null}
      {b?.files.length ? (
        <View style={{ gap: 8 }}>
          {b.files.map((f) => (
            <View key={f.name} style={styles.item}>
              <Row
                title={t(f.kind === "bundle" ? "backupData" : "backupDatabase")}
                detail={`${when(f.at)} · ${bytesText(f.bytes)} · ${f.name}`}
                end={<Button label={t("backupRestore")} onPress={() => setOpen(open === f.name ? null : f.name)} />}
              />
              {open === f.name ? (
                <View style={styles.how}>
                  <Text style={type.meta}>{t("backupRestoreHow")}</Text>
                  <Text selectable style={type.mono}>
                    {restoreCommand("catodi", b.folder, f.name)}
                  </Text>
                </View>
              ) : null}
            </View>
          ))}
        </View>
      ) : null}
      <Notice text={act.error ?? list.error ?? null} danger />
    </AdminPage>
  );
}

const styles = StyleSheet.create({
  schedule: { gap: space[4] },
  item: { gap: space[2] },
  how: { gap: space[2], paddingHorizontal: space[4], paddingBottom: space[3] },
});
