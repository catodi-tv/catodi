// Changes of music files (products/music/cleanup/spec.md), for admins: a dialog shows what would happen, file by file,
// and carries out exactly that once confirmed. It goes on when the dialog closes; `Changes` shows what is under way.
// One host per page (inside `Scroll`), as for "Request again".
import { bytesText } from "@catodi/account";
import type { cleanup } from "@catodi/contract/music";
import type { Key } from "@catodi/i18n";
import { Button, color, Dialog, Notice, Progress, radius, space, type } from "@catodi/ui-core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import type { z } from "zod";
import { DIFFERS } from "./admin.ts";
import { ApiError, errorKey, music } from "./api.ts";
import { t } from "./i18n.ts";
import { useOnce } from "./ui.tsx";

type Change = z.input<typeof cleanup.FileChange>;
type Plan = z.output<typeof cleanup.FilePlan>;
type State = z.output<typeof cleanup.FileChangeState>;
/** `onDone`: after the dialog closed on a change that did all it said. */
type Asked = { change: Change; name: string; onDone?: () => void };

const FILES = "/api/v1/library-files";
const says = { trash: "filesPlanTrash", restore: "filesPlanRestore", purge: "filesPlanPurge" } as const;
const verb = { trash: "musicToTrash", restore: "filesRestore", purge: "filesPurge" } as const;
/** core.files' words for these name the video server's compose file, and people who watch. */
const OWN: Record<string, Key> = { "files.read-only": "musicFilesReadOnly", "files.in-use": "musicFilesInUse" };
export const fileWhy = (code: string) => t(OWN[code] ?? errorKey(new ApiError(code, 0)));
const going = (s: Pick<State, "state">) => s.state === "queued" || s.state === "running";

const hosts = new Set<(o: Asked) => void>();
export const askFiles = (o: Asked) => void [...hosts].at(-1)?.(o);

export function FilesHost() {
  const [asked, setAsked] = useState<Asked | null>(null);
  useEffect(() => {
    hosts.add(setAsked);
    return () => void hosts.delete(setAsked);
  }, []);
  return asked ? <ChangeDialog asked={asked} onClose={() => setAsked(null)} /> : null;
}

/** The last changes, asked for again while one is under way, or until `id` is there; then every page loads anew. */
function useChanges(id?: string) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["file-changes"],
    queryFn: () => music<{ items: State[] }>("GET", `${FILES}/changes`),
    refetchInterval: ({ state: { data } }) =>
      data?.items.some(going) || (id && !data?.items.some((x) => x.id === id)) ? 1000 : false,
  });
  const n = q.data?.items.filter(going).length ?? 0;
  const before = useRef(0);
  useEffect(() => {
    if (n < before.current) void qc.invalidateQueries();
    before.current = n;
  }, [n, qc]);
  return q;
}

function ChangeDialog({ asked: { change, name, onDone }, onClose }: { asked: Asked; onClose: () => void }) {
  const qc = useQueryClient();
  const [plan, setPlan] = useState<Plan | null>(null);
  const [started, setStarted] = useState<State | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { busy, once } = useOnce();
  const list = useChanges(started?.id);
  const state = started && (list.data?.items.find((x) => x.id === started.id) ?? started);

  const run = (fn: () => Promise<unknown>) =>
    once(async () => {
      setError(null);
      try {
        await fn();
      } catch (e) {
        setError(e instanceof ApiError ? fileWhy(e.code) : t(errorKey(e)));
      }
    })();
  const look = async (cursor?: string): Promise<void> => {
    const p = await music<Plan>("POST", `${FILES}/plan`, { change, limit: 50, cursor });
    // Another plan by now: its list starts anew.
    if (cursor && p.id !== plan?.id) return look();
    setPlan(cursor && plan ? { ...p, items: [...plan.items, ...p.items] } : p);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: the first look; later ones follow a press
  useEffect(() => void run(() => look()), []);
  const start = () =>
    run(async () => {
      try {
        setStarted(await music<State>("POST", `${FILES}/changes`, { change, plan: plan?.id }));
        void qc.invalidateQueries();
      } catch (e) {
        if (e instanceof ApiError && e.code === "files.plan-changed") await look();
        throw e;
      }
    });
  const close = () => {
    onClose();
    if (state?.state === "done" && !state.failed) onDone?.();
  };

  const running = !!state && going(state);
  const title = t(change.duplicates === "all" ? "musicDupClean" : verb[change.action]);
  return (
    <Dialog label={title} width={640} onClose={close}>
      <ScrollView style={styles.shrink} contentContainerStyle={styles.body}>
        <View style={styles.head}>
          <Text role="heading" aria-level={2} style={type.t2}>
            {title}
          </Text>
          {name ? <Text style={[type.body, styles.any, { color: color.sand }]}>{name}</Text> : null}
        </View>
        {state ? (
          <Outcome s={state} />
        ) : plan ? (
          <PlanView
            plan={plan}
            change={change}
            busy={busy}
            onMore={() => run(() => look(plan.nextCursor ?? undefined))}
          />
        ) : error ? null : (
          <Text style={type.body}>{t("loading")}</Text>
        )}
      </ScrollView>
      <View style={styles.foot}>
        <Notice text={error} danger />
        <View style={styles.buttons}>
          {running ? (
            <Button
              label={t("filesStop")}
              variant="outline"
              disabled={busy}
              onPress={() => run(async () => setStarted(await music<State>("DELETE", `${FILES}/changes/${state.id}`)))}
            />
          ) : null}
          <Button label={t(state ? "close" : "cancel")} variant={state ? "filled" : "ghost"} onPress={close} />
          {state ? null : (
            <Button
              label={t(verb[change.action])}
              variant={change.action === "restore" ? "primary" : "outline"}
              danger={change.action !== "restore"}
              disabled={busy || !plan?.files || !!plan.code}
              onPress={start}
            />
          )}
        </View>
      </View>
    </Dialog>
  );
}

function PlanView({
  plan: p,
  change,
  busy,
  onMore,
}: {
  plan: Plan;
  change: Change;
  busy: boolean;
  onMore: () => void;
}) {
  const left = Object.entries(p.left).filter(([, n]) => n);
  const notes = [
    p.files
      ? t(says[change.action], { n: p.files, size: bytesText(p.bytes) })
      : p.problems
        ? null
        : t("files.nothing-to-do"),
    p.items.some((i) => i.stays) ? t("musicDupFollow") : null,
    p.problems && !p.code ? t("filesPlanProblems", { n: p.problems }) : null,
    p.linked ? t("filesPlanLinked", { n: p.linked }) : null,
    left.length ? t("musicDupLeft", { n: left.reduce((sum, [, n]) => sum + n, 0) }) : null,
  ];
  return (
    <>
      {p.code ? <Notice text={fileWhy(p.code)} danger /> : null}
      {notes.map((n) =>
        n ? (
          <Text key={n} style={type.body}>
            {n}
          </Text>
        ) : null,
      )}
      {left.length ? (
        <View>
          {left.map(([why, n]) => (
            <Text key={why} style={type.meta}>{`${n} × ${t(DIFFERS[why as keyof typeof DIFFERS])}`}</Text>
          ))}
        </View>
      ) : null}
      <Paths
        items={p.items.map((i) => ({
          path: i.path,
          danger: i.code && i.code !== p.code ? fileWhy(i.code) : null,
          note: i.stays ? t("musicDupKept", { path: i.stays }) : null,
        }))}
      />
      {p.nextCursor ? <Button label={t("musicShowMore")} variant="outline" onPress={onMore} disabled={busy} /> : null}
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
              ? fileWhy(s.code ?? "")
              : t(s.state === "cancelled" ? "filesStopped" : "filesDone", { n: s.done })
          }
          danger={s.state === "failed"}
        />
      )}
      {s.failed ? <Notice text={t("filesFailed", { n: s.failed })} danger /> : null}
      <Paths items={s.failures.map((f) => ({ path: f.path, danger: fileWhy(f.code), note: null }))} />
    </>
  );
}

const Paths = ({ items }: { items: { path: string; danger: string | null; note: string | null }[] }) =>
  items.length ? (
    <View style={styles.list}>
      {items.map((i, n) => (
        <View key={i.path} style={[styles.item, n > 0 && styles.line]}>
          <Text style={[type.mono, styles.any]}>{i.path}</Text>
          {i.danger ? <Text style={[type.caption, { color: color.danger }]}>{i.danger}</Text> : null}
          {i.note && !i.danger ? <Text style={[type.caption, styles.any, { color: color.sand }]}>{i.note}</Text> : null}
        </View>
      ))}
    </View>
  ) : null;

const Bar = ({ s }: { s: State }) => (
  <View
    style={styles.bar}
    role="progressbar"
    aria-label={nameOf(s)}
    aria-valuenow={Math.round(s.progress * 100)}
    aria-valuemin={0}
    aria-valuemax={100}
  >
    <Progress value={s.progress} />
  </View>
);

const nameOf = (s: State) => `${t(verb[s.action])}: ${s.name || t("musicHealthDuplicates")}`;

/** The changes under way, on the pages they start from. */
export function Changes() {
  const running = useChanges().data?.items.filter(going) ?? [];
  return running.map((s) => (
    <View key={s.id} style={styles.running}>
      <Text style={type.label}>{nameOf(s)}</Text>
      <Text style={type.meta}>{t("analysisStep", { done: s.done, total: s.total })}</Text>
      <Bar s={s} />
    </View>
  ));
}

const styles = StyleSheet.create({
  // A path has no spaces to wrap at: it breaks anywhere.
  any: { overflowWrap: "anywhere" } as object,
  shrink: { flexShrink: 1 },
  body: { gap: space[4], padding: space[6], paddingBottom: space[3] },
  head: { gap: space[1] },
  foot: { paddingTop: space[3], paddingHorizontal: space[6], paddingBottom: space[6] },
  buttons: { flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: space[3] },
  list: { borderRadius: radius.md, backgroundColor: color.ink1, overflow: "hidden" },
  item: { gap: 2, paddingVertical: space[2], paddingHorizontal: space[3] },
  line: { borderTopWidth: 1, borderColor: color.line },
  // Progress lies over a picture elsewhere (absolute, 10 px in): a strip of its own here.
  bar: { height: 24, marginHorizontal: -10 },
  running: { padding: space[4], borderRadius: radius.md, backgroundColor: color.ink2 },
});
