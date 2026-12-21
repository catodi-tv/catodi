// `bun tools/matrix run <row> [--image <worker image>] [--tag <image tag>] [--upload]`
//    Runs one row of matrix/expected.yaml on this machine and writes .matrix/row-<row>.json (exit 1 unless it passed).
//    Codec rows run `catodi-worker selftest` in --image (the catodi-worker image), or else the worker from source with
//    CATODI_FFMPEG / PATH (the Mac mini). CATODI_MATRIX_MEDIA: the Dolby Vision sources' folder;
//    CATODI_MATRIX_SOURCES: a local YAML naming the runner's own files (spec.md "Sample files").
//    install and c1-hello start the throwaway stack from deploy/compose.yaml with the images tagged --tag; music-boot
//    starts deploy/compose.music.yaml with the local image catodi-music:<--tag> (not pushed before wave 8).
//    server runs each of its checks' test files with `bun test` (TEST_DATABASE_URL: a throwaway Postgres).
//    ios and tvos run the simulator tour on the Mac mini (tools/ios-tour/tour.ts --flows, matrix.ts TOURS) and judge
//    each check from the runs' steps.json.
// `bun tools/matrix list`
//    The dry run: every row, its runner, its expected results and what it waits for. Runs nothing.
// `bun tools/matrix report [--download] [--upload] [--out matrix-report.json]`
//    Merges the row results of this commit (local, plus the store with --download) into the report; exit 1 unless green.
// --upload / --download use the store (matrix.ts STORE) with REGISTRY_USER and REGISTRY_TOKEN.
// The commit is GITHUB_SHA or HEAD. CATODI_MATRIX_PREFIX names containers and compose projects (default catodi-matrix).
// Nothing here talks to the live server, the real arrs or the old media server: only throwaway stacks and the TV.
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  execInImage,
  execLocal,
  fromChecks,
  fromSelftest,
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
  type TourRun,
} from "./matrix.ts";

const { values, positionals } = parseArgs({
  args: Bun.argv.slice(2),
  allowPositionals: true,
  options: {
    image: { type: "string" },
    tag: { type: "string", default: "latest" },
    out: { type: "string", default: "matrix-report.json" },
    upload: { type: "boolean", default: false },
    download: { type: "boolean", default: false },
  },
});
const [cmd, id] = positionals;
const sha =
  process.env.GITHUB_SHA || Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: ROOT }).stdout.toString().trim();
const prefix = process.env.CATODI_MATRIX_PREFIX ?? "catodi-matrix";
// Under the repo, not /tmp: with the host's Docker, bind mounts name host paths and the repo is mounted as itself.
const dir = join(ROOT, ".matrix");
const expected = loadExpected();
const remote = () =>
  store(
    { user: process.env.REGISTRY_USER ?? "", token: process.env.REGISTRY_TOKEN ?? "" },
    process.env.CATODI_MATRIX_STORE,
  );

/** docker compose on the household file, unchanged but for the image tag (and no published port unless asked). */
async function compose(project: string, tag: string, publish: boolean, ...args: string[]) {
  const override = `services:
  catodi:
    image: ghcr.io/catodi-tv/catodi:${tag}${publish ? "" : "\n    ports: !reset []"}
  catodi-worker:
    image: ghcr.io/catodi-tv/catodi-worker:${tag}
`;
  const p = Bun.spawn(
    ["docker", "compose", "-p", project, "-f", join(ROOT, "deploy/compose.yaml"), "-f", "-", ...args],
    {
      stdin: new Blob([override]),
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { code, out: (out + err).slice(-2048) };
}

/** Catodi Music's household file, unchanged but for the local image and no published port. */
async function musicStack(project: string, tag: string, ...args: string[]) {
  const override = `services:
  catodi-music:
    image: catodi-music:${tag}
    ports: !reset []
`;
  const p = Bun.spawn(
    ["docker", "compose", "-p", project, "-f", join(ROOT, "deploy/compose.music.yaml"), "-f", "-", ...args],
    { stdin: new Blob([override]), stdout: "pipe", stderr: "pipe" },
  );
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { code, out, tail: (out + err).slice(-2048) };
}

/** Each check timed; a throw fails that check with its message. */
async function checks(row: Row, run: Record<string, () => Promise<string | undefined>>) {
  const got: Record<string, { ok: boolean; seconds: number; detail?: string }> = {};
  for (const id of Object.keys(row.checks ?? {})) {
    const t0 = performance.now();
    const step = run[id];
    try {
      if (!step) throw new Error("no step for this check in tools/matrix");
      const detail = await step();
      got[id] = { ok: true, seconds: Math.round(performance.now() - t0) / 1000, ...(detail && { detail }) };
    } catch (e) {
      got[id] = { ok: false, seconds: Math.round(performance.now() - t0) / 1000, detail: (e as Error).message };
    }
  }
  return fromChecks(row, got);
}

/** The API end to end: each check is a test file of the real composition with fakes, run on its own. */
const server = (row: Row) =>
  checks(
    row,
    Object.fromEntries(
      Object.keys(row.checks ?? {}).map((file) => [
        file,
        async () => {
          const r = await execLocal(["bun", "test", "--cwd", ROOT, join(ROOT, file)]);
          if (r.code !== 0) throw new Error(r.out.trim().split("\n").slice(-5).join("\n"));
          return undefined;
        },
      ]),
    ),
  );

/** Catodi Music's own stack from scratch: discovery routes answer and a fresh install prints its setup link. */
async function musicBoot(row: Row) {
  const project = `${prefix}-music`;
  try {
    const up = await musicStack(project, values.tag, "up", "-d", "--wait", "--wait-timeout", "120");
    if (up.code !== 0) {
      const logs = await musicStack(project, values.tag, "logs", "--no-log-prefix", "--tail", "20", "catodi-music");
      return { status: "fail" as const, detail: `stack: ${up.tail.trim().split("\n").at(-1)}\n${logs.tail}` };
    }
    const get = async (path: string, want: RegExp) => {
      const r = await musicStack(
        project,
        values.tag,
        "exec",
        "-T",
        "catodi-music",
        "wget",
        "-qO-",
        `http://127.0.0.1:7787${path}`,
      );
      if (r.code !== 0 || !want.test(r.out)) throw new Error(`${path}: ${r.tail.trim().slice(0, 300)}`);
      return r.out;
    };
    return await checks(row, {
      health: async () => void (await get("/api/v1/health", /"status":"ok"/)),
      version: async () => (await get("/api/v1/version", /"version":"/)).trim(),
      hello: async () => void (await get("/api/v1/hello", /"id":"/)),
      setup: async () => {
        // Asked first: the first local request completes the link with its host (core/identity setup).
        await get("/api/v1/auth/methods", /"setupNeeded":true/);
        const log = (await musicStack(project, values.tag, "logs", "--no-log-prefix", "catodi-music")).out;
        const link = log.match(/Set up Catodi: (http:\/\/[^/"\s]+:7787\/setup)#code=[0-9a-z]{8}/)?.[1];
        if (!link) throw new Error("no setup link with a one-time code in the log");
        return link;
      },
    });
  } finally {
    await musicStack(project, values.tag, "down", "-v", "--remove-orphans");
  }
}

/** iOS / tvOS: the tours on the Mac mini's simulators (they build what changed), then each check from their steps. */
async function iosTour(row: Row, rowId: string) {
  const plan = TOURS[rowId];
  if (!plan) throw new Error(`row ${rowId}: no tour in matrix.ts TOURS`);
  const ids = [...new Set(Object.values(plan.checks).flatMap((c) => c.runs))];
  // An earlier run's steps must not count: a tour that breaks off before its devices (a failed build) leaves none,
  // and its checks fail with "no result".
  for (const id of ids) rmSync(join(ROOT, ".artifacts/ios-tour", id), { recursive: true, force: true });
  // A failing tour still wrote its steps: the checks say what failed.
  for (const args of plan.tours) await execLocal(["bun", join(ROOT, "tools/ios-tour/tour.ts"), ...args, "--flows"]);
  const runs = Object.fromEntries(
    ids.map((id) => {
      try {
        return [id, JSON.parse(readFileSync(join(ROOT, ".artifacts/ios-tour", id, "steps.json"), "utf8")) as TourRun];
      } catch {
        return [id, undefined];
      }
    }),
  );
  return checks(
    row,
    Object.fromEntries(Object.entries(plan.checks).map(([id, need]) => [id, async () => judgeTour(runs, need)])),
  );
}

async function install(): Promise<Pick<RowResult, "status" | "detail">> {
  const p = Bun.spawn(["bash", join(ROOT, "tools/smoke.sh"), "--compose"], {
    env: { ...process.env, CATODI_SMOKE_TAG: values.tag, CATODI_SMOKE_PROJECT: `${prefix}-install` },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  // Compose progress goes to stderr: kept only when the smoke failed.
  const log = code === 0 ? out : `${err}\n${out}`;
  return { status: code === 0 ? "pass" : "fail", detail: log.trim().split("\n").slice(-15).join("\n") };
}

/** The real C1: the matrix stack listens on 7787 on the LAN, tv-web finds it and must say hello in time. */
async function c1Hello(row: Row): Promise<Pick<RowResult, "status" | "detail">> {
  const device = process.env.CATODI_C1_DEVICE ?? "tv";
  const app = "tv.catodi.app";
  const ipk = readdirSync(join(ROOT, "apps/tv-web/dist")).find((f) => f.endsWith(".ipk"));
  if (!ipk) return { status: "fail", detail: "no .ipk: run bun run --cwd apps/tv-web package:webos first" };
  const project = `${prefix}-c1`;
  const port = "9333";
  let inspector: ReturnType<typeof Bun.spawn> | undefined;
  try {
    const up = await compose(project, values.tag, true, "up", "-d", "--wait", "--wait-timeout", "120");
    if (up.code !== 0) return { status: "fail", detail: `stack: ${up.out}` };
    for (const argv of [
      ["ares-install", "-d", device, join(ROOT, "apps/tv-web/dist", ipk)],
      ["ares-launch", "-d", device, app],
    ]) {
      const r = await execLocal(argv);
      if (r.code !== 0) return { status: "fail", detail: `${argv[0]}: ${r.out.trim()}` };
    }
    const t0 = performance.now();
    inspector = Bun.spawn(["ares-inspect", "-d", device, app, "-P", port], { stdout: "ignore", stderr: "ignore" });
    const within = row.helloWithinS ?? 20;
    let text: string | undefined;
    while (performance.now() - t0 < within * 1000) {
      text = await pageText(`http://127.0.0.1:${port}`).catch(() => undefined);
      if (text?.includes("Connected to")) {
        return { status: "pass", detail: `hello after ${Math.round(performance.now() - t0) / 1000} s` };
      }
      await Bun.sleep(500);
    }
    return { status: "fail", detail: `no hello within ${within} s; the TV showed: ${text ?? "nothing readable"}` };
  } finally {
    inspector?.kill();
    await execLocal(["ares-launch", "-d", device, "--close", app]);
    await compose(project, values.tag, true, "down", "-v", "--remove-orphans");
  }
}

async function run(rowId: string) {
  const row = expected[rowId];
  if (!row) throw new Error(`no row ${rowId} in matrix/expected.yaml (${Object.keys(expected).join(", ")})`);
  // A pending row is run only when asked to (trying a new runner); a row without a flow cannot run at all.
  if (row.pending) throw new Error(`row ${rowId} is pending: ${row.pending}`);
  const startedAt = new Date().toISOString();
  const t0 = performance.now();
  let part: Pick<RowResult, "status" | "detail" | "cases">;
  if (row.backend) {
    const media = process.env.CATODI_MATRIX_MEDIA;
    const args = ["selftest", ...selftestArgs(row, media)];
    const r = values.image
      ? await execInImage(values.image, row.backend, `${prefix}-${rowId}`, media)(["catodi-worker", ...args])
      : await execLocal(["bun", join(ROOT, "workers/transcode/main.ts"), ...args]);
    let parsed: ReturnType<typeof parseSelftest> | undefined;
    try {
      parsed = parseSelftest(r.stdout);
    } catch {}
    part = parsed
      ? fromSelftest(row, parsed)
      : { status: "fail", detail: `selftest (exit ${r.code}): ${r.out.trim()}` };
  } else if (rowId === "install") part = await install();
  else if (rowId === "c1-hello") part = await c1Hello(row);
  else if (rowId === "server") part = await server(row);
  else if (rowId === "music-boot") part = await musicBoot(row);
  else if (rowId in TOURS) part = await iosTour(row, rowId);
  else throw new Error(`row ${rowId}: no runner for it in tools/matrix`);
  const result: RowResult = {
    id: rowId,
    sha,
    runner: row.runner,
    startedAt,
    seconds: Math.round(performance.now() - t0) / 1000,
    ...part,
  };
  const body = `${JSON.stringify(result, null, 2)}\n`;
  writeFileSync(join(dir, `row-${rowId}.json`), body);
  if (values.upload) await remote().put(sha, `row-${rowId}.json`, body);
  console.log(body);
  return result.status === "pass";
}

async function report() {
  const results: RowResult[] = readdirSync(dir)
    .filter((f) => /^row-.+\.json$/.test(f))
    .map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")));
  if (values.download) {
    for (const rowId of Object.keys(expected)) {
      if (results.some((r) => r.id === rowId && r.sha === sha)) continue;
      const body = await remote().get(sha, `row-${rowId}.json`);
      if (body) results.push(JSON.parse(body));
    }
  }
  const rep = merge(expected, results, sha, new Date());
  const body = `${JSON.stringify(rep, null, 2)}\n`;
  writeFileSync(values.out, body);
  if (values.upload) await remote().put(sha, "matrix-report.json", body);
  for (const r of rep.rows)
    console.log(`${r.status.padEnd(8)}${r.id.padEnd(14)}${r.runner.padEnd(12)}${r.detail?.split("\n")[0] ?? ""}`);
  console.log(rep.green ? `green for ${sha}` : `not green for ${sha}`);
  return rep.green;
}

mkdirSync(dir, { recursive: true });
if (cmd === "list") for (const line of plan(expected)) console.log(line);
else if (cmd === "run" && id) process.exit((await run(id)) ? 0 : 1);
else if (cmd === "report") process.exit((await report()) ? 0 : 1);
else {
  console.error(
    "usage: bun tools/matrix list | run <row> [--image <img>] [--tag <tag>] [--upload] | report [--download] [--upload]",
  );
  process.exit(2);
}
