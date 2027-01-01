// Admin → Duplicates (products/music/library/spec.md "Duplicates"): each song that is there more than once, with the
// file that stays (the server's choice, or the person's), and one "Clean all" for those that are the same recording.
import { bytesText } from "@catodi/account";
import { Button, color, Focusable, focusScale, Icon, Notice, radius, space, type } from "@catodi/ui-core";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { DIFFERS, type HealthIssue, soundOf, staysLine } from "./admin.ts";
import { errorKey, music } from "./api.ts";
import { askFiles, Changes, fileWhy } from "./file-change.tsx";
import { t } from "./i18n.ts";
import { clock } from "./queue.ts";
import { go, useToast } from "./shell.tsx";
import { useOnce } from "./ui.tsx";

export function Duplicates({ items }: { items: HealthIssue[] }) {
  /** The file that stays instead of the server's choice, by issue. */
  const [picks, setPicks] = useState<Record<string, string>>({});
  const codes = [...new Set(items.flatMap((i) => i.code ?? []))];
  return (
    <>
      <Changes />
      {codes.map((c) => (
        <Notice key={c} text={fileWhy(c)} danger />
      ))}
      {items.some((i) => i.stays && !i.code) ? (
        <View style={styles.all}>
          <Text style={type.body}>{t("musicDupFollow")}</Text>
          <Button
            label={t("musicDupClean")}
            icon="trash"
            onPress={() =>
              askFiles({ change: { action: "trash", duplicates: "all", keep: Object.values(picks) }, name: "" })
            }
          />
        </View>
      ) : null}
      {items.map((i) => (
        <Group
          key={i.id}
          issue={i}
          stays={picks[i.id] ?? i.stays}
          onPick={(file) => setPicks({ ...picks, [i.id]: file })}
        />
      ))}
    </>
  );
}

function Group({ issue: i, stays, onPick }: { issue: HealthIssue; stays: string | null; onPick: (f: string) => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const { busy, once } = useOnce();
  const line = staysLine(i, stays);
  const says = t(line.key, line.vars);
  const differs = i.stays ? [] : i.detail.flatMap((d) => (d in DIFFERS ? t(DIFFERS[d as keyof typeof DIFFERS]) : []));
  const first = i.files[0]?.path.split("/").at(-1) ?? "";
  const keepAll = once(async () => {
    try {
      const ids = i.files.map((f) => f.fileId);
      for (const [n, a] of ids.entries())
        for (const b of ids.slice(n + 1)) await music("POST", "/api/v1/duplicates/dismiss", { a, b });
    } catch (e) {
      toast(t(errorKey(e)));
    }
    await qc.invalidateQueries({ queryKey: ["admin", "health"] });
  });
  return (
    <View style={styles.group}>
      {differs.length || !i.code ? (
        <View>
          {differs.map((d) => (
            <Text key={d} style={type.label}>
              {d}
            </Text>
          ))}
          {i.code ? null : <Text style={differs.length ? type.meta : type.label}>{says}</Text>}
        </View>
      ) : null}
      <View role="radiogroup" aria-label={first}>
        {i.files.map((f) => {
          const on = f.fileId === stays;
          const facts = [f.audio && soundOf(f.audio), f.audio && clock(f.audio.durationMs), bytesText(f.size)];
          const body = (
            <>
              {i.code ? null : (
                <View style={[styles.dot, on && styles.dotOn]}>
                  {on ? <Icon name="check" size={14} tint={color.onAmber} /> : null}
                </View>
              )}
              <View style={styles.text}>
                <Text style={[type.label, !on && !i.code && { color: color.sand }]}>
                  {facts.filter(Boolean).join(" · ")}
                </Text>
                <Text style={[type.mono, styles.any, { color: color.sand }]}>{f.path}</Text>
              </View>
            </>
          );
          return i.code ? (
            <View key={f.fileId} style={styles.file}>
              {body}
            </View>
          ) : (
            <Focusable
              key={f.fileId}
              role="radio"
              aria-checked={on}
              accessibilityState={{ checked: on }}
              scale={focusScale.row}
              onPress={() => onPick(f.fileId)}
              style={styles.file}
            >
              {body}
            </Focusable>
          );
        })}
      </View>
      <View style={styles.buttons}>
        {i.code ? null : (
          <>
            <Button
              label={t("musicToTrash")}
              name={`${t("musicToTrash")}: ${first}`}
              variant="outline"
              danger
              disabled={!stays}
              onPress={() =>
                askFiles({ change: { action: "trash", duplicates: i.id, keep: stays ? [stays] : [] }, name: says })
              }
            />
            <Button
              label={t("musicDupKeepAll")}
              name={`${t("musicDupKeepAll")}: ${first}`}
              variant="ghost"
              disabled={busy}
              onPress={() => void keepAll()}
            />
          </>
        )}
        <Button
          label={t("musicGoToAlbum")}
          name={`${t("musicGoToAlbum")}: ${first}`}
          variant="ghost"
          onPress={() => go(`/album/${i.albumId}`)}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  any: { overflowWrap: "anywhere" } as object,
  all: { gap: space[3], alignItems: "flex-start" },
  group: { gap: space[2], padding: space[4], borderRadius: radius.md, backgroundColor: color.ink2 },
  file: { flexDirection: "row", alignItems: "center", gap: space[3], minHeight: 56, paddingVertical: space[2] },
  text: { flex: 1, minWidth: 0 },
  dot: {
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 2,
    borderColor: color.sand,
    alignItems: "center",
    justifyContent: "center",
  },
  dotOn: { backgroundColor: color.amber, borderColor: color.amber },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: space[2] },
});
