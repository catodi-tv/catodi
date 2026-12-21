// The release matrix (architecture §16, principle 4): the expected rows, judging a run against them, the codec rows
// as the worker's own self-test (the golden set, protocols/transcode golden.ts), the C1 page reader, and the store
// that keeps row results per commit.
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { type Backend, type CaseOutcome, EXPECTED, GOLDEN, type GoldenCaseId, SelftestResult } from "@catodi/transcode";

export const ROOT = join(import.meta.dir, "../..");
export type Status = "pass" | "fail" | "pending";
type Expect = "pass" | "unsupported";

export type Row = {
  runner: string;
  what: string;
  backend?: Backend;
  /** The row's expected results: for codec rows each golden case's outcome from golden.ts (never written in the YAML),
   * for the others every check of `checks` must pass. */
  cases?: Record<string, Expect>;
  /** Check id: what passes (non-codec rows). */
  checks?: Record<string, string>;
  /** Codec rows: real files for the cases that cannot be generated, relative to CATODI_MATRIX_MEDIA (CATODI_MATRIX_SOURCES overrides). */
  sources?: Partial<Record<GoldenCaseId, string>>;
  helloWithinS?: number;
  /** What the row's own flow waits for (its script, build or device is missing). */
  pending?: string;
  /** Everything the row waits for: its runner's `pending` and its own; empty when it can run. */
  waits: string[];
};
export type Runner = { machine: string; pending?: string };
export type Case = { outcome: CaseOutcome; seconds: number; ssim?: number; speed?: number; detail?: string };
export type RowResult = {
  id: string;
  sha: string;
  runner: string;
  status: Status;
  startedAt: string;
  seconds: number;
  cases?: Record<string, Case>;
  detail?: string;
};
export type Report = { sha: string; createdAt: string; green: boolean; rows: RowResult[] };

/** The rows tools/matrix has a flow for (index.ts); codec rows all share the self-test. Any other row needs `pending`. */
export const FLOWS = ["install", "server", "c1-hello", "music-boot", "ios", "tvos"];

export function loadExpected(path = join(ROOT, "matrix/expected.yaml")): Record<string, Row> {
  const doc = Bun.YAML.parse(readFileSync(path, "utf8")) as {
    sources?: Row["sources"];
    runners?: Record<string, Runner>;
    rows: Record<string, Row>;
  };
  const runners = doc.runners ?? {};
  // The runner's own file names (CATODI_MATRIX_SOURCES, a local YAML of case: path) win per case; never in the repo.
  const local = process.env.CATODI_MATRIX_SOURCES;
  const sources = { ...doc.sources, ...(local && (Bun.YAML.parse(readFileSync(local, "utf8")) as Row["sources"])) };
  for (const [id, row] of Object.entries(doc.rows)) {
    const bad = (why: string) => new Error(`matrix/expected.yaml: row ${id}: ${why}`);
    if (!row.runner || !row.what) throw bad("needs runner and what");
    const runner = runners[row.runner];
    if (!runner) throw bad(`runner ${row.runner} is not under runners`);
    if (row.cases) throw bad("cases come from protocols/transcode/golden.ts");
    if (row.backend && row.checks) throw bad("a codec row takes its cases from golden.ts, not checks");
    if (!row.backend && !FLOWS.includes(id) && !row.pending)
      throw bad("tools/matrix has no flow for it: say in pending what it waits for");
    row.waits = [
      ...(runner.pending ? [`runner ${row.runner}: ${runner.pending}`] : []),
      ...(row.pending ? [row.pending] : []),
    ];
    if (row.checks) row.cases = Object.fromEntries(Object.keys(row.checks).map((c) => [c, "pass" as const]));
    if (!row.backend) continue;
    const backend = row.backend;
    row.cases = Object.fromEntries(GOLDEN.map((g) => [g.id, EXPECTED[g.id][backend]]));
    row.sources = sources;
  }
  return doc.rows;
}

/** A row with expected results passes only when every one ended exactly as written (no extra, no missing). */
export function judge(row: Row, got: Record<string, Case>): Status {
  const want = Object.entries(row.cases ?? {});
  if (want.length !== Object.keys(got).length) return "fail";
  return want.every(([c, w]) => got[c]?.outcome === w) ? "pass" : "fail";
}

/** The dry run: one line per row with its runner, its expected results and what it waits for (or "ready"). */
export function plan(expected: Record<string, Row>): string[] {
  return Object.entries(expected).map(([id, row]) => {
    const n = Object.keys(row.cases ?? {}).length;
    const want = row.backend
      ? `${n} golden cases (golden.ts, ${row.backend})`
      : n
        ? `${n} checks`
        : row.helloWithinS
          ? `hello within ${row.helloWithinS} s`
          : "its script passes";
    const state = row.waits.length ? `pending: ${row.waits.join("; ")}` : "ready";
    return `${id.padEnd(14)}${row.runner.padEnd(12)}${want.padEnd(42)}${state}`;
  });
}

/** One result per expected row, for this commit only; a row without a result is pending. Green when all passed. */
export function merge(expected: Record<string, Row>, results: RowResult[], sha: string, now: Date): Report {
  const rows = Object.entries(expected).map(([id, row]): RowResult => {
    const r = results.find((x) => x.id === id && x.sha === sha);
    if (r) return r;
    return {
      id,
      sha,
      runner: row.runner,
      status: "pending",
      startedAt: now.toISOString(),
      seconds: 0,
      detail: row.waits.join("; ") || "not run",
    };
  });
  return { sha, createdAt: now.toISOString(), green: rows.every((r) => r.status === "pass"), rows };
}

/** `catodi-worker selftest` arguments: every case of the row, a real source where the row names one and media is set. */
export function selftestArgs(row: Row, media?: string): string[] {
  return Object.keys(row.cases ?? {}).map((id) => {
    const src = row.sources?.[id as GoldenCaseId];
    return src && media ? `${id}=${join(media, src)}` : id;
  });
}

/** The worker's self-test result as the row's cases, judged; a different backend than the row's fails the row. */
export function fromSelftest(row: Row, r: SelftestResult): Pick<RowResult, "status" | "cases" | "detail"> {
  const cases: Record<string, Case> = {};
  for (const c of r.cases) {
    const tail = c.capture?.stderrTail.trim().split("\n").at(-1);
    const detail = [c.code, tail].filter(Boolean).join(": ");
    cases[c.id] = {
      outcome: c.outcome,
      seconds: c.durationMs / 1000,
      ...(c.ssim !== undefined && { ssim: c.ssim }),
      ...(c.speed !== undefined && { speed: c.speed }),
      ...(detail && { detail }),
    };
  }
  const off = Object.entries(cases)
    .filter(([id, c]) => c.outcome !== row.cases?.[id])
    .map(([id, c]) =>
      c.outcome === "skipped"
        ? `${id}: needs a real source (set CATODI_MATRIX_MEDIA, and CATODI_MATRIX_SOURCES for other file names)`
        : `${id}: ${c.outcome}, expected ${row.cases?.[id] ?? "nothing"}${c.detail ? ` (${c.detail})` : ""}`,
    );
  if (r.backend !== row.backend) off.unshift(`the worker's probe chose ${r.backend}, not ${row.backend}`);
  const status = r.backend === row.backend ? judge(row, cases) : "fail";
  return { status, cases, ...(off.length && { detail: `${r.ffmpeg}\n${off.join("\n")}` }) };
}

/** A check row's results (id → passed and its detail), judged; the detail names the checks that failed. */
export function fromChecks(row: Row, got: Record<string, { ok: boolean; seconds: number; detail?: string }>) {
  const cases: Record<string, Case> = Object.fromEntries(
    Object.entries(got).map(([id, c]) => [
      id,
      { outcome: c.ok ? "pass" : "fail", seconds: c.seconds, ...(c.detail && { detail: c.detail }) },
    ]),
  );
  const off = Object.keys(row.cases ?? {})
    .filter((id) => cases[id]?.outcome !== "pass")
    .map((id) => `${id}: ${cases[id] ? `failed${cases[id].detail ? ` (${cases[id].detail})` : ""}` : "not run"}`);
  return { status: judge(row, cases), cases, ...(off.length && { detail: off.join("\n") }) };
}

/** Parses the self-test's stdout (one JSON line). */
export const parseSelftest = (stdout: string) =>
  SelftestResult.parse(JSON.parse(stdout.trim().split("\n").at(-1) ?? ""));

export type Exec = (argv: string[]) => Promise<{ code: number; stdout: string; out: string }>;

/** A row's whole run may take this long (the CPU tone-maps 4K HDR); then it is killed and fails. */
const RUN_TIMEOUT_MS = 30 * 60_000;

/** Runs argv locally: the exit code, the whole stdout, and the last 2 KB of stdout and stderr. */
export const execLocal: Exec = async (argv) => {
  const p = Bun.spawn(argv, { stdout: "pipe", stderr: "pipe", timeout: RUN_TIMEOUT_MS });
  const [stdout, err, code] = await Promise.all([
    new Response(p.stdout).text(),
    new Response(p.stderr).text(),
    p.exited,
  ]);
  return { code, stdout, out: (stdout + err).slice(-2048) };
};

/** Runs a command inside an image (the catodi-worker as shipped), with the backend's device mapping. */
export function execInImage(image: string, backend: Backend, name: string, media?: string): Exec {
  const device: Partial<Record<Backend, string[]>> = {
    // One worker per render node, mapped under its own name: the iHD driver finds its GPU through the node's name in
    // sysfs, so renderD129 mapped as renderD128 fails to open (measured on the PC, W1.13).
    vaapi: (() => {
      const node = `/dev/dri/${process.env.CATODI_RENDER_NODE ?? "renderD128"}`;
      // The node's group, so the image's uid 1000 may open it (CATODI_RENDER_GID when the host path is not visible).
      const gid = process.env.CATODI_RENDER_GID ?? (existsSync(node) ? String(statSync(node).gid) : "render");
      return ["--device", node, "--group-add", gid];
    })(),
    nvenc: ["--gpus", "all"],
  };
  device.qsv = device.vaapi;
  return (argv) =>
    execLocal([
      "docker",
      "run",
      "--rm",
      "--name",
      `${name}-${Date.now()}`,
      // The matrix shares household machines: capped like every matrix job (D12).
      "--cpuset-cpus",
      process.env.CATODI_MATRIX_CPUS ?? "0-7",
      ...(media ? ["-v", `${media}:${media}:ro`] : []),
      ...(device[backend] ?? []),
      "--entrypoint",
      argv[0] as string,
      image,
      ...argv.slice(1),
    ]);
}

/** The visible text of the first page behind a Chrome DevTools endpoint (ares-inspect on the TV), or undefined. */
export async function pageText(base: string, timeoutMs = 3000): Promise<string | undefined> {
  const pages = (await fetch(`${base}/json/list`, { signal: AbortSignal.timeout(timeoutMs) }).then((r) =>
    r.json(),
  )) as {
    webSocketDebuggerUrl?: string;
  }[];
  const url = pages.find((p) => p.webSocketDebuggerUrl)?.webSocketDebuggerUrl;
  if (!url) return undefined;
  const ws = new WebSocket(url);
  try {
    return await new Promise<string | undefined>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("devtools did not answer")), timeoutMs);
      ws.onerror = () => reject(new Error("devtools connection failed"));
      ws.onopen = () =>
        ws.send(
          JSON.stringify({
            id: 1,
            method: "Runtime.evaluate",
            params: { expression: "document.body.innerText", returnByValue: true },
          }),
        );
      ws.onmessage = (m) => {
        const msg = JSON.parse(String(m.data)) as { id?: number; result?: { result?: { value?: string } } };
        if (msg.id !== 1) return;
        clearTimeout(timer);
        resolve(msg.result?.result?.value);
      };
    });
  } finally {
    ws.close();
  }
}

/** Row results live per commit in a Gitea generic package, so rows from different machines meet in one report. */
export const STORE = "https://gitea.example.com/api/packages/catodi-tv/generic/catodi-matrix";

export function store(auth: { user: string; token: string }, base = STORE) {
  const headers = { authorization: `Basic ${btoa(`${auth.user}:${auth.token}`)}` };
  const url = (sha: string, file: string) => `${base}/${sha}/${file}`;
  return {
    /** Replaces the file: a row run again for the same commit overwrites its earlier result. */
    async put(sha: string, file: string, body: string) {
      const del = await fetch(url(sha, file), { method: "DELETE", headers });
      if (!del.ok && del.status !== 404) throw new Error(`store: DELETE ${file} gave ${del.status}`);
      const res = await fetch(url(sha, file), { method: "PUT", headers, body });
      if (!res.ok) throw new Error(`store: PUT ${file} gave ${res.status}`);
    },
    async get(sha: string, file: string): Promise<string | undefined> {
      const res = await fetch(url(sha, file), { headers });
      if (res.status === 404) return undefined;
      if (!res.ok) throw new Error(`store: GET ${file} gave ${res.status}`);
      return res.text();
    },
  };
}

/** One run of the simulator tour (tools/ios-tour/tour.ts --flows writes it as steps.json); `error`: it broke off. */
export type TourRun = { error: string; steps: { name: string; status: "ok" | "fail" | "skip"; note: string }[] };
const VIDEO = ["flows-iphone", "flows-ipad"];
const MUSIC = ["flows-music-iphone", "flows-music-ipad"];
/** The ios and tvos rows: the tours they run (tour.ts arguments) and, per check, the runs and the steps that must pass. */
export const TOURS: Record<string, { tours: string[][]; checks: Record<string, { runs: string[]; steps: string[] }> }> =
  {
    ios: {
      tours: [
        ["iphone", "ipad"],
        ["music", "iphone", "ipad"],
      ],
      checks: {
        "sign-in": { runs: [...VIDEO, ...MUSIC], steps: ["connect", "code", "home"] },
        home: { runs: VIDEO, steps: ["browse-home"] },
        search: { runs: VIDEO, steps: ["search-open-title"] },
        "direct-play": { runs: VIDEO, steps: ["play"] },
        seek: { runs: VIDEO, steps: ["pause", "seek", "resume"] },
        back: { runs: VIDEO, steps: ["back"] },
        music: { runs: MUSIC, steps: ["album", "play", "next", "playing-screen"] },
      },
    },
    tvos: {
      tours: [["tv"]],
      checks: {
        "sign-in": { runs: ["flows-tv"], steps: ["connect", "code", "home"] },
        home: { runs: ["flows-tv"], steps: ["home-rows", "movies"] },
        "direct-play": { runs: ["flows-tv"], steps: ["open-title", "play"] },
        seek: { runs: ["flows-tv"], steps: ["pause", "seek", "resume"] },
        back: { runs: ["flows-tv"], steps: ["menu-back"] },
      },
    },
  };

/**
 * One check of a tour row: every named step passed in every named run, and none of those runs broke off or left a
 * crash report. Returns the steps' notes; throws what failed.
 */
export function judgeTour(runs: Record<string, TourRun | undefined>, need: { runs: string[]; steps: string[] }) {
  const notes: string[] = [];
  for (const id of need.runs) {
    const run = runs[id];
    if (!run) throw new Error(`${id}: no result`);
    if (run.error) throw new Error(`${id}: broke off: ${run.error}`);
    const crash = run.steps.find((s) => s.name === "crash-reports");
    if (crash) throw new Error(`${id}: crashed: ${crash.note}`);
    for (const name of need.steps) {
      const s = run.steps.find((x) => x.name === name);
      if (s?.status !== "ok") throw new Error(`${id} ${name}: ${s ? `${s.status}: ${s.note}` : "not run"}`);
      if (s.note) notes.push(`${id} ${name}: ${s.note}`);
    }
  }
  return notes.join("\n") || undefined;
}
