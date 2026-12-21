import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EXPECTED, GOLDEN, type SelftestResult } from "@catodi/transcode";
import {
  FLOWS,
  fromChecks,
  fromSelftest,
  judge,
  judgeTour,
  loadExpected,
  merge,
  pageText,
  parseSelftest,
  plan,
  ROOT,
  type Row,
  type RowResult,
  selftestArgs,
  store,
  TOURS,
} from "./matrix.ts";

const expected = loadExpected();
const tmp = mkdtempSync(join(tmpdir(), "catodi-matrix-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const ids = GOLDEN.map((g) => g.id);

test("expected.yaml: every row of architecture §16 and Music, each with its runner; only the main runner is registered", () => {
  expect(Object.keys(expected)).toEqual([
    "install",
    "server",
    "cpu",
    "vaapi",
    "qsv",
    "nvenc",
    "videotoolbox",
    "c1-hello",
    "web",
    "android-phone",
    "android-tv",
    "ios",
    "tvos",
    "webos",
    "tizen",
    "music-boot",
    "music-scan",
    "music-stream",
  ]);
  const ready = Object.entries(expected).filter(([, r]) => r.waits.length === 0);
  expect(ready.map(([id]) => id)).toEqual(["install", "server", "cpu", "music-boot"]);
  for (const [id, row] of ready) expect(row.runner, id).toBe("main");
  // A row on an unregistered runner says so first; its own note follows.
  expect(expected.nvenc?.waits).toEqual([
    "runner gpu-nvenc: not registered; the RTX 4070 box is not reachable yet (D12)",
  ]);
  expect(expected.qsv?.waits).toHaveLength(2);
  expect(expected["music-scan"]?.waits).toEqual([expected["music-scan"]?.pending as string]);
  expect(Object.values(expected).flatMap((r) => (r.backend ? [r.backend] : []))).toEqual([
    "cpu",
    "vaapi",
    "qsv",
    "nvenc",
    "videotoolbox",
  ]);
});

test("expected results: client rows expect every client flow, checks rows expect every check to pass", () => {
  const flows = ["sign-in", "home", "direct-play", "transcode", "seek", "tracks", "resume", "report"];
  // ios and tvos check what their simulator tours cover (matrix.ts TOURS, tested below).
  for (const id of ["web", "android-phone", "android-tv", "webos", "tizen"])
    expect(expected[id]?.cases, id).toEqual(Object.fromEntries(flows.map((f) => [f, "pass"])));
  expect(Object.keys(expected["music-boot"]?.cases ?? {})).toEqual(["health", "version", "hello", "setup"]);
  // The server row's checks are test files: each one exists.
  for (const file of Object.keys(expected.server?.checks ?? {}))
    expect(Bun.file(join(ROOT, file)).size).toBeGreaterThan(0);
  // A row tools/matrix can run passes on its script's verdict when it has no checks.
  expect(expected.install?.cases).toBeUndefined();
});

test("loadExpected refuses an unknown runner, checks on a codec row, and a row without a flow or a pending note", () => {
  const load = (rows: string) => {
    const f = join(tmp, "x.yaml");
    writeFileSync(
      f,
      `runners:\n  main: { machine: m }\n  gpu: { machine: g, pending: not registered }\nrows:\n${rows}`,
    );
    return loadExpected(f);
  };
  expect(() => load("  cpu: { runner: nope, what: x, backend: cpu }\n")).toThrow(/runner nope/);
  expect(() => load("  cpu: { runner: main, what: x, backend: cpu, checks: { a: b } }\n")).toThrow(/golden\.ts/);
  expect(() => load("  web: { runner: main, what: x, checks: { a: b } }\n")).toThrow(/no flow for it/);
  const ok = load(
    "  web: { runner: gpu, what: x, checks: { a: b }, pending: no script }\n  install: { runner: main, what: x }\n",
  );
  expect(ok.web?.waits).toEqual(["runner gpu: not registered", "no script"]);
  expect(ok.install?.waits).toEqual([]);
});

test("the dry run lists every row with its runner, its expected results and what it waits for", () => {
  const lines = plan(expected);
  expect(lines).toHaveLength(Object.keys(expected).length);
  expect(lines[0]).toMatch(/^install +main +its script passes +ready$/);
  expect(lines.find((l) => l.startsWith("cpu "))).toMatch(/14 golden cases \(golden\.ts, cpu\) +ready$/);
  expect(lines.find((l) => l.startsWith("c1-hello "))).toMatch(/hello within 20 s +pending: runner device-lab: /);
  expect(lines.find((l) => l.startsWith("music-stream "))).toMatch(/main +4 checks +pending: playback \(W7\.2\)/);
  for (const [i, [, row]] of Object.entries(expected).entries())
    expect(lines[i]?.endsWith("ready")).toBe(row.waits.length === 0);
});

test("fromChecks: a checks row passes only when every check passed, and names the ones that did not", () => {
  const row = expected["music-boot"] as Row;
  const all = { health: true, version: true, hello: true, setup: true };
  const got = (over: Partial<typeof all> = {}, drop?: string) =>
    Object.fromEntries(
      Object.entries({ ...all, ...over })
        .filter(([id]) => id !== drop)
        .map(([id, ok]) => [id, { ok, seconds: 1, ...(!ok && { detail: "boom" }) }]),
    );
  expect(fromChecks(row, got())).toMatchObject({ status: "pass" });
  expect(fromChecks(row, got()).detail).toBeUndefined();
  const failed = fromChecks(row, got({ setup: false }));
  expect(failed.status).toBe("fail");
  expect(failed.detail).toBe("setup: failed (boom)");
  expect(failed.cases.setup).toEqual({ outcome: "fail", seconds: 1, detail: "boom" });
  const missing = fromChecks(row, got({}, "hello"));
  expect(missing).toMatchObject({ status: "fail", detail: "hello: not run" });
  // An extra, unexpected check fails too: the row's checks are the whole expectation.
  expect(fromChecks(row, { ...got(), extra: { ok: true, seconds: 0 } }).status).toBe("fail");
});

test("codec rows take every golden case's expected outcome from golden.ts, not from a copy", () => {
  for (const row of Object.values(expected)) {
    if (!row.backend) continue;
    const backend = row.backend;
    expect(row.cases).toEqual(Object.fromEntries(ids.map((id) => [id, EXPECTED[id][backend]])));
  }
  expect(expected.videotoolbox?.cases?.["encode-av1"]).toBe("unsupported");
  expect(expected.nvenc?.cases?.["dv-5"]).toBe("pass");
  // The Dolby Vision cases have no generated input: the YAML names a source for each.
  for (const g of GOLDEN) if (!g.input) expect(expected.cpu?.sources?.[g.id]).toBeTruthy();
  const bad = join(tmp, "bad.yaml");
  writeFileSync(
    bad,
    "runners: { main: { machine: m } }\nrows:\n  cpu: { runner: main, what: x, backend: cpu, cases: { h264-sdr: pass } }\n",
  );
  expect(() => loadExpected(bad)).toThrow(/golden\.ts/);
});

test("selftestArgs: every case, with the media path where a source is named and media is set", () => {
  const row = expected.cpu as Row;
  expect(selftestArgs(row)).toEqual(ids);
  const withMedia = selftestArgs(row, "/m");
  expect(withMedia).toHaveLength(ids.length);
  expect(withMedia.find((a) => a.startsWith("dv-5="))).toBe(`dv-5=/m/${expected.cpu?.sources?.["dv-5"]}`);
  expect(withMedia).toContain("h264-sdr");
});

test("CATODI_MATRIX_SOURCES: the runner's local file names win per case", () => {
  const local = join(tmp, "sources.yaml");
  writeFileSync(local, "dv-5: shows/A Show (2001)/A.Show.S01E01.DV.2160p.mkv\n");
  process.env.CATODI_MATRIX_SOURCES = local;
  try {
    const row = loadExpected().cpu as Row;
    expect(row.sources?.["dv-5"]).toBe("shows/A Show (2001)/A.Show.S01E01.DV.2160p.mkv");
    expect(row.sources?.["dv-8.1"]).toBe(expected.cpu?.sources?.["dv-8.1"] as string);
  } finally {
    delete process.env.CATODI_MATRIX_SOURCES;
  }
});

const selftest = (backend: SelftestResult["backend"], over: Partial<Record<string, string>> = {}): SelftestResult => ({
  backend,
  ffmpeg: "ffmpeg version n8.1.3",
  cases: ids.map((id) => ({
    id,
    outcome: (over[id] ?? EXPECTED[id][backend]) as SelftestResult["cases"][number]["outcome"],
    durationMs: 1500,
    ...(over[id] === "fail" && {
      code: "selftest.ssim",
      capture: { argv: [], exitCode: 0, signal: null, stderrTail: "x\nSSIM All:0.5", durationMs: 1 },
    }),
  })),
});

test("a codec row passes only when every case ends exactly as expected", () => {
  const row = expected.vaapi as Row;
  expect(fromSelftest(row, selftest("vaapi"))).toMatchObject({ status: "pass" });
  expect(fromSelftest(row, selftest("vaapi")).detail).toBeUndefined();
  expect(fromSelftest(row, selftest("vaapi")).cases?.hlg).toEqual({ outcome: "unsupported", seconds: 1.5 });
  // hlg is refused on purpose on VAAPI: passing it is as wrong as failing a case.
  const extra = fromSelftest(row, selftest("vaapi", { hlg: "pass" }));
  expect(extra.status).toBe("fail");
  expect(extra.detail).toContain("hlg: pass, expected unsupported");
  const failed = fromSelftest(row, selftest("vaapi", { "h264-sdr": "fail" }));
  expect(failed.detail).toContain("h264-sdr: fail, expected pass (selftest.ssim: SSIM All:0.5)");
  const skipped = fromSelftest(row, selftest("vaapi", { "dv-8.1": "skipped" }));
  expect(skipped.status).toBe("fail");
  expect(skipped.detail).toContain("CATODI_MATRIX_MEDIA");
  // A missing case fails too.
  const r = selftest("vaapi");
  expect(fromSelftest(row, { ...r, cases: r.cases.slice(1) }).status).toBe("fail");
  expect(judge(row, {})).toBe("fail");
});

test("a self-test from another backend than the row's fails the row (the probe chose differently)", () => {
  const row = expected.qsv as Row;
  const r = fromSelftest(row, { ...selftest("qsv"), backend: "vaapi" });
  expect(r.status).toBe("fail");
  expect(r.detail).toContain("the worker's probe chose vaapi, not qsv");
});

test("parseSelftest reads the last stdout line and rejects anything else", () => {
  const r = selftest("cpu");
  expect(parseSelftest(`noise\n${JSON.stringify(r)}\n`).cases).toHaveLength(ids.length);
  expect(() => parseSelftest("")).toThrow();
  expect(() => parseSelftest('{"backend":"gpu"}')).toThrow();
});

test("the report keeps only this commit's rows, marks the others pending, and is green only when all passed", () => {
  const now = new Date("2026-11-24T00:00:00Z");
  const pass = (id: string, sha = "abc"): RowResult => ({
    id,
    sha,
    runner: "main",
    status: "pass",
    startedAt: now.toISOString(),
    seconds: 1,
  });
  const rowIds = Object.keys(expected);
  const some = merge(expected, [pass("install"), pass("cpu", "old")], "abc", now);
  expect(some.green).toBe(false);
  expect(some.rows.map((r): string => r.status)).toEqual(["pass", ...rowIds.slice(1).map(() => "pending")]);
  expect(some.rows[3]?.detail).toBe("runner gpu-intel: not registered (D12)");
  expect(some.rows.find((r) => r.id === "qsv")?.detail).toBe(expected.qsv?.waits.join("; ") as string);
  expect(
    merge(
      expected,
      rowIds.map((id) => pass(id)),
      "abc",
      now,
    ).green,
  ).toBe(true);
  expect(
    merge(expected, [...rowIds.map((id) => pass(id)).slice(1), { ...pass("install"), status: "fail" }], "abc", now)
      .green,
  ).toBe(false);
});

test("pageText reads the page's text over the DevTools protocol", async () => {
  const server = Bun.serve({
    port: 0,
    fetch(req, srv) {
      const url = new URL(req.url);
      if (url.pathname === "/json/list") {
        return Response.json([{ type: "page", webSocketDebuggerUrl: `ws://127.0.0.1:${srv.port}/devtools/page/1` }]);
      }
      return srv.upgrade(req) ? undefined : new Response("no", { status: 400 });
    },
    websocket: {
      message(ws, msg) {
        const m = JSON.parse(String(msg));
        ws.send(JSON.stringify({ method: "Runtime.consoleAPICalled" }));
        ws.send(
          JSON.stringify({ id: m.id, result: { result: { type: "string", value: "Catodi\nConnected to Home" } } }),
        );
      },
    },
  });
  try {
    expect(await pageText(`http://127.0.0.1:${server.port}`)).toBe("Catodi\nConnected to Home");
  } finally {
    server.stop(true);
  }
});

test("the store replaces a row's file per commit and answers undefined for a missing one", async () => {
  const files = new Map<string, string>();
  const calls: string[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const path = new URL(req.url).pathname;
      calls.push(`${req.method} ${path} ${req.headers.get("authorization")}`);
      if (req.method === "PUT") {
        if (files.has(path)) return new Response("exists", { status: 409 });
        files.set(path, await req.text());
        return new Response(null, { status: 201 });
      }
      if (!files.has(path)) return new Response("not found", { status: 404 });
      if (req.method === "DELETE") return files.delete(path) ? new Response(null, { status: 204 }) : new Response();
      return new Response(files.get(path));
    },
  });
  try {
    const s = store({ user: "ci", token: "t" }, `http://127.0.0.1:${server.port}/pkg`);
    await s.put("abc", "row-cpu.json", "one");
    await s.put("abc", "row-cpu.json", "two");
    expect(await s.get("abc", "row-cpu.json")).toBe("two");
    expect(await s.get("abc", "row-nvenc.json")).toBeUndefined();
    expect(calls[0]).toBe(`DELETE /pkg/abc/row-cpu.json Basic ${btoa("ci:t")}`);
  } finally {
    server.stop(true);
  }
});

test.skip("release.yml: manual only, a job per row tools/matrix can run, on its runner, and nothing aimed at the live stack", () => {
  const text = readFileSync(join(ROOT, ".gitea/workflows/release.yml"), "utf8");
  const wf = Bun.YAML.parse(text) as {
    on: { workflow_dispatch: { inputs: { rows: { default: string } } } };
    jobs: Record<string, { "runs-on": string; "timeout-minutes": number; needs?: string[] }>;
  };
  expect(Object.keys(wf.on)).toEqual(["workflow_dispatch"]);
  // The build jobs (the APKs) make artifacts for the rows and are no row themselves.
  const builds = ["apks"];
  const jobs = Object.keys(wf.jobs).filter((j) => j !== "report" && !builds.includes(j));
  // Every row with a flow (codec rows share the self-test) has its job; a row still waiting on its own flow has none,
  // nor has a mac-host row (no runner on the Mac's host by design: an agent runs them, tools/ios-tour).
  const runnable = Object.entries(expected)
    .filter(([id, r]) => !r.pending && r.runner !== "mac-host" && (r.backend || FLOWS.includes(id)))
    .map(([id]) => id);
  expect(jobs).toEqual(runnable);
  for (const id of jobs) {
    expect(expected[id]?.runner).toBe(wf.jobs[id]?.["runs-on"] as string);
    expect(text).toContain(`bun tools/matrix run ${id} `);
  }
  expect(wf.jobs.report?.needs).toEqual(jobs);
  // By default the rows whose runner is registered run: the others would wait for a runner forever.
  const ready = Object.entries(expected).filter(([, r]) => r.waits.length === 0);
  expect(wf.on.workflow_dispatch.inputs.rows.default.split(" ")).toEqual(ready.map(([id]) => id));
  for (const job of Object.values(wf.jobs)) expect(job["timeout-minutes"]).toBeLessThanOrEqual(30);
  const labels = new Set(Object.values(wf.jobs).map((j) => j["runs-on"]));
  expect([...labels].sort()).toEqual(["device-lab", "gpu-intel", "gpu-nvenc", "gpu-vt", "main"]);
  // Only the registry and the repository on the Gitea host; no media server, no arrs, no family hostnames.
  const hosts = new Set([...text.matchAll(/\b([a-z0-9-]+\.)+(top|tv|com|net|lan)\b/g)].map((m) => m[0]));
  expect([...hosts]).toEqual(["gitea.example.com"]);
  expect(text).not.toMatch(/radarr|sonarr|7787|\/media|\/data\/nas/i);
});

test("the matrix tool starts only throwaway stacks, from the household compose file", () => {
  const src = readFileSync(join(import.meta.dir, "index.ts"), "utf8");
  expect(src).not.toMatch(/radarr|sonarr|\/media|\/data\/nas/i);
  for (const m of src.matchAll(/(compose|musicStack)\((\w+)/g)) expect(m[2]).toBe("project");
  expect(src).toMatch(/const project = `\$\{prefix\}-c1`/);
  expect(src).toMatch(/const project = `\$\{prefix\}-music`/);
  // Catodi Music's household file, unchanged but for the image and no published port.
  expect(src).toContain('join(ROOT, "deploy/compose.music.yaml")');
  expect(src).toContain("ports: !reset []");
});

test("the ios and tvos rows: each YAML check has its tour steps, and a check needs them ok in every run", () => {
  const expected = loadExpected();
  for (const id of ["ios", "tvos"])
    expect(Object.keys(TOURS[id]?.checks ?? {}).sort()).toEqual(Object.keys(expected[id]?.checks ?? {}).sort());
  const ok = (name: string, note = "") => ({ name, status: "ok" as const, note });
  const runs = {
    a: { error: "", steps: [ok("code"), ok("play", "plays")] },
    b: { error: "", steps: [ok("code"), { name: "play", status: "fail" as const, note: "did not advance" }] },
    c: {
      error: "",
      steps: [ok("code"), ok("play"), { name: "crash-reports", status: "fail" as const, note: "x.ips" }],
    },
    d: { error: "boot failed", steps: [] },
  };
  expect(judgeTour(runs, { runs: ["a"], steps: ["code", "play"] })).toBe("a play: plays");
  expect(() => judgeTour(runs, { runs: ["a", "b"], steps: ["play"] })).toThrow("b play: fail: did not advance");
  expect(() => judgeTour(runs, { runs: ["a"], steps: ["seek"] })).toThrow("a seek: not run");
  expect(() => judgeTour(runs, { runs: ["c"], steps: ["code"] })).toThrow("c: crashed: x.ips");
  expect(() => judgeTour(runs, { runs: ["d"], steps: ["code"] })).toThrow("d: broke off: boot failed");
  expect(() => judgeTour(runs, { runs: ["e"], steps: ["code"] })).toThrow("e: no result");
});
