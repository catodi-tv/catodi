// Changes of files (products/video/cleanup/spec.md), wherever the admin pages offer one: the sheet asks for a name or a
// place where one is needed, shows what would happen file by file, and carries out exactly that list once confirmed.
// It goes on when the sheet closes; the pages show what is under way.
import { ApiError, bytesText } from "@catodi/account";
import type { Schemas } from "@catodi/client";
import type { Key } from "@catodi/i18n";
import { Button, Check, Choice, color, Field, Notice, Progress, radius, space, type } from "@catodi/ui-core";
import { router } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { codeKey } from "./admin.ts";
import { api, call } from "./api.ts";
import { useAction, useLoad } from "./hooks.ts";
import { t } from "./i18n.ts";
import { Sheet } from "./listparts.tsx";
import { below, rootOf } from "./picker.ts";

type FileChange = Schemas["FileChange"];
type Plan = Schemas["FilePlan"];
type State = Schemas["FileChangeState"];

/** What a page asks for: the change, what it is about, and for a new name the one it has. */
type Asked = { change: FileChange; name: string; now?: string };

const verb: Record<FileChange["action"], Key> = {
  trash: "filesDelete",
  rename: "filesRename",
  tidy: "filesTidy",
  move: "filesMove",
  restore: "filesRestore",
  purge: "filesPurge",
};
const says: Record<FileChange["action"], Key> = {
  trash: "filesPlanTrash",
  rename: "filesPlanRename",
  tidy: "filesPlanRename",
  move: "filesPlanMove",
  restore: "filesPlanRestore",
  purge: "filesPlanPurge",
};
const going = (s: Pick<State, "state">) => s.state === "queued" || s.state === "running";
const why = (code: string) => t(codeKey(code) ?? "errorGeneric");

const changes = async () => (await call(api().GET("/api/v1/library-files/changes"))).items;
const stop = (jb: string) => call(api().DELETE("/api/v1/library-files/changes/{jb}", { params: { path: { jb } } }));

/** `onClose` also after a change: the page loads again. */
function ChangeSheet({ asked, onClose }: { asked: Asked; onClose: () => void }) {
  const form = asked.change.action === "rename" || asked.change.action === "move";
  const [change, setChange] = useState<FileChange | null>(form ? null : asked.change);
  const [draft, setDraft] = useState<FileChange>({ ...asked.change, ...(asked.now ? { name: asked.now } : {}) });
  const [plan, setPlan] = useState<Plan | null>(null);
  const [state, setState] = useState<State | null>(null);
  /** Tidy names needs to know the title: Identify comes first. */
  const [unmatched, setUnmatched] = useState(false);
  const act = useAction();
  const phone = useWindowDimensions().width < 768;

  const look = async (c: FileChange, cursor?: string): Promise<void> => {
    const p = await call(api().POST("/api/v1/library-files/plan", { body: { change: c, limit: 50, cursor } }));
    // Another plan by now: its list starts anew.
    if (cursor && p.id !== plan?.id) return look(c);
    setPlan(cursor && plan ? { ...p, items: [...plan.items, ...p.items] } : p);
  };
  const ask = (c: FileChange) =>
    act.run(async () => {
      await look(c).catch((err) => {
        setUnmatched(err instanceof ApiError && err.code === "files.unmatched");
        throw err;
      });
      setChange(c);
    });
  // biome-ignore lint/correctness/useExhaustiveDependencies: the first look; later ones follow a press
  useEffect(() => void (change && ask(change)), []);
  const start = () =>
    act.run(async () => {
      if (!change || !plan) return;
      try {
        const body = { change, plan: plan.id };
        setState(await call(api().POST("/api/v1/library-files/changes", { body })));
      } catch (err) {
        if (err instanceof ApiError && err.code === "files.plan-changed") await look(change);
        throw err;
      }
    });
  const running = !!state && going(state);
  useEffect(() => {
    if (!running) return;
    const id = setInterval(async () => {
      // One missed answer is no news: the next one tells.
      const now = (await changes().catch(() => [])).find((x) => x.id === state?.id);
      if (now) setState(now);
    }, 1000);
    return () => clearInterval(id);
  }, [running, state?.id]);

  const { action } = asked.change;
  const label = t(action === "rename" && !asked.change.file ? "filesRenameFolder" : verb[action]);
  const ready = !!plan && plan.files > 0 && !plan.code;
  const risky = action === "trash" || action === "purge";
  const main = state ? (
    running ? null : (
      <Button label={t("close")} primary onPress={onClose} />
    )
  ) : unmatched ? (
    <Button
      label={t("identifyTitle")}
      primary
      onPress={() => {
        onClose();
        router.push({ pathname: "/admin/identify/[ti]", params: { ti: asked.change.title ?? "" } });
      }}
    />
  ) : change ? (
    <Button
      label={label}
      variant={risky ? "outline" : "primary"}
      danger={risky}
      onPress={start}
      disabled={act.busy || !ready}
    />
  ) : (
    <Button
      label={t("filesPreview")}
      primary
      onPress={() => ask(draft)}
      disabled={act.busy || (action === "rename" ? !draft.name?.trim() || draft.name === asked.now : !draft.toLibrary)}
    />
  );
  const other = running ? (
    <Button
      label={t("filesStop")}
      variant="outline"
      onPress={() => act.run(async () => setState(await stop(state.id)))}
      disabled={act.busy}
    />
  ) : state ? null : change && form ? (
    <Button label={t("back")} variant="ghost" onPress={() => (act.setError(null), setChange(null))} />
  ) : (
    <Button label={t("cancel")} variant="ghost" onPress={onClose} />
  );

  return (
    <Sheet
      wide
      title={label}
      onClose={onClose}
      foot={
        <>
          {act.error ? <Notice text={act.error} danger /> : null}
          {phone ? (
            <>
              {main}
              {other}
            </>
          ) : (
            <View style={styles.foot}>
              {other}
              {main}
            </View>
          )}
        </>
      }
    >
      <Text style={[type.body, styles.any, { color: color.sand }]}>{asked.name}</Text>
      {state ? (
        <Outcome s={state} />
      ) : change ? (
        plan ? (
          <PlanView
            plan={plan}
            change={change}
            busy={act.busy}
            onMore={() => act.run(() => look(change, plan.nextCursor ?? undefined))}
            onKeep={(keepWanted) => ask({ ...change, keepWanted })}
          />
        ) : act.error ? null : (
          <Text style={type.body}>{t("loading")}</Text>
        )
      ) : action === "rename" ? (
        <Field
          label={t("filesNewName")}
          value={draft.name ?? ""}
          onChangeText={(name) => setDraft({ ...draft, name })}
          onSubmitEditing={() => ask(draft)}
          maxLength={200}
          autoFocus
        />
      ) : (
        <Where draft={draft} onChange={setDraft} />
      )}
    </Sheet>
  );
}

/** Where a move goes: a library, one of its folders when it has several, and a folder inside it. */
function Where({ draft, onChange }: { draft: FileChange; onChange: (c: FileChange) => void }) {
  const libs = useLoad(() => call(api().GET("/api/v1/libraries")), []);
  const [root, setRoot] = useState<string | null>(null);
  const [inner, setInner] = useState("");
  const items = libs.data?.items ?? [];
  const lib = items.find((l) => l.id === draft.toLibrary);
  const media = rootOf(items.flatMap((l) => l.paths));
  const pick = (toLibrary: string, at: string | null, sub: string) => {
    setRoot(at);
    setInner(sub);
    const below = sub
      .split("/")
      .map((x) => x.trim())
      .filter(Boolean)
      .join("/");
    const base = at ?? (below ? items.find((l) => l.id === toLibrary)?.paths[0] : undefined);
    onChange({ ...draft, toLibrary, toFolder: base && [base, below].filter(Boolean).join("/") });
  };
  return (
    <>
      {libs.error ? <Notice text={libs.error} danger /> : null}
      {items.length ? (
        <Choice<string | null>
          label={t("filesMoveTo")}
          options={items.map((l) => ({ value: l.id, label: l.name }))}
          value={draft.toLibrary ?? null}
          onChange={(id) => id && pick(id, null, inner)}
        />
      ) : null}
      {lib && lib.paths.length > 1 ? (
        <Choice<string | null>
          label={t("filesMoveFolder")}
          options={[
            { value: null, label: t("filesMoveAuto") },
            ...lib.paths.map((p) => ({ value: p, label: below(media, p) })),
          ]}
          value={root}
          onChange={(p) => pick(lib.id, p, inner)}
        />
      ) : null}
      {lib ? <Field label={t("filesMoveSub")} value={inner} onChangeText={(x) => pick(lib.id, root, x)} /> : null}
    </>
  );
}

function PlanView({
  plan: p,
  change,
  busy,
  onMore,
  onKeep,
}: {
  plan: Plan;
  change: FileChange;
  busy: boolean;
  onMore: () => void;
  onKeep: (on: boolean) => void;
}) {
  const { action } = change;
  const nothing = action === "tidy" && !p.problems ? "filesTidyAlready" : "files.nothing-to-do";
  const notes = [
    p.files ? t(says[action], { n: p.files, size: bytesText(p.bytes) }) : p.problems ? null : t(nothing),
    p.files && (action === "trash" || action === "purge") ? t("filesPlanAlong") : null,
    p.problems ? t("filesPlanProblems", { n: p.problems }) : null,
    p.files && p.skipped ? t("filesPlanSkipped", { n: p.skipped }) : null,
    p.copies ? t("filesPlanCopies", { n: p.copies, free: bytesText(p.freeBytes ?? 0) }) : null,
    p.linked ? t("filesPlanLinked", { n: p.linked }) : null,
  ];
  return (
    <>
      {p.code ? <Notice text={why(p.code)} danger /> : null}
      {notes.map((n) =>
        n ? (
          <Text key={n} style={type.body}>
            {n}
          </Text>
        ) : null,
      )}
      {p.service === "cannot" && p.files ? <Notice text={t("filesPlanCannot")} danger /> : null}
      {action === "trash" && p.service === "told" && p.files ? (
        <Check
          label={t("filesKeepWanted")}
          detail={t("filesKeepWantedHint")}
          checked={!!change.keepWanted}
          onChange={(on) => !busy && onKeep(on)}
        />
      ) : null}
      {p.items.length ? (
        <View style={styles.list}>
          {p.items.map((i, n) => (
            <View key={i.file} style={[styles.item, n > 0 && styles.line]}>
              <Text style={[type.mono, styles.any, i.to && !i.code ? { color: color.sand } : null]}>{i.from}</Text>
              {i.code ? (
                <Text style={[type.caption, { color: color.danger }]}>{why(i.code)}</Text>
              ) : i.to && i.to !== i.from ? (
                <Text style={[type.mono, styles.any]}>{`→ ${i.to}`}</Text>
              ) : null}
            </View>
          ))}
        </View>
      ) : null}
      {p.nextCursor ? <Button label={t("browseMore")} variant="outline" onPress={onMore} disabled={busy} /> : null}
    </>
  );
}

/** How a change goes, or how it ended. */
function Outcome({ s }: { s: State }) {
  return (
    <>
      {going(s) ? (
        <>
          <Text style={type.body}>{t("analysisStep", { done: s.done, total: s.total })}</Text>
          <Bar s={s} />
          <Text style={[type.body, { color: color.sand }]}>{t("filesGoesOn")}</Text>
        </>
      ) : (
        <Notice
          text={
            s.state === "failed"
              ? why(s.code ?? "")
              : t(s.state === "cancelled" ? "filesStopped" : "filesDone", { n: s.done })
          }
          danger={s.state === "failed"}
        />
      )}
      {s.failed ? <Notice text={t("filesFailed", { n: s.failed })} danger /> : null}
      {s.failures.length ? (
        <View style={styles.list}>
          {s.failures.map((f, n) => (
            <View key={f.path} style={[styles.item, n > 0 && styles.line]}>
              <Text style={[type.mono, styles.any]}>{f.path}</Text>
              <Text style={[type.caption, { color: color.danger }]}>{why(f.code)}</Text>
            </View>
          ))}
        </View>
      ) : null}
    </>
  );
}

const Bar = ({ s }: { s: State }) => (
  <View
    style={styles.bar}
    role="progressbar"
    aria-label={`${t(verb[s.action])}: ${s.name}`}
    aria-valuenow={Math.round(s.progress * 100)}
    aria-valuemin={0}
    aria-valuemax={100}
  >
    <Progress value={s.progress} />
  </View>
);

/**
 * For a page that changes files: `ask` opens the sheet, `view` is that sheet and every change under way. `reload` is
 * the page's own, called when the sheet closes and when a change ended.
 */
export function useFileChanges(reload: () => void) {
  const [asked, ask] = useState<Asked | null>(null);
  const list = useLoad(changes, []);
  const act = useAction();
  const running = list.data?.filter(going) ?? [];
  const n = running.length;
  const before = useRef(0);
  const latest = useRef(reload);
  latest.current = reload;
  useEffect(() => {
    if (n < before.current) latest.current();
    before.current = n;
    if (!n) return;
    const id = setInterval(list.reload, 2000);
    return () => clearInterval(id);
  }, [n, list.reload]);
  const view = (
    <>
      {running.length ? (
        <View style={styles.list}>
          {running.map((s, n) => (
            <View key={s.id} style={[styles.running, n > 0 && styles.line]}>
              <View style={styles.what}>
                <Text style={type.label}>{`${t(verb[s.action])}: ${s.name}`}</Text>
                <Text style={type.meta}>{t("analysisStep", { done: s.done, total: s.total })}</Text>
                <Bar s={s} />
              </View>
              <Button
                label={t("filesStop")}
                variant="outline"
                onPress={() => act.run(async () => (await stop(s.id), list.reload()))}
                disabled={act.busy}
              />
            </View>
          ))}
        </View>
      ) : null}
      {act.error ? <Notice text={act.error} danger /> : null}
      {asked ? (
        <ChangeSheet
          asked={asked}
          onClose={() => {
            ask(null);
            list.reload();
            reload();
          }}
        />
      ) : null}
    </>
  );
  return { ask, view };
}

const styles = StyleSheet.create({
  // A path has no spaces to wrap at: it breaks anywhere.
  any: { overflowWrap: "anywhere" } as object,
  foot: { flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: space[3] },
  list: { borderRadius: radius.md, backgroundColor: color.ink1, overflow: "hidden" },
  item: {
    gap: 2,
    paddingVertical: space[2],
    paddingHorizontal: space[3],
  },
  line: { borderTopWidth: 1, borderColor: color.line },
  // Progress lies over a picture elsewhere (absolute, 10 px in): a strip of its own here.
  bar: { height: 24, marginHorizontal: -10 },
  running: { flexDirection: "row", alignItems: "center", gap: space[4], padding: space[4] },
  what: { flex: 1, minWidth: 0 },
});
