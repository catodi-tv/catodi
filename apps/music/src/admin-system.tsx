// The admin page's Backups and About groups (W14.8), the same words and routes as the video app's pages
// (packages/account/admin.ts); only the layout is Music's. A restore needs a stopped server and an empty database,
// so Restore shows the one command.

import { bytesText, restoreCommand } from "@catodi/account";
import { SourceLinks, useBackupNow } from "@catodi/account-ui";
import { Button, Choice, color, Notice, radius, space, type } from "@catodi/ui-core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { api, call, deviceInput, errorKey } from "./api";
import { t, when } from "./i18n";
import { Head } from "./ui";

const KEEP = [3, 7, 14, 30];

export function Backups() {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ["admin", "backups"], queryFn: () => call(api().GET("/api/v1/backups")) });
  const [open, setOpen] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const b = list.data;
  const reload = () => void qc.invalidateQueries({ queryKey: ["admin", "backups"] });
  const backup = useBackupNow(reload);
  const run = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      setNote(null);
    } catch (e) {
      setNote(t(errorKey(e)));
    }
    reload();
  };
  const set = (values: Record<string, unknown>) =>
    run(() => call(api().PATCH("/api/v1/settings", { body: { values } })));
  return (
    <View style={styles.group}>
      <Head
        title={t("adminBackups")}
        note={b ? t("backupsFolder", { folder: b.folder }) : undefined}
        end={<Button label={t("backupNow")} variant="outline" onPress={() => run(backup.start)} />}
      />
      {b ? (
        <>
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
          {!b.files.length ? <Text style={type.meta}>{t("backupNone")}</Text> : null}
          {b.files.map((f) => (
            <View key={f.name} style={styles.item}>
              <View style={styles.row}>
                <View style={styles.grow}>
                  <Text style={type.label}>{t(f.kind === "bundle" ? "backupData" : "backupDatabase")}</Text>
                  <Text style={type.meta}>{`${when(f.at)} · ${bytesText(f.bytes)}`}</Text>
                </View>
                <Button
                  label={t("backupRestore")}
                  variant="outline"
                  onPress={() => setOpen(open === f.name ? null : f.name)}
                />
              </View>
              {open === f.name ? (
                <View style={styles.how}>
                  <Text style={type.meta}>{t("backupRestoreHow")}</Text>
                  <Text selectable style={type.mono}>
                    {restoreCommand("catodi-music", b.folder, f.name)}
                  </Text>
                </View>
              ) : null}
            </View>
          ))}
        </>
      ) : null}
      <Notice text={note ?? backup.note ?? (list.error ? t(errorKey(list.error)) : null)} />
    </View>
  );
}

export function About() {
  const server = useQuery({ queryKey: ["version"], queryFn: () => call(api().GET("/api/v1/version")) });
  return (
    <View style={styles.group}>
      <Head title={t("adminAbout")} />
      {server.data ? (
        // The build's commit tells two builds of one version apart, as on the video app's About page.
        <View>
          <Text style={type.body}>{t("aboutServer", { version: server.data.version })}</Text>
          <Text style={type.meta}>{t("aboutBuild", { commit: server.data.commit })}</Text>
        </View>
      ) : null}
      <Text style={type.body}>{t("aboutApp", { version: deviceInput().appVersion })}</Text>
      <Text style={[type.meta, { color: color.dust }]}>{t("aboutLicencesBody")}</Text>
      <SourceLinks />
    </View>
  );
}

const styles = StyleSheet.create({
  group: { gap: space[3], padding: space[4], borderRadius: radius.md, backgroundColor: color.ink2, maxWidth: 960 },
  row: { flexDirection: "row", alignItems: "center", gap: space[3], flexWrap: "wrap" },
  grow: { flex: 1, minWidth: 180, gap: 2 },
  item: { gap: space[2] },
  how: { gap: space[2] },
});
