// Admin → Libraries: every library with its folders and its running or last scan; add libraries with the same picker
// as setup, change a library's name, language and folders, scan now (polled every two seconds while it runs, with its
// progress), its background analysis (one bar per unfinished step, followed while jobs run), its duplicates,
// Tidy names for its files (file-change.tsx), and remove it after a confirmation, which leaves its files alone.
import type { Schemas } from "@catodi/client";
import { languages } from "@catodi/i18n";
import {
  Badge,
  Button,
  Check,
  Choice,
  color,
  Empty,
  Field,
  Icon,
  Notice,
  radius,
  Section,
  space,
  type,
} from "@catodi/ui-core";
import { router } from "expo-router";
import { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { scanShare, scanTone } from "../../src/admin";
import { AdminPage } from "../../src/admin-ui";
import { api, call } from "../../src/api";
import { useFileChanges } from "../../src/file-change";
import { useAction, useLoad } from "../../src/hooks";
import { lang, t, when } from "../../src/i18n";
import { langName } from "../../src/library";
import { below, clash, type Folders, folderChoices, inputs, picks as offer, type Pick, rootOf } from "../../src/picker";
import { Picker, suggestionName } from "../../src/picker-ui";
import { Confirm } from "../../src/ui";

type Scan = Schemas["ScanSummary"];
type Library = Schemas["Library"];

/** One line about a scan, in the person's words. */
export function scanLine(s: Scan): string {
  if (s.state === "never") return t("scanNever");
  if (s.state === "queued" || s.state === "running")
    return s.progress?.total ? t("scanProgress", { done: s.progress.done, total: s.progress.total }) : t("scanRunning");
  const counts = t("scanCounts", { files: s.files, added: s.added, moved: s.moved, missing: s.missing });
  const at = s.finishedAt ? when(s.finishedAt) : "";
  const skipped = s.skipped ? ` · ${t("scanSkipped", { n: s.skipped })}` : "";
  return s.state === "failed" ? t("scanFailed", { when: at }) : `${t("scanDone", { when: at })} · ${counts}${skipped}`;
}

type Analysis = Schemas["LibraryHealth"]["libraries"][number]["analysis"];
const STEPS = [
  ["probed", "analysisRead"],
  ["keyframes", "analysisKeyframes"],
  ["thumbnails", "analysisThumbnails"],
  ["fingerprints", "analysisFingerprints"],
] as const;

/** The steps of a library's background analysis that have work (total above 0), and whether all are done. */
export function analysisSteps(a: Analysis) {
  const steps = STEPS.filter(([k]) => a[k].total > 0).map(([k, label]) => ({ key: k, label, ...a[k] }));
  return { steps, done: steps.every((s) => s.done >= s.total) };
}

/** One library's background analysis: one bar per unfinished step, or a single line once all are done. */
function AnalysisView({ a }: { a: Analysis }) {
  const { steps, done } = analysisSteps(a);
  const n = (v: number) => v.toLocaleString(lang());
  if (!steps.length) return null;
  if (done)
    return <Text style={[type.caption, { color: color.dust }]}>{t("analysisDone", { files: n(a.probed.done) })}</Text>;
  return (
    <View style={styles.analysis}>
      <Text style={[type.caption, { color: color.sand }]}>{t("analysisTitle")}</Text>
      {steps.map((s) => (
        <View key={s.key} style={styles.step}>
          <Text style={[type.caption, styles.stepLabel]}>{t(s.label)}</Text>
          <View
            style={[styles.track, styles.stepTrack]}
            role="progressbar"
            aria-label={t(s.label)}
            aria-valuenow={s.done}
            aria-valuemin={0}
            aria-valuemax={s.total}
          >
            <View style={[styles.bar, { width: `${Math.min(100, Math.round((s.done / s.total) * 100))}%` }]} />
          </View>
          <Text style={[type.caption, styles.stepCount]}>
            {t("analysisStep", { done: n(s.done), total: n(s.total) })}
          </Text>
        </View>
      ))}
    </View>
  );
}

const folders = () => call(api().GET("/api/v1/libraries/folders"));

export default function Libraries() {
  const list = useLoad(async () => {
    const [libs, f, health] = await Promise.all([
      call(api().GET("/api/v1/libraries")),
      folders(),
      call(api().GET("/api/v1/library-health")),
    ]);
    const scans = await Promise.all(
      libs.items.map((l) => call(api().GET("/api/v1/libraries/{lb}/scan", { params: { path: { lb: l.id } } }))),
    );
    // Paths are shown below the media root, as in the picker.
    const root = rootOf(f.items.map((i) => i.path));
    return libs.items.map((l, i) => ({
      ...l,
      shown: l.paths.map((p) => below(root, p)),
      scan: scans[i] as Scan,
      analysis: health.libraries.find((h) => h.id === l.id)?.analysis,
      // Analysis jobs queued or running anywhere: the page follows them while some step is unfinished.
      analysing: health.analysisQueue.queued + health.analysisQueue.running > 0,
    }));
  }, []);
  const act = useAction();
  const files = useFileChanges(list.reload);
  const [adding, setAdding] = useState<Pick[] | null>(null);
  const [editing, setEditing] = useState<{ lib: Library; folders: Folders } | null>(null);
  const names = (list.data ?? []).map((l) => l.name);
  const busy = list.data?.some((l) => l.scan.state === "queued" || l.scan.state === "running");
  const analysing = list.data?.some((l) => l.analysing && l.analysis && !analysisSteps(l.analysis).done);
  useEffect(() => {
    if (!busy && !analysing) return;
    // A scan moves in seconds; the analysis in minutes, so every ten seconds is enough for it.
    const id = setInterval(list.reload, busy ? 2000 : 10_000);
    return () => clearInterval(id);
  }, [busy, analysing, list.reload]);

  const scan = (lb: string) =>
    act.run(async () => {
      await call(api().POST("/api/v1/libraries/{lb}/scans", { params: { path: { lb } } }));
      list.reload();
    });
  const startAdding = () =>
    act.run(async () => {
      setEditing(null);
      setAdding(offer(await folders(), suggestionName, names));
    });
  const add = () =>
    act.run(async () => {
      // One at a time, so a refusal names the library it stopped at and the ones before it stay added.
      try {
        for (const body of inputs(adding ?? [])) {
          await call(api().POST("/api/v1/libraries", { body }));
          setAdding((p) => p?.filter((x) => !x.on || x.name.trim() !== body.name) ?? null);
        }
        setAdding(null);
      } finally {
        list.reload();
      }
    });
  const remove = (lb: string) =>
    act.run(async () => {
      await call(api().DELETE("/api/v1/libraries/{lb}", { params: { path: { lb } } }));
      list.reload();
    });
  const startEditing = (lib: Library) =>
    act.run(async () => {
      setAdding(null);
      setEditing({ lib, folders: await folders() });
    });

  const addClash = adding ? clash(adding, names) : null;
  const empty = list.data && !list.data.length;
  return (
    <AdminPage
      title={t("adminLibraries")}
      subtitle={list.data && list.data.length > 1 ? t("librariesCount", { n: list.data.length }) : null}
      loading={!list.data && !list.error}
      action={
        adding || empty ? null : (
          <Button label={t("libraryAdd")} icon="plus" onPress={startAdding} primary disabled={act.busy || !list.data} />
        )
      }
    >
      <Notice text={list.error ?? act.error} danger />
      {files.view}
      {adding ? (
        <Section title={t("libraryAdd")}>
          <Picker picks={adding} onChange={setAdding} />
          {addClash !== null ? <Notice text={t("pickerNameClash", { name: addClash })} danger /> : null}
          <Button
            label={t("libraryAddPicked")}
            onPress={add}
            primary
            disabled={act.busy || addClash !== null || !adding.some((p) => p.on)}
          />
          <Button label={t("cancel")} onPress={() => setAdding(null)} />
        </Section>
      ) : empty ? (
        <Empty
          title={t("librariesNone")}
          body={t("librariesEmptyBody")}
          action={<Button label={t("libraryAdd")} onPress={startAdding} primary disabled={act.busy} />}
        />
      ) : null}
      {editing ? (
        <Edit
          key={editing.lib.id}
          lib={editing.lib}
          folders={editing.folders}
          taken={names.filter((n) => n !== editing.lib.name)}
          onDone={() => {
            setEditing(null);
            list.reload();
          }}
        />
      ) : null}
      {list.data?.map((l) => {
        const running = l.scan.state === "queued" || l.scan.state === "running";
        const share = scanShare(l.scan);
        return (
          <View key={l.id} style={styles.card}>
            <View style={styles.cardHead}>
              <Icon name="folder" size={24} tint={color.sand} />
              <View style={styles.name}>
                <Text style={type.t3}>{l.name}</Text>
                {l.language ? <Badge label={l.language.toUpperCase()} /> : null}
              </View>
              <Button
                label={l.scan.state === "failed" ? t("scanAgain") : t("scanNow")}
                variant="outline"
                onPress={() => scan(l.id)}
                disabled={act.busy || running}
              />
              <Button label={t("libraryChange")} variant="ghost" onPress={() => startEditing(l)} disabled={act.busy} />
              <Button
                label={t("duplicatesTitle")}
                variant="ghost"
                onPress={() => router.push({ pathname: "/admin/duplicates/[lb]", params: { lb: l.id } })}
              />
              <Button
                label={t("filesTidy")}
                variant="ghost"
                onPress={() => files.ask({ change: { action: "tidy", library: l.id }, name: l.name })}
              />
              <Confirm
                label={t("remove")}
                ask={t("libraryRemoveAsk", { name: l.name })}
                onConfirm={() => remove(l.id)}
              />
            </View>
            <View style={styles.cardBody}>
              {l.language && !l.name.includes(langName(l.language)) ? (
                <Text style={type.meta}>{langName(l.language)}</Text>
              ) : null}
              <Text style={[type.mono, styles.paths]}>{l.shown.join(" · ")}</Text>
              <Text style={[type.caption, { color: color[scanTone(l.scan.state)] }]}>{scanLine(l.scan)}</Text>
              {l.analysis ? <AnalysisView a={l.analysis} /> : null}
              {share !== null ? (
                <View
                  style={styles.track}
                  role="progressbar"
                  aria-valuenow={Math.round(share * 100)}
                  aria-valuemin={0}
                  aria-valuemax={100}
                >
                  <View style={[styles.bar, { width: `${Math.round(share * 100)}%` }]} />
                </View>
              ) : null}
            </View>
          </View>
        );
      })}
    </AdminPage>
  );
}

/** Change one library: its name, content language and folders (a folder change rescans it). */
function Edit({
  lib,
  folders: f,
  taken,
  onDone,
}: {
  lib: Library;
  folders: Folders;
  taken: string[];
  onDone: () => void;
}) {
  const [name, setName] = useState(lib.name);
  const [language, setLanguage] = useState<string | null>(lib.language);
  const [paths, setPaths] = useState(() => folderChoices(lib.paths, f));
  const act = useAction();
  const options = [...new Set([...(lib.language ? [lib.language] : []), ...languages])];
  const named = clash([{ key: "", on: true, suggested: false, name, language, paths: [], shown: [] }], taken);
  const save = () =>
    act.run(async () => {
      const picked = paths.filter((p) => p.on).map((p) => p.path);
      const changed = String(picked) !== String(lib.paths);
      const body = { name: name.trim(), language, ...(changed ? { paths: picked } : {}) };
      await call(api().PATCH("/api/v1/libraries/{lb}", { params: { path: { lb: lib.id } }, body }));
      onDone();
    });
  return (
    <Section title={`${t("libraryChange")}: ${lib.name}`}>
      <Field label={t("pickerName")} value={name} onChangeText={setName} maxLength={40} />
      <Choice
        label={t("libraryLanguage")}
        options={[
          ...options.map((l) => ({ value: l as string | null, label: langName(l) })),
          { value: null, label: t("languageUnknown") },
        ]}
        value={language}
        onChange={setLanguage}
      />
      <Section title={t("libraryFolders")}>
        {paths.map((p) => (
          <Check
            key={p.path}
            label={p.shown}
            checked={p.on}
            onChange={(on) => setPaths(paths.map((x) => (x.path === p.path ? { ...x, on } : x)))}
          />
        ))}
      </Section>
      {named !== null ? <Notice text={t("pickerNameClash", { name: named })} danger /> : null}
      <Notice text={act.error} danger />
      <Button
        label={t("save")}
        onPress={save}
        primary
        disabled={act.busy || named !== null || !paths.some((p) => p.on)}
      />
      <Button label={t("cancel")} onPress={onDone} />
    </Section>
  );
}

const styles = StyleSheet.create({
  card: { minWidth: 0, gap: space[3], padding: space[4], borderRadius: radius.md, backgroundColor: color.ink2 },
  cardHead: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space[3] },
  name: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 200,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space[2],
  },
  cardBody: { minWidth: 0, gap: space[1], paddingLeft: 36 },
  // A folder path has no spaces to wrap at: it breaks anywhere, so a 390 px card never grows past the screen.
  paths: { color: color.dust, ...({ overflowWrap: "anywhere" } as object) },
  track: { height: 4, borderRadius: 2, backgroundColor: color.line, overflow: "hidden" },
  bar: { height: 4, borderRadius: 2, backgroundColor: color.requested },
  analysis: { gap: space[1], marginTop: space[2] },
  step: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: space[3], rowGap: space[1] },
  stepLabel: { color: color.dust, width: 140 },
  stepTrack: { flexGrow: 1, flexBasis: 120, minWidth: 80 },
  stepCount: { color: color.dust, minWidth: 110, fontVariant: ["tabular-nums"] },
});
