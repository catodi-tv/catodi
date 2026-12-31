// The analysis cache (spec.md "Analysis cache", D24): a worker's probe, keyframe index, sprites and fingerprint of a
// file, kept on the cache disk next to the transcode folders, so a reset database or a reinstall asks no worker
// again. One folder per file path: `<cache>/analysis/<sha256(path)[0:32]>/` with `analysis.json` and the sprites.
import { createHash } from "node:crypto";
import { linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The worker kinds whose result depends only on the file and the payload. */
export const ANALYSIS_KINDS = [
  "transcode.probe",
  "transcode.keyframes",
  "transcode.keyframes-scan",
  "transcode.trickplay",
  "transcode.fingerprint",
] as const;
/** Kinds whose outputs (files in the job folder) are kept too. */
const WITH_FILES = new Set<string>(["transcode.trickplay"]);

type Entry = {
  path: string;
  size: number;
  mtimeMs: number;
  kinds: Record<string, { payload: unknown; result: unknown }>;
};

/**
 * JSON with sorted keys: Postgres' jsonb hands a payload back in its own key order. A sprite job's `keyframesMs` and
 * `fullRead` are left out: they only say how the worker finds the keyframes, the sheets are the same either way.
 */
const canon = (v: unknown) =>
  JSON.stringify(v, (_, x) =>
    x && typeof x === "object" && !Array.isArray(x)
      ? Object.fromEntries(
          Object.entries(x)
            .filter(([k]) => k !== "keyframesMs" && k !== "fullRead")
            .sort(([a], [b]) => (a < b ? -1 : 1)),
        )
      : x,
  );

const pathOf = (payload: unknown) => (payload as { source?: { path?: unknown } } | null)?.source?.path;

/** Hard links every finished output of `from` into `to` (same disk), falling back to nothing: a miss. */
function linkAll(from: string, to: string): boolean {
  const names = readdirSync(from).filter((n) => !n.startsWith("."));
  if (!names.length) return false;
  mkdirSync(to, { recursive: true });
  for (const n of names) {
    rmSync(join(to, n), { force: true });
    linkSync(join(from, n), join(to, n));
  }
  return true;
}

export function createAnalysisCache(cache: string) {
  const root = join(cache, "analysis");
  const dirOf = (path: string) => join(root, createHash("sha256").update(path).digest("hex").slice(0, 32));

  /** The file's entry while its size and mtime still match; null for a new or changed file. */
  function read(path: string): { dir: string; entry: Entry | null; size: number; mtimeMs: number } | null {
    let s: ReturnType<typeof statSync>;
    try {
      s = statSync(path);
    } catch {
      return null; // gone, or a worker-only mount: nothing to key on
    }
    const dir = dirOf(path);
    let entry: Entry | null = null;
    try {
      const e = JSON.parse(readFileSync(join(dir, "analysis.json"), "utf8")) as Entry;
      if (e.path === path && e.size === s.size && e.mtimeMs === s.mtimeMs) entry = e;
    } catch {}
    return { dir, entry, size: s.size, mtimeMs: s.mtimeMs };
  }

  return {
    root,

    /**
     * core.jobs `answerFrom`: the cached result of `kind` for this payload, its files linked into `out` (the job's
     * folder), or undefined (not cached, changed file, other payload, sprites gone).
     */
    lookup(kind: string, payload: unknown, out: string): unknown {
      const path = pathOf(payload);
      if (typeof path !== "string") return undefined;
      const hit = read(path)?.entry?.kinds[kind];
      if (!hit || canon(hit.payload) !== canon(payload)) return undefined;
      if (WITH_FILES.has(kind)) {
        try {
          if (!linkAll(join(dirOf(path), kind), out)) return undefined;
        } catch {
          return undefined;
        }
      }
      return hit.result;
    },

    /**
     * After a worker finished a job of `kind`: keeps its result and outputs (from `out`). A changed file starts a new
     * entry. Synchronous, so two results of one file never interleave their read and write.
     */
    store(kind: string, payload: unknown, result: unknown, out: string) {
      const path = pathOf(payload);
      if (typeof path !== "string") return;
      const r = read(path);
      if (!r) return;
      const entry: Entry = r.entry ?? { path, size: r.size, mtimeMs: r.mtimeMs, kinds: {} };
      if (!r.entry) rmSync(r.dir, { recursive: true, force: true });
      mkdirSync(r.dir, { recursive: true });
      if (WITH_FILES.has(kind)) {
        rmSync(join(r.dir, kind), { recursive: true, force: true });
        if (!linkAll(out, join(r.dir, kind))) return;
      }
      entry.kinds[kind] = { payload, result };
      const tmp = join(r.dir, ".analysis.json.part");
      writeFileSync(tmp, JSON.stringify(entry));
      renameSync(tmp, join(r.dir, "analysis.json"));
    },

    /** A file Catodi renamed or moved (`from` is gone, `to` the same bytes): its entry follows, nothing is read again. */
    moved(from: string, to: string) {
      const old = dirOf(from);
      try {
        const e = JSON.parse(readFileSync(join(old, "analysis.json"), "utf8")) as Entry;
        const s = statSync(to);
        if (e.path !== from || e.size !== s.size) return;
        const kinds = Object.fromEntries(
          Object.entries(e.kinds).map(([kind, k]) => {
            const p = k.payload as { source: object };
            return [kind, { ...k, payload: { ...p, source: { ...p.source, path: to } } }];
          }),
        );
        const dir = dirOf(to);
        rmSync(dir, { recursive: true, force: true });
        renameSync(old, dir);
        writeFileSync(join(dir, "analysis.json"), JSON.stringify({ ...e, path: to, mtimeMs: s.mtimeMs, kinds }));
      } catch {} // no entry, or none that can be kept: the next question asks a worker
    },
  };
}

export type AnalysisCache = ReturnType<typeof createAnalysisCache>;
