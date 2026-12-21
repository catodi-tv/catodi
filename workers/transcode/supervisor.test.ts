import { afterAll, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Capabilities, type JobKind, outputDir, PROTOCOL } from "@catodi/transcode";
import {
  claimable,
  createSupervisor,
  JOIN_TOKEN_FILE,
  mainThreadCpuMs,
  OWN_TOKEN_FILE,
  pauseReason,
  toPreempt,
  watchLoop,
} from "./supervisor.ts";
import { startTool } from "./tool.ts";

const dir = mkdtempSync(join(tmpdir(), "catodi-supervisor-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A fake ffprobe: prints `json` (exit 0), or `fail` text on stderr (exit 1), or hangs. */
function fakeProbe(name: string, body: string) {
  const path = join(dir, name);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}
const okProbe = fakeProbe("ok", `echo '{"format":{"format_name":"matroska,webm","duration":"2.0"},"streams":[]}'`);

type Seen = { method: string; path: string; auth: string | null; body: unknown };

/** A scripted server: `answer` picks the response for each call; every call is recorded. */
function fakeServer(answer: (s: Seen, n: number) => Response | undefined) {
  const seen: Seen[] = [];
  const fake = (async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    const raw = init.body;
    const body = typeof raw === "string" ? JSON.parse(raw) : raw;
    const s = { method: init.method ?? "GET", path, auth: new Headers(init.headers).get("authorization"), body };
    seen.push(s);
    const r = answer(s, seen.filter((x) => x.path === path).length);
    if (r) return r;
    // Nothing more to do: hold the long poll until the test stops the loop.
    return new Promise<Response>((resolve) =>
      init.signal?.addEventListener("abort", () => resolve(new Response(null, { status: 204 }))),
    );
  }) as unknown as typeof globalThis.fetch;
  return { seen, fetch: fake };
}

const json = (body: unknown, status = 200) => Response.json(body, { status });
const caps = { backend: "cpu" as const, host: "box", ffmpeg: "ffmpeg version 7", kinds: ["probe" as const], units: 1 };
const probeJob = (leaseMs = 60_000) => ({
  jobId: "jb_1",
  attempt: 1,
  kind: "probe",
  spec: { kind: "probe", source: { path: "/media/a.mkv" } },
  leaseMs,
});

function supervisor(data: string, ffprobe: string, fetch: typeof globalThis.fetch, ctrl = new AbortController()) {
  const opts = {
    server: "http://catodi:7787",
    data,
    cache: join(data, "cache"),
    env: { backend: "cpu", ffmpeg: "ffmpeg", ffprobe, scratch: data, graceMs: 50 },
    name: "box",
    version: "0.1.0",
    capabilities: caps,
    log: () => {},
    signal: ctrl.signal,
    fetch,
    retryMs: 10,
    // Never the host's cgroup: under a memory limit (CI) the real reading adds memoryPct to change lines and
    // holds claims back (tune.ts `room`).
    memory: () => undefined,
  } satisfies Parameters<typeof createSupervisor>[0];
  return { ctrl, opts, sup: createSupervisor(opts) };
}

const until = async (cond: () => boolean) => {
  for (let i = 0; i < 200 && !cond(); i++) await Bun.sleep(10);
  expect(cond()).toBe(true);
};

test("with no token it enrols by device code, keeps the token, registers and completes a probe", async () => {
  const data = mkdtempSync(join(dir, "enrol-"));
  const { seen, fetch } = fakeServer((s, n) => {
    if (s.path.endsWith("/enrolments"))
      return json({ deviceCode: "dev", userCode: "1234 5678", expiresInS: 600, intervalS: 0 }, 201);
    if (s.path.endsWith("/enrolments/token"))
      return n < 2 ? json({ pending: true }, 202) : json({ token: `ctk_w_${"t".repeat(43)}` });
    if (s.path === "/api/v1/workers") return json({ workerId: "wk_1", protocol: 1 }, 201);
    if (s.path.endsWith("/claims") && n === 1) return json(probeJob());
    if (s.path.endsWith("/complete")) return new Response(null, { status: 204 });
  });
  const { ctrl, sup } = supervisor(data, okProbe, fetch);
  const loop = sup.loop();
  await until(() => seen.some((s) => s.path.endsWith("/complete")));
  ctrl.abort();
  await loop;
  expect(readFileSync(join(data, OWN_TOKEN_FILE), "utf8").trim()).toBe(`ctk_w_${"t".repeat(43)}`);
  const reg = seen.find((s) => s.path === "/api/v1/workers");
  expect(reg?.body).toMatchObject({ protocol: PROTOCOL, name: "box", sameHost: false, capabilities: caps });
  expect(reg?.auth).toBe(`Bearer ctk_w_${"t".repeat(43)}`);
  const done = seen.find((s) => s.path.endsWith("/complete"));
  expect(done?.path).toBe("/api/v1/workers/wk_1/jobs/jb_1/attempts/1/complete");
  expect(done?.body).toEqual({
    result: { container: "matroska,webm", durationMs: 2000, sizeBytes: null, bitrate: null, streams: [], chapters: [] },
  });
});

test("a remote worker clears the work folders a crash left before it claims", async () => {
  const data = mkdtempSync(join(dir, "stale-"));
  writeFileSync(join(data, OWN_TOKEN_FILE), `ctk_w_${"o".repeat(43)}\n`);
  mkdirSync(join(data, "work", "jb_old", "a1"), { recursive: true });
  writeFileSync(join(data, "work", "jb_old", "a1", "seg_00000.m4s"), "x");
  let stale: boolean | undefined;
  const { fetch } = fakeServer((s) => {
    if (s.path === "/api/v1/workers") {
      stale = existsSync(join(data, "work", "jb_old"));
      return json({ workerId: "wk_1", protocol: 1 }, 201);
    }
  });
  const { ctrl, sup } = supervisor(data, okProbe, fetch);
  const loop = sup.loop();
  await until(() => stale !== undefined);
  ctrl.abort();
  await loop;
  expect(stale).toBe(false);
});

test("after a failed call it registers again at once and says once that it is back", async () => {
  const data = mkdtempSync(join(dir, "back-"));
  writeFileSync(join(data, OWN_TOKEN_FILE), `ctk_w_${"b".repeat(43)}\n`);
  const { seen, fetch } = fakeServer((s, n) => {
    if (s.path === "/api/v1/workers") return n === 2 ? json({}, 503) : json({ workerId: "wk_1", protocol: 1 }, 201);
    if (s.path.endsWith("/claims") && n === 1) return json({}, 503); // the server stops under the long poll
  });
  const lines: string[] = [];
  const base = supervisor(data, okProbe, fetch);
  const loop = createSupervisor({ ...base.opts, log: (_l, msg) => lines.push(msg) }).loop();
  await until(() => seen.filter((s) => s.path.endsWith("/claims")).length === 2);
  base.ctrl.abort();
  await loop;
  expect(lines).toEqual([
    "registered",
    "server call failed; retrying",
    "server call failed; retrying",
    "registered",
    "reconnected to the server",
  ]);
});

test("a failing probe sends fail with the argv and stderr tail", async () => {
  const data = mkdtempSync(join(dir, "fail-"));
  writeFileSync(join(data, OWN_TOKEN_FILE), `ctk_w_${"o".repeat(43)}\n`);
  const bad = fakeProbe("bad", "echo '/media/a.mkv: Invalid data found when processing input' >&2; exit 1");
  const { seen, fetch } = fakeServer((s, n) => {
    if (s.path === "/api/v1/workers") return json({ workerId: "wk_1", protocol: 1 }, 201);
    if (s.path.endsWith("/claims") && n === 1) return json(probeJob());
    if (s.path.endsWith("/fail")) return new Response(null, { status: 204 });
  });
  const { ctrl, sup } = supervisor(data, bad, fetch);
  const loop = sup.loop();
  await until(() => seen.some((s) => s.path.endsWith("/fail")));
  ctrl.abort();
  await loop;
  expect(seen.find((s) => s.path.endsWith("/fail"))?.body).toMatchObject({
    code: "probe.unreadable",
    message: "/media/a.mkv: Invalid data found when processing input",
    retryable: false,
    capture: {
      argv: [
        bad,
        "-hide_banner",
        "-v",
        "error",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
        "-show_chapters",
        "-i",
        "/media/a.mkv",
      ],
      exitCode: 1,
      signal: null,
    },
  });
});

test("a heartbeat answered 409 stops the attempt and sends nothing more", async () => {
  const data = mkdtempSync(join(dir, "lost-"));
  writeFileSync(join(data, OWN_TOKEN_FILE), `ctk_w_${"o".repeat(43)}\n`);
  const hang = fakeProbe("hang", "exec sleep 30");
  const { seen, fetch } = fakeServer((s, n) => {
    if (s.path === "/api/v1/workers") return json({ workerId: "wk_1", protocol: 1 }, 201);
    if (s.path.endsWith("/claims") && n === 1) return json(probeJob(90));
    if (s.path.endsWith("/heartbeat")) return json({ code: "job.attempt-stale" }, 409);
  });
  const { ctrl, sup } = supervisor(data, hang, fetch);
  const loop = sup.loop();
  // After the attempt is given up, the loop goes back to claiming.
  await until(() => seen.filter((s) => s.path.endsWith("/claims")).length >= 2);
  ctrl.abort();
  await loop;
  expect(seen.some((s) => /complete|fail/.test(s.path))).toBe(false);
});

test("stopping the worker mid-attempt hands the job back as retryable", async () => {
  const data = mkdtempSync(join(dir, "stop-"));
  writeFileSync(join(data, OWN_TOKEN_FILE), `ctk_w_${"o".repeat(43)}\n`);
  const { seen, fetch } = fakeServer((s, n) => {
    if (s.path === "/api/v1/workers") return json({ workerId: "wk_1", protocol: 1 }, 201);
    if (s.path.endsWith("/claims") && n === 1) return json(probeJob());
    if (s.path.endsWith("/fail")) return new Response(null, { status: 204 });
  });
  const { ctrl, sup } = supervisor(data, fakeProbe("slow", "exec sleep 30"), fetch);
  const loop = sup.loop();
  await until(() => seen.some((s) => s.path.endsWith("/claims")));
  await Bun.sleep(50);
  ctrl.abort();
  await loop;
  expect(seen.find((s) => s.path.endsWith("/fail"))?.body).toMatchObject({ code: "worker.stopping", retryable: true });
});

test("same host: the join token registers as same host and outputs go straight into the cache", async () => {
  const data = mkdtempSync(join(dir, "same-"));
  writeFileSync(join(data, JOIN_TOKEN_FILE), `ctk_w_${"j".repeat(43)}\n`);
  const { seen, fetch } = fakeServer((s) =>
    s.path === "/api/v1/workers" ? json({ workerId: "wk_s", protocol: 1 }, 201) : undefined,
  );
  const { ctrl, sup } = supervisor(data, okProbe, fetch);
  const loop = sup.loop();
  await until(() => sup.state.workerId === "wk_s");
  expect(seen[0]?.body).toMatchObject({ sameHost: true });
  await sup.output({ jobId: "jb_9", attempt: 2 }, "seg_00000.m4s", new TextEncoder().encode("x"));
  expect(readFileSync(join(outputDir(join(data, "cache"), "jb_9", 2), "seg_00000.m4s"), "utf8")).toBe("x");
  expect(seen.some((s) => s.method === "PUT")).toBe(false);
  ctrl.abort();
  await loop;
});

test("same host: the cache folder's join token comes before the one 1.0.0 left in the data folder; a refused one is read again", async () => {
  const data = mkdtempSync(join(dir, "same-cache-"));
  const [stale, made] = [`ctk_w_${"s".repeat(43)}`, `ctk_w_${"m".repeat(43)}`];
  mkdirSync(join(data, "cache"));
  writeFileSync(join(data, "cache", JOIN_TOKEN_FILE), `${stale}\n`);
  writeFileSync(join(data, JOIN_TOKEN_FILE), `ctk_w_${"d".repeat(43)}\n`);
  const used: (string | null)[] = [];
  const { fetch: fake } = fakeServer((s) =>
    s.path === "/api/v1/workers" ? json({ workerId: "wk_s", protocol: 1 }, 201) : undefined,
  );
  const fetch = (async (url: string, init: RequestInit) => {
    const auth = new Headers(init.headers).get("authorization");
    if (url.endsWith("/api/v1/workers")) used.push(auth);
    if (auth !== `Bearer ${stale}`) return fake(url, init);
    // The server was reset meanwhile and wrote its new token.
    writeFileSync(join(data, "cache", JOIN_TOKEN_FILE), `${made}\n`);
    return json({}, 401);
  }) as unknown as typeof globalThis.fetch;
  const { ctrl, sup } = supervisor(data, okProbe, fetch);
  const loop = sup.loop();
  await until(() => sup.state.workerId === "wk_s");
  expect(used).toEqual([`Bearer ${stale}`, `Bearer ${made}`]);
  expect(sup.state.sameHost).toBe(true);
  ctrl.abort();
  await loop;
});

test("same host: a worker updated before its server stops waiting for approval once the join token appears", async () => {
  const data = mkdtempSync(join(dir, "same-late-"));
  const { seen, fetch } = fakeServer((s) => {
    if (s.path.endsWith("/enrolments"))
      return json({ deviceCode: "dev", userCode: "1234 5678", expiresInS: 600, intervalS: 0 }, 201);
    if (s.path.endsWith("/enrolments/token")) {
      mkdirSync(join(data, "cache"), { recursive: true });
      writeFileSync(join(data, "cache", JOIN_TOKEN_FILE), `ctk_w_${"j".repeat(43)}\n`);
      return json({ pending: true }, 202);
    }
    if (s.path === "/api/v1/workers") return json({ workerId: "wk_s", protocol: 1 }, 201);
  });
  const { ctrl, sup } = supervisor(data, okProbe, fetch);
  const loop = sup.loop();
  await until(() => sup.state.workerId === "wk_s");
  expect(seen.find((s) => s.path === "/api/v1/workers")?.body).toMatchObject({ sameHost: true });
  expect(existsSync(join(data, OWN_TOKEN_FILE))).toBe(false);
  ctrl.abort();
  await loop;
});

test("remote: outputs are uploaded, and a 409 upload throws so the attempt stops", async () => {
  const data = mkdtempSync(join(dir, "remote-"));
  writeFileSync(join(data, OWN_TOKEN_FILE), `ctk_w_${"o".repeat(43)}\n`);
  const { seen, fetch } = fakeServer((s) => {
    if (s.path === "/api/v1/workers") return json({ workerId: "wk_r", protocol: 1 }, 201);
    if (s.method === "PUT")
      return s.path.includes("/attempts/1/") ? json({}, 409) : new Response(null, { status: 204 });
  });
  const { ctrl, sup } = supervisor(data, okProbe, fetch);
  const loop = sup.loop();
  await until(() => sup.state.workerId === "wk_r");
  await sup.output({ jobId: "jb_9", attempt: 2 }, "init.mp4", new Uint8Array([1, 2]));
  expect(seen.find((s) => s.method === "PUT")?.path).toBe("/api/v1/workers/wk_r/jobs/jb_9/attempts/2/outputs/init.mp4");
  await expect(sup.output({ jobId: "jb_9", attempt: 1 }, "init.mp4", new Uint8Array([1]))).rejects.toThrow(
    "no longer holds",
  );
  expect(existsSync(join(data, "cache"))).toBe(false);
  ctrl.abort();
  await loop;
});

test("claims: every kind while units are free, only live while batch work fills them; light kinds beside the units", () => {
  const kinds = ["live", "prepare", "trickplay", "subtitles", "probe", "keyframes", "selftest"] as const;
  const heavy: JobKind[] = ["live", "prepare", "trickplay", "selftest"];
  const light: JobKind[] = ["subtitles", "probe", "keyframes"];
  expect(claimable(2, [...kinds], [{ kind: "trickplay" }])).toEqual({ freeUnits: 1, kinds: [...heavy, ...light] });
  expect(claimable(2, [...kinds], [{ kind: "trickplay" }, { kind: "prepare" }])).toEqual({
    freeUnits: 2,
    kinds: ["live", ...light],
  });
  // The one-unit iGPU playing still takes light work, two at once; a bigger worker as many as its units.
  // (Not the keyframe index: batch work, it waits while live work catches up.)
  const notBatch: JobKind[] = ["subtitles", "probe"];
  expect(claimable(1, [...kinds], [{ kind: "live" }])).toEqual({ freeUnits: 1, kinds: notBatch });
  expect(claimable(1, [...kinds], [{ kind: "live" }, { kind: "subtitles" }])).toEqual({
    freeUnits: 1,
    kinds: notBatch,
  });
  expect(claimable(1, [...kinds], [{ kind: "live" }, { kind: "probe" }, { kind: "subtitles" }])).toEqual({
    freeUnits: 0,
    kinds: [],
  });
  // A light job takes no unit.
  expect(claimable(1, [...kinds], [{ kind: "probe" }])).toEqual({ freeUnits: 1, kinds: [...heavy, ...light] });
  const probes = Array.from({ length: 12 }, () => ({ kind: "probe" as const }));
  expect(claimable(13, [...kinds], probes).kinds).toEqual([...heavy, ...light]);
  expect(claimable(13, [...kinds], [...probes, { kind: "probe" }]).kinds).toEqual(heavy);
});

test("PLAY-4, AND-10: whole-file subtitle reads keep no other file's subtitles waiting, a played one's or a download's", () => {
  const kinds = ["live", "subtitles", "probe", "keyframes"] as const;
  const read = { kind: "subtitles" as const, heavy: true };
  // The one-unit iGPU playing, two long subtitle reads of other titles (16 GB files without an index): the next
  // file's subtitles (seconds from its index) are still claimed, not queued behind them (12+ min on staging).
  expect(claimable(1, [...kinds], [{ kind: "live" }, read, read])).toEqual({
    freeUnits: 1,
    kinds: ["subtitles", "probe"],
  });
  expect(claimable(1, [...kinds], [read, read, { kind: "subtitles" }])).toMatchObject({
    kinds: ["live", "subtitles", "probe", "keyframes"],
  });
  // Still bounded: two reads plus the kind's limit of 2.
  expect(claimable(1, [...kinds], [read, read, { kind: "subtitles" }, { kind: "subtitles" }]).kinds).not.toContain(
    "subtitles",
  );
});

test("a one-unit worker's self-test never keeps a file's keyframe index waiting, nor pauses it", () => {
  const kinds = ["live", "prepare", "trickplay", "subtitles", "probe", "keyframes", "selftest"] as const;
  // The start-up self-test holds the only unit (a loaded machine measured one): the index comes beside it.
  expect(claimable(1, [...kinds], [{ kind: "selftest" }])).toEqual({
    freeUnits: 1,
    kinds: ["live", "subtitles", "probe", "keyframes"],
  });
  expect(toPreempt(1, [{ kind: "selftest" }, { kind: "keyframes" }])).toEqual([]);
  // Live work that catches up still pauses it; a live job ahead (throttled) lets one batch attempt run.
  expect(toPreempt(1, [{ kind: "keyframes" }, { kind: "live" }])).toEqual([{ kind: "keyframes" }]);
  expect(toPreempt(1, [{ kind: "keyframes" }, { kind: "live", throttled: true }])).toEqual([]);
  expect(toPreempt(2, [{ kind: "selftest" }, { kind: "keyframes" }, { kind: "live", throttled: true }])).toEqual([
    { kind: "keyframes" },
  ]);
});

test("live wins: while a live attempt runs no batch work is claimed and every batch attempt is paused", () => {
  const kinds = [
    "live",
    "prepare",
    "trickplay",
    "subtitles",
    "probe",
    "keyframes",
    "keyframes-scan",
    "fingerprint",
  ] as const;
  // Staging's iGPU worker (16 units, 27 Nov): one live job beside 15 keyframe scans ran at 1.1x.
  expect(claimable(16, [...kinds], [{ kind: "live" }])).toEqual({
    freeUnits: 15,
    kinds: ["live", "subtitles", "probe"],
  });
  const scans = Array.from({ length: 15 }, () => ({ kind: "keyframes" as const }));
  const running = [...scans, { kind: "prepare" as const }, { kind: "subtitles" as const }, { kind: "live" as const }];
  expect(toPreempt(16, running)).toEqual([...scans, { kind: "prepare" }]);
  expect(toPreempt(16, running.slice(0, -1))).toEqual([]);
  // The whole-file scan (worker speed) is batch work too: paused beside a live attempt that catches up.
  expect(toPreempt(16, [{ kind: "keyframes-scan" }, { kind: "fingerprint" }, { kind: "live" }])).toEqual([
    { kind: "keyframes-scan" },
    { kind: "fingerprint" },
  ]);
  // A live job a minute ahead of the player (throttled) lets one batch attempt run (LIVE_BATCH), the oldest.
  const ahead = [...running.slice(0, -1), { kind: "live" as const, throttled: true }];
  expect(toPreempt(17, ahead)).toEqual([{ kind: "prepare" }, ...scans.slice(1)]);
  expect(claimable(18, [...kinds], [{ kind: "live", throttled: true }]).kinds).toContain("keyframes");
  expect(claimable(18, [...kinds], [{ kind: "fingerprint" }, { kind: "live", throttled: true }]).kinds).toEqual([
    "live",
    "subtitles",
    "probe",
  ]);
  // Without live work: only what is beyond the units, the newest first; light ones are never paused.
  const mixed = [{ kind: "trickplay" as const }, { kind: "subtitles" as const }, { kind: "prepare" as const }];
  expect(toPreempt(1, mixed)).toEqual([{ kind: "prepare" }]);
  expect(toPreempt(2, mixed)).toEqual([]);
});

test("per-kind caps, whatever the units: keyframes 8, keyframes-scan 1, fingerprint 3, trickplay 2, subtitles 2", () => {
  const kinds = ["keyframes", "keyframes-scan", "fingerprint", "subtitles", "probe", "trickplay"] as const;
  const n = (kind: (typeof kinds)[number], count: number) => Array.from({ length: count }, () => ({ kind }));
  expect(claimable(16, [...kinds], n("keyframes", 7)).kinds).toContain("keyframes");
  expect(claimable(16, [...kinds], n("keyframes", 8)).kinds).toEqual([
    "keyframes-scan",
    "fingerprint",
    "trickplay",
    "subtitles",
    "probe",
  ]);
  // One whole-file keyframe scan at a time; the index jobs go on beside it.
  expect(claimable(16, [...kinds], n("keyframes-scan", 1)).kinds).toEqual([
    "fingerprint",
    "trickplay",
    "keyframes",
    "subtitles",
    "probe",
  ]);
  expect(claimable(16, [...kinds], n("fingerprint", 3)).kinds).not.toContain("fingerprint");
  expect(claimable(16, [...kinds], n("fingerprint", 2)).kinds).toContain("fingerprint");
  expect(claimable(16, [...kinds], n("trickplay", 2)).kinds).not.toContain("trickplay");
  expect(claimable(16, [...kinds], n("subtitles", 2)).kinds).toEqual([
    "keyframes-scan",
    "fingerprint",
    "trickplay",
    "keyframes",
    "probe",
  ]);
});

test("heartbeat answers steer the running tool: throttle pauses and resumes, restartAt stops it once, capture is sent", async () => {
  const data = mkdtempSync(join(dir, "steer-"));
  writeFileSync(join(data, OWN_TOKEN_FILE), `ctk_w_${"o".repeat(43)}\n`);
  let beats = 0;
  const { seen, fetch } = fakeServer((s, n) => {
    if (s.path === "/api/v1/workers") return json({ workerId: "wk_1", protocol: 1 }, 201);
    if (s.path.endsWith("/claims") && n === 1) return json({ ...probeJob(90), kind: "live" });
    if (s.path.endsWith("/heartbeat")) {
      beats++;
      const leaseUntil = "2026-11-24T10:00:00Z";
      if (beats === 1) return json({ leaseUntil, cancel: false, throttle: true, capture: true });
      if (beats === 5) return json({ leaseUntil, cancel: false, throttle: false, restartAt: 7 });
      return json({ leaseUntil, cancel: false });
    }
    if (s.path.endsWith("/complete")) return new Response(null, { status: 204 });
  });
  const pausedSeen: boolean[] = [];
  const restarts: (number | undefined)[] = [];
  const signals: (string | null)[] = [];
  const ctrl = new AbortController();
  const sup = createSupervisor({
    ...supervisor(data, okProbe, fetch, ctrl).opts,
    run: async (_env, att) => {
      att.lastSegment = 3;
      for (let i = 0; i < 2; i++) {
        const tool = startTool(["sleep", "30"], { signal: att.signal, graceMs: 50 });
        att.attach(tool);
        const watch = setInterval(() => pausedSeen.push(tool.paused), 10);
        signals.push((await tool.done).signal);
        clearInterval(watch);
        pausedSeen.push(tool.paused); // killed at once after the unthrottle, so no tick may have seen it run
        restarts.push(att.takeRestart());
      }
      return { ok: true };
    },
  });
  const loop = sup.loop();
  await until(() => restarts.length === 1);
  expect(restarts).toEqual([7]);
  // Killed outright: a polite stop would let ffmpeg finish a cut-short segment under its final name.
  expect(signals).toEqual(["SIGKILL"]);
  expect(pausedSeen).toContain(true);
  expect(pausedSeen.at(-1)).toBe(false);
  const withCapture = seen.find((s) => s.path.endsWith("/heartbeat") && (s.body as { capture?: unknown }).capture);
  expect(withCapture?.body).toMatchObject({ lastSegment: 3, capture: { argv: ["sleep", "30"], exitCode: null } });
  ctrl.abort();
  await loop;
});

test("PLAY-5: a cancel that asks for a capture gets it before the attempt stops", async () => {
  const data = mkdtempSync(join(dir, "cancel-capture-"));
  writeFileSync(join(data, OWN_TOKEN_FILE), `ctk_w_${"o".repeat(43)}\n`);
  let beats = 0;
  const { seen, fetch } = fakeServer((s, n) => {
    if (s.path === "/api/v1/workers") return json({ workerId: "wk_1", protocol: 1 }, 201);
    if (s.path.endsWith("/claims") && n === 1) return json({ ...probeJob(90), kind: "live" });
    if (s.path.endsWith("/heartbeat")) {
      beats++;
      return json({ leaseUntil: "2026-11-24T10:00:00Z", cancel: true, ...(beats === 1 ? { capture: true } : {}) });
    }
  });
  const ctrl = new AbortController();
  let stopped = false;
  let signal = null as string | null;
  const sup = createSupervisor({
    ...supervisor(data, okProbe, fetch, ctrl).opts,
    run: async (_env, att) => {
      const tool = startTool(["sleep", "30"], { signal: att.signal, graceMs: 50 });
      att.attach(tool);
      signal = (await tool.done).signal;
      stopped = true;
      return { ok: false, aborted: true };
    },
  });
  const loop = sup.loop();
  await until(() => stopped);
  const beatsSent = seen.filter((s) => s.path.endsWith("/heartbeat"));
  expect(beatsSent[0]?.body).not.toHaveProperty("capture");
  expect(beatsSent[1]?.body).toMatchObject({ capture: { argv: ["sleep", "30"], exitCode: null } });
  // Killed, not stopped politely: a parked live job resumes from its folder, which must hold no cut-short segment.
  expect(signal).toBe("SIGKILL");
  ctrl.abort();
  await loop;
});

test("heartbeats never overlap: a slow answer holds the next beat back, and a hung one is given up", async () => {
  const data = mkdtempSync(join(dir, "slow-beat-"));
  writeFileSync(join(data, OWN_TOKEN_FILE), `ctk_w_${"o".repeat(43)}\n`);
  let inFlight = 0;
  let most = 0;
  let beats = 0;
  let claims = 0;
  const fetch = (async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    if (path === "/api/v1/workers") return json({ workerId: "wk_1", protocol: 1 }, 201);
    if (path.endsWith("/claims") && ++claims === 1) return json({ ...probeJob(300), kind: "live" });
    if (path.endsWith("/heartbeat")) {
      beats++;
      inFlight++;
      most = Math.max(most, inFlight);
      // Answers after 250 ms, past the 100 ms beat and the 100 ms give-up.
      return new Promise<Response>((resolve, reject) => {
        const t = setTimeout(() => resolve(json({ leaseUntil: "2026-11-24T10:00:00Z", cancel: false })), 250);
        init.signal?.addEventListener("abort", () => {
          clearTimeout(t);
          reject(new DOMException("aborted", "AbortError"));
        });
      }).finally(() => inFlight--);
    }
    if (path.endsWith("/complete")) return new Response(null, { status: 204 });
    return new Promise<Response>((resolve) =>
      init.signal?.addEventListener("abort", () => resolve(new Response(null, { status: 204 }))),
    );
  }) as unknown as typeof globalThis.fetch;
  const ctrl = new AbortController();
  const sup = createSupervisor({
    ...supervisor(data, okProbe, fetch, ctrl).opts,
    run: async () => {
      await Bun.sleep(1000);
      return { ok: true };
    },
  });
  const loop = sup.loop();
  await until(() => beats >= 3);
  expect(most).toBe(1);
  ctrl.abort();
  await loop;
});

test.skipIf(!process.env.CATODI_LOCAL_CHECK)(
  "a live beat answered after its tick goes again at once: beats follow a slow server, not the next whole tick [local]",
  async () => {
    const data = mkdtempSync(join(dir, "late-beat-"));
    writeFileSync(join(data, OWN_TOKEN_FILE), `ctk_w_${"o".repeat(43)}\n`);
    const sent: number[] = [];
    let claims = 0;
    const fetch = (async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname;
      if (path === "/api/v1/workers") return json({ workerId: "wk_1", protocol: 1 }, 201);
      // A 10 s lease like a real live job: beats every second, each may take up to a third of the lease.
      if (path.endsWith("/claims") && ++claims === 1) return json({ ...probeJob(10_000), kind: "live" });
      if (path.endsWith("/heartbeat")) {
        sent.push(performance.now());
        // A busy server: each answer takes 1.3 s, past the next tick.
        await Bun.sleep(1300);
        return json({ leaseUntil: "2026-11-24T10:00:00Z", cancel: false });
      }
      if (path.endsWith("/complete") || path.endsWith("/fail")) return new Response(null, { status: 204 });
      return new Promise<Response>((resolve) =>
        init.signal?.addEventListener("abort", () => resolve(new Response(null, { status: 204 }))),
      );
    }) as unknown as typeof globalThis.fetch;
    const ctrl = new AbortController();
    const sup = createSupervisor({
      ...supervisor(data, okProbe, fetch, ctrl).opts,
      run: async () => {
        await new Promise((r) => ctrl.signal.addEventListener("abort", r));
        return { ok: false, aborted: true };
      },
    });
    const loop = sup.loop();
    while (sent.length < 3) await Bun.sleep(20); // the test's own limit bounds it
    ctrl.abort();
    await loop;
    const gaps = sent.slice(1).map((t, i) => t - (sent[i] as number));
    // Was 2 s (the tick after the answer); now the answer's own 1.3 s.
    for (const g of gaps) expect(g).toBeLessThan(1700);
  },
  15_000,
);

test.skipIf(!process.env.CATODI_LOCAL_CHECK)(
  "a stalled loop is logged and reported with the next heartbeat, and claims name the attempts it runs [local]",
  async () => {
    const data = mkdtempSync(join(dir, "stall-"));
    writeFileSync(join(data, OWN_TOKEN_FILE), `ctk_w_${"s".repeat(43)}\n`);
    const { seen, fetch } = fakeServer((s, n) => {
      if (s.path === "/api/v1/workers") return json({ workerId: "wk_1", protocol: 1 }, 201);
      if (s.path.endsWith("/claims") && n === 1) return json(probeJob(300));
      if (s.path.endsWith("/heartbeat")) return json({ leaseUntil: new Date().toISOString(), cancel: false });
      if (s.path.endsWith("/fail")) return new Response(null, { status: 204 });
    });
    const { ctrl, opts } = supervisor(data, okProbe, fetch);
    const logs: { msg: string; fields?: Record<string, unknown> }[] = [];
    const sup = createSupervisor({
      ...opts,
      log: (_l, msg, fields) => logs.push({ msg, fields }),
      // The attempt blocks the main thread for 700 ms (what CPU work on it does), then waits for the stop.
      run: async () => {
        await Bun.sleep(150);
        const end = performance.now() + 700;
        while (performance.now() < end) {}
        await new Promise((r) => opts.signal.addEventListener("abort", r));
        return { ok: false, aborted: true };
      },
    });
    const loop = sup.loop();
    await until(() => seen.some((s) => s.path.endsWith("/heartbeat") && (s.body as { stalledMs?: number }).stalledMs));
    ctrl.abort();
    await loop;
    const beat = seen.find((s) => (s.body as { stalledMs?: number } | undefined)?.stalledMs);
    expect((beat?.body as { stalledMs?: number } | undefined)?.stalledMs ?? 0).toBeGreaterThanOrEqual(500);
    // Its cause (a wall-clock spin: busy idle, starved on a loaded host) is the next test's, with an injected clock.
    expect(logs.find((l) => l.msg === "event loop stalled")?.fields).toMatchObject({ running: ["probe"] });
    // Only one beat carries it; the claim after the launch names the running attempt.
    expect(seen.filter((s) => (s.body as { stalledMs?: number } | undefined)?.stalledMs)).toHaveLength(1);
    expect(seen.filter((s) => s.path.endsWith("/claims"))[1]?.body).toMatchObject({ holding: ["jb_1"] });
    expect(seen.filter((s) => s.path.endsWith("/claims"))[0]?.body).toMatchObject({ holding: [] });
  },
);

test("an old attempt that ends never drops the newer attempt of the same job from the running set", async () => {
  const data = mkdtempSync(join(dir, "newer-"));
  writeFileSync(join(data, OWN_TOKEN_FILE), `ctk_w_${"n".repeat(43)}\n`);
  const { fetch } = fakeServer((s, n) => {
    if (s.path === "/api/v1/workers") return json({ workerId: "wk_1", protocol: 1 }, 201);
    if (s.path.endsWith("/claims") && n <= 2) return json({ ...probeJob(300), attempt: n });
    if (s.path.endsWith("/attempts/1/heartbeat")) return json({}, 409);
    if (s.path.endsWith("/heartbeat")) return json({ leaseUntil: new Date().toISOString(), cancel: false });
    if (s.path.endsWith("/fail")) return new Response(null, { status: 204 });
  });
  const { ctrl, opts } = supervisor(data, okProbe, fetch);
  const ended: number[] = [];
  const sup = createSupervisor({
    ...opts,
    capabilities: { ...caps, units: 2 },
    run: async (_env, att) => {
      await new Promise((r) => att.signal.addEventListener("abort", r));
      ended.push(att.job.attempt);
      return { ok: false, aborted: true };
    },
  });
  const loop = sup.loop();
  await until(() => ended.includes(1));
  await Bun.sleep(50);
  expect(sup.state.running).toEqual([{ jobId: "jb_1", kind: "probe", paused: false }]);
  ctrl.abort();
  await loop;
});

test("a throttle that frees the batch slot gives up the waiting long poll and asks again at once", async () => {
  const data = mkdtempSync(join(dir, "repoll-"));
  writeFileSync(join(data, OWN_TOKEN_FILE), `ctk_w_${"r".repeat(43)}\n`);
  const { seen, fetch } = fakeServer((s, n) => {
    if (s.path === "/api/v1/workers") return json({ workerId: "wk_1", protocol: 1 }, 201);
    if (s.path.endsWith("/claims") && n === 1) return json({ ...probeJob(300), kind: "live" });
    if (s.path.endsWith("/heartbeat"))
      return json({ leaseUntil: new Date().toISOString(), cancel: false, ...(n === 2 ? { throttle: true } : {}) });
    if (s.path.endsWith("/fail")) return new Response(null, { status: 204 });
  });
  const { ctrl, opts } = supervisor(data, okProbe, fetch);
  const sup = createSupervisor({
    ...opts,
    capabilities: { ...caps, kinds: ["live", "fingerprint"], units: 2 },
    run: async () => {
      await new Promise((r) => opts.signal.addEventListener("abort", r));
      return { ok: false, aborted: true };
    },
  });
  const loop = sup.loop();
  const claims = () => seen.filter((s) => s.path.endsWith("/claims")).map((s) => (s.body as { kinds: string[] }).kinds);
  await until(() => claims().length >= 3);
  ctrl.abort();
  await loop;
  // Catching up: only live; once throttled the next claim, sent at once, asks for batch work too.
  expect(claims().slice(0, 3)).toEqual([["live", "fingerprint"], ["live"], ["live", "fingerprint"]]);
});

test("after a live session ends, batch work up to the units runs at once and none of it is paused", () => {
  // Staging, 566fc57 (vaapi, 9 units), 19:54:08: fingerprint ×3, trickplay ×2, prepare and keyframes-scan were
  // claimed and five paused at once, with no live work left (a negative slice end in toPreempt).
  const kinds = ["live", "prepare", "trickplay", "keyframes-scan", "fingerprint", "probe"] as const;
  const queue: JobKind[] = ["fingerprint", "fingerprint", "fingerprint", "fingerprint", "trickplay", "trickplay"];
  queue.push("trickplay", "prepare", "prepare", "keyframes-scan", "keyframes-scan");
  const running: { kind: JobKind }[] = [];
  for (;;) {
    const ask = claimable(9, [...kinds], running);
    const next = queue.findIndex((k) => ask.kinds.includes(k));
    if (!ask.freeUnits || next < 0) break;
    running.push({ kind: queue.splice(next, 1)[0] as JobKind });
    expect(toPreempt(9, running)).toEqual([]);
  }
  // Per-kind caps hold (fingerprint 3, trickplay 2, keyframes-scan 1), and units: 3 + 2 + 2 + 1 = 8 ≤ 9.
  const want: JobKind[] = ["fingerprint", "fingerprint", "fingerprint", "keyframes-scan", "prepare", "prepare"];
  want.push("trickplay", "trickplay");
  expect(running.map((r) => r.kind).sort()).toEqual(want.sort());
  // Exactly the units: nothing paused; one over: only the newest.
  const nine = Array.from({ length: 9 }, (_, i) => ({ kind: "prepare" as const, i }));
  expect(toPreempt(9, nine)).toEqual([]);
  expect(toPreempt(9, [...nine, { kind: "prepare", i: 9 }])).toEqual([{ kind: "prepare", i: 9 }]);
  expect(pauseReason(9, [...nine, { kind: "prepare", i: 9 }])).toBe("over units");
  expect(pauseReason(9, [{ kind: "prepare" }, { kind: "live" }])).toBe("live work catching up");
  expect(pauseReason(9, [{ kind: "prepare" }, { kind: "fingerprint" }, { kind: "live", throttled: true }])).toBe(
    "beside live work (LIVE_BATCH)",
  );
});

test("one claim in flight at a time, even when several attempts end at once; no batch attempt is paused", async () => {
  const data = mkdtempSync(join(dir, "inflight-"));
  writeFileSync(join(data, OWN_TOKEN_FILE), `ctk_w_${"i".repeat(43)}\n`);
  const batch = ["fingerprint", "fingerprint", "fingerprint", "trickplay", "trickplay", "prepare", "keyframes-scan"];
  const order = [...batch, ...batch];
  let inFlight = 0;
  let most = 0;
  const { seen, fetch: inner } = fakeServer((s, n) => {
    if (s.path === "/api/v1/workers") return json({ workerId: "wk_1", protocol: 1 }, 201);
    if (s.path.endsWith("/claims")) {
      const asked = (s.body as { kinds: string[] }).kinds;
      const i = order.findIndex((k) => asked.includes(k));
      if (i >= 0) return json({ ...probeJob(300), jobId: `jb_${n}`, kind: order.splice(i, 1)[0] });
    }
    if (s.path.endsWith("/heartbeat")) return json({ leaseUntil: new Date().toISOString(), cancel: false });
    if (s.path.endsWith("/complete") || s.path.endsWith("/fail")) return new Response(null, { status: 204 });
  });
  const fetch = (async (url: string, init: RequestInit) => {
    const claim = url.endsWith("/claims");
    if (claim) most = Math.max(most, ++inFlight);
    try {
      return await inner(url, init);
    } finally {
      if (claim) inFlight--;
    }
  }) as unknown as typeof globalThis.fetch;
  const { ctrl, opts } = supervisor(data, okProbe, fetch);
  const logs: { msg: string; fields?: Record<string, unknown> }[] = [];
  let release: () => void = () => {};
  const firstWave = new Promise<void>((r) => {
    release = r;
  });
  const sup = createSupervisor({
    ...opts,
    log: (_l, msg, fields) => logs.push({ msg, fields }),
    capabilities: { ...caps, kinds: ["live", "prepare", "trickplay", "keyframes-scan", "fingerprint"], units: 9 },
    run: async (_env, att) => {
      // The first seven end together: each end wakes the loop and re-asks.
      if (Number(att.job.jobId.slice(3)) <= 7) await firstWave;
      else await new Promise((r) => opts.signal.addEventListener("abort", r));
      return att.signal.aborted ? { ok: false, aborted: true } : { ok: true, result: undefined };
    },
  });
  const loop = sup.loop();
  // The seven, and the second wave's prepare (8 of 9 units; the per-kind caps hold the rest back).
  await until(() => sup.state.running.length === 8);
  release();
  await until(() => order.length === 0 && sup.state.running.length === 7);
  ctrl.abort();
  await loop;
  expect(most).toBe(1);
  expect(seen.filter((s) => s.path.endsWith("/complete"))).toHaveLength(7);
  expect(logs.filter((l) => l.msg === "batch attempt paused")).toEqual([]);
});

test("a batch attempt paused for live work longer than its lease keeps beating and is held in the claims", async () => {
  // Staging, 27 Nov: attempt 2s after "batch attempt paused" looked like lost leases. A paused attempt beats on.
  const data = mkdtempSync(join(dir, "paused-"));
  writeFileSync(join(data, OWN_TOKEN_FILE), `ctk_w_${"p".repeat(43)}\n`);
  const lines: { msg: string; f: Record<string, unknown> }[] = [];
  const { seen, fetch } = fakeServer((s, n) => {
    if (s.path === "/api/v1/workers") return json({ workerId: "wk_1", protocol: 1 }, 201);
    if (s.path.endsWith("/claims") && n === 1) return json({ ...probeJob(90), jobId: "jb_batch", kind: "trickplay" });
    if (s.path.endsWith("/claims") && n === 2) return json({ ...probeJob(1000), jobId: "jb_live", kind: "live" });
    if (s.path.endsWith("/heartbeat")) return json({ leaseUntil: new Date().toISOString(), cancel: false });
    if (s.path.endsWith("/complete")) return new Response(null, { status: 204 });
  });
  const { ctrl, opts } = supervisor(data, okProbe, fetch);
  let liveDone = () => {};
  const paused: boolean[] = [];
  const sup = createSupervisor({
    ...opts,
    capabilities: { ...caps, kinds: ["live", "trickplay"], units: 1 },
    log: (_l, msg, f = {}) => void lines.push({ msg, f }),
    run: async (_env, att) => {
      if (att.job.kind === "live") {
        await new Promise<void>((r) => (liveDone = r));
        return { ok: true };
      }
      const tool = startTool(["sleep", "30"], { signal: att.signal, graceMs: 50 });
      att.attach(tool);
      att.facts = { path: "keyread", ticks: 3 };
      const watch = setInterval(() => paused.push(tool.paused), 5);
      // Paused well past its 90 ms lease while the live attempt runs.
      await until(() => lines.some((l) => l.msg === "batch attempt paused"));
      await Bun.sleep(400);
      clearInterval(watch);
      await tool.stop();
      return { ok: true, result: null };
    },
  });
  const loop = sup.loop();
  await until(() => lines.some((l) => l.msg === "attempt finished" && l.f.jobId === "jb_batch"));
  liveDone();
  await until(() => lines.some((l) => l.msg === "attempt finished" && l.f.jobId === "jb_live"));
  ctrl.abort();
  await loop;
  expect(paused).toContain(true);
  const beats = seen.filter((s) => s.path.includes("/jobs/jb_batch/attempts/1/heartbeat")).length;
  expect(beats).toBeGreaterThanOrEqual(8); // a beat every 30 ms through 400 ms of pause: the lease never ran out
  // The claim that brought the live job named the batch attempt as held.
  const second = seen.filter((s) => s.path.endsWith("/claims"))[1];
  expect((second?.body as { holding?: string[] } | undefined)?.holding).toEqual(["jb_batch"]);
  expect(seen.some((s) => s.path.includes("/jobs/jb_batch/attempts/1/complete"))).toBe(true);
  const done = lines.find((l) => l.msg === "attempt finished" && l.f.jobId === "jb_batch")?.f;
  expect(done).toMatchObject({ kind: "trickplay", attempt: 1, outcome: "done", path: "keyread", ticks: 3 });
  expect(done?.ms).toBeGreaterThanOrEqual(400);
});

test("one attempt finished line per attempt: failed with its code, lost, cancelled", async () => {
  const data = mkdtempSync(join(dir, "finished-"));
  writeFileSync(join(data, OWN_TOKEN_FILE), `ctk_w_${"f".repeat(43)}\n`);
  const lines: { level: string; msg: string; f: Record<string, unknown> }[] = [];
  const { fetch } = fakeServer((s, n) => {
    if (s.path === "/api/v1/workers") return json({ workerId: "wk_1", protocol: 1 }, 201);
    if (s.path.endsWith("/claims") && n <= 3) return json({ ...probeJob(90), jobId: `jb_${n}` });
    if (s.path.includes("/jb_2/") && s.path.endsWith("/heartbeat")) return new Response(null, { status: 409 });
    if (s.path.includes("/jb_3/") && s.path.endsWith("/heartbeat"))
      return json({ leaseUntil: new Date().toISOString(), cancel: true });
    if (s.path.endsWith("/heartbeat")) return json({ leaseUntil: new Date().toISOString(), cancel: false });
    if (s.path.endsWith("/fail")) return new Response(null, { status: 204 });
  });
  const { ctrl, opts } = supervisor(data, okProbe, fetch);
  const sup = createSupervisor({
    ...opts,
    log: (level, msg, f = {}) => void lines.push({ level, msg, f }),
    run: async (_env, att) => {
      if (att.job.jobId === "jb_1") return { ok: false, code: "probe.unreadable", message: "bad", retryable: false };
      await new Promise((r) => att.signal.addEventListener("abort", r));
      return { ok: false, aborted: true };
    },
  });
  const loop = sup.loop();
  const finished = () => lines.filter((l) => l.msg === "attempt finished");
  await until(() => finished().length === 3);
  ctrl.abort();
  await loop;
  expect(finished().map((l) => [l.level, l.f.jobId, l.f.outcome, l.f.code])).toEqual([
    ["warn", "jb_1", "failed", "probe.unreadable"],
    ["warn", "jb_2", "lost", undefined],
    ["info", "jb_3", "cancelled", undefined],
  ]);
});

test("the heavy full read and one waiter take no light slot, further waiters do: at most cap + 2", () => {
  const tp = (heavy = false) => ({ kind: "trickplay" as const, heavy });
  expect(claimable(16, ["trickplay"], [tp(), tp()]).kinds).toEqual([]);
  expect(claimable(16, ["trickplay"], [tp(), tp(true)]).kinds).toEqual(["trickplay"]);
  expect(claimable(16, ["trickplay"], [tp(), tp(true), tp(true)]).kinds).toEqual(["trickplay"]);
  expect(claimable(16, ["trickplay"], [tp(), tp(), tp(true), tp(true)]).kinds).toEqual([]);
  expect(claimable(16, ["trickplay"], [tp(), tp(true), tp(true), tp(true)]).kinds).toEqual([]);
  // Staging, 28 Nov: tuned to 1, one file read whole and the next waiting for it; a keyframe read still goes beside.
  expect(claimable(16, ["trickplay"], [tp(true), tp(true)], { trickplay: 1 }).kinds).toEqual(["trickplay"]);
  expect(claimable(16, ["trickplay"], [tp(true), tp(true), tp()], { trickplay: 1 }).kinds).toEqual([]);
  // The tuner's limit replaces the fixed cap.
  expect(claimable(16, ["trickplay"], [tp(), tp()], { trickplay: 5 }).kinds).toEqual(["trickplay"]);
  expect(claimable(16, ["trickplay"], [tp(), tp(), tp(), tp(), tp()], { trickplay: 5 }).kinds).toEqual([]);
  // Live wins over the tuner too: while a live attempt catches up no batch work is claimed.
  expect(claimable(16, ["live", "trickplay"], [{ kind: "live" }], { trickplay: 8 }).kinds).toEqual(["live"]);
});

test("one heavy full read at a time per worker: the next waits for it, the light reads go on beside them", async () => {
  const data = mkdtempSync(join(dir, "heavy-"));
  writeFileSync(join(data, OWN_TOKEN_FILE), `ctk_w_${"h".repeat(43)}\n`);
  const bodies: { parallel?: unknown }[] = [];
  const { fetch } = fakeServer((s, n) => {
    if (s.path === "/api/v1/workers") return json({ workerId: "wk_1", protocol: 1 }, 201);
    if (s.path.endsWith("/claims")) {
      bodies.push(s.body as { parallel?: unknown });
      if (n <= 4) return json({ ...probeJob(90), jobId: `jb_${n}`, kind: "trickplay" });
    }
    if (s.path.endsWith("/heartbeat")) return json({ leaseUntil: new Date().toISOString(), cancel: false });
    if (s.path.endsWith("/complete")) return new Response(null, { status: 204 });
  });
  const { ctrl, opts } = supervisor(data, okProbe, fetch);
  let reading = 0;
  let most = 0;
  const gates = new Map<string, () => void>();
  const sup = createSupervisor({
    ...opts,
    capabilities: { ...caps, kinds: ["trickplay"], units: 8 },
    run: async (_env, att) => {
      // jb_1 to jb_3 fall back to the whole file; jb_4 is a light keyframe read.
      if (att.job.jobId !== "jb_4") {
        await att.heavyRead?.();
        reading++;
        most = Math.max(most, reading);
      }
      await new Promise<void>((r) => gates.set(att.job.jobId, r));
      if (att.job.jobId !== "jb_4") reading--;
      return { ok: true, result: undefined };
    },
  });
  const loop = sup.loop();
  // Two light slots: jb_1 falls back, jb_2 waits behind it (neither holds one), jb_3 waits too and holds one: the
  // light jb_4 still runs beside them (cap + 2 = 4).
  await until(() => sup.state.running.length === 4 && gates.size === 2 && gates.has("jb_4"));
  expect(reading).toBe(1);
  gates.get("jb_4")?.();
  gates.get("jb_1")?.();
  await until(() => gates.has("jb_2"));
  expect(reading).toBe(1);
  gates.get("jb_2")?.();
  await until(() => gates.has("jb_3"));
  gates.get("jb_3")?.();
  await until(() => sup.state.running.length === 0);
  ctrl.abort();
  await loop;
  expect(most).toBe(1);
  // Every claim says how many the worker runs at once.
  expect(bodies.every((b) => JSON.stringify(b.parallel) === JSON.stringify({ trickplay: 2 }))).toBe(true);
});

test("a read that times out halves the kind, logged with the reason; a broken file and a full read teach it nothing", async () => {
  const data = mkdtempSync(join(dir, "trouble-"));
  writeFileSync(join(data, OWN_TOKEN_FILE), `ctk_w_${"r".repeat(43)}\n`);
  const lines: { msg: string; f: Record<string, unknown> }[] = [];
  const { fetch } = fakeServer((s, n) => {
    if (s.path === "/api/v1/workers") return json({ workerId: "wk_1", protocol: 1 }, 201);
    if (s.path.endsWith("/claims") && n <= 4) return json({ ...probeJob(90), jobId: `jb_${n}`, kind: "fingerprint" });
    if (s.path.endsWith("/complete")) return new Response(null, { status: 204 });
  });
  const { ctrl, opts } = supervisor(data, okProbe, fetch);
  const sup = createSupervisor({
    ...opts,
    capabilities: { ...caps, kinds: ["fingerprint"], units: 8 },
    log: (_l, msg, f = {}) => void lines.push({ msg, f }),
    run: async (_env, att) => {
      // Two files with a broken index first (no trouble: the file, not the load), then two reads that timed out.
      att.facts = { fallback: att.job.jobId < "jb_3" ? "read-failed" : "read-timeout", path: "full" };
      return { ok: true, result: undefined };
    },
  });
  const loop = sup.loop();
  await until(() => lines.filter((l) => l.msg === "attempt finished").length === 4);
  ctrl.abort();
  await loop;
  // Two in one cool-down: halved once (3 → 2).
  expect(lines.filter((l) => l.msg === "parallelism changed").map((l) => l.f)).toEqual([
    { kind: "fingerprint", from: 3, to: 2, reason: "read timed out" },
  ]);
  expect(sup.state.parallel).toEqual({ fingerprint: 2 });
});

test("after a fast probe it claims only live work until the full probe lands, then registers again and claims all", async () => {
  const data = mkdtempSync(join(dir, "next-"));
  writeFileSync(join(data, OWN_TOKEN_FILE), `ctk_w_${"n".repeat(43)}\n`);
  const { seen, fetch } = fakeServer((s) => {
    if (s.path === "/api/v1/workers") return json({ workerId: "wk_1", protocol: 1 }, 201);
  });
  const all = ["live", "probe", "prepare"] as JobKind[];
  let land = (_: { env: typeof opts.env; capabilities: Capabilities }) => {};
  const next = new Promise<Parameters<typeof land>[0]>((r) => (land = r));
  const base = supervisor(data, okProbe, fetch);
  const opts = { ...base.opts, capabilities: { ...caps, kinds: all }, next, liveOnly: true };
  const loop = createSupervisor(opts).loop();
  const claims = () => seen.filter((s) => s.path.endsWith("/claims")).map((s) => (s.body as { kinds: string[] }).kinds);
  await until(() => claims().length === 1);
  expect(claims()[0]).toEqual(["live"]);
  land({ env: opts.env, capabilities: { ...caps, kinds: all, units: 4, encode: ["h264", "hevc"] } });
  await until(() => claims().length === 2);
  expect(claims()[1]).toEqual(["live", "prepare", "probe"]);
  const regs = seen
    .filter((s) => s.path === "/api/v1/workers")
    .map((s) => (s.body as { capabilities: unknown }).capabilities);
  expect(regs).toEqual([
    { ...caps, kinds: all },
    { ...caps, kinds: all, units: 4, encode: ["h264", "hevc"] },
  ]);
  base.ctrl.abort();
  await loop;
});

test("a full probe that finds the same capabilities claims every kind without registering again", async () => {
  const data = mkdtempSync(join(dir, "same-"));
  writeFileSync(join(data, OWN_TOKEN_FILE), `ctk_w_${"s".repeat(43)}\n`);
  const { seen, fetch } = fakeServer((s) => {
    if (s.path === "/api/v1/workers") return json({ workerId: "wk_1", protocol: 1 }, 201);
  });
  const base = supervisor(data, okProbe, fetch);
  const opts = { ...base.opts, next: Promise.resolve({ env: base.opts.env, capabilities: caps }), liveOnly: true };
  const loop = createSupervisor(opts).loop();
  await until(() =>
    seen.some((s) => s.path.endsWith("/claims") && (s.body as { kinds: string[] }).kinds.includes("probe")),
  );
  expect(seen.filter((s) => s.path === "/api/v1/workers")).toHaveLength(1);
  base.ctrl.abort();
  await loop;
});

test("a refused registration of the full probe's capabilities is tried again until the server takes them", async () => {
  const data = mkdtempSync(join(dir, "refused-"));
  writeFileSync(join(data, OWN_TOKEN_FILE), `ctk_w_${"r".repeat(43)}\n`);
  const { seen, fetch } = fakeServer((s, n) => {
    if (s.path === "/api/v1/workers") return n === 2 ? json({}, 503) : json({ workerId: "wk_1", protocol: 1 }, 201);
  });
  const full = { ...caps, units: 4 };
  let land = () => {};
  const base = supervisor(data, okProbe, fetch);
  const next = new Promise<{ env: typeof base.opts.env; capabilities: Capabilities }>(
    (r) => (land = () => r({ env: base.opts.env, capabilities: full })),
  );
  const opts = { ...base.opts, next, liveOnly: true };
  const loop = createSupervisor(opts).loop();
  const regs = () =>
    seen.filter((s) => s.path === "/api/v1/workers").map((s) => (s.body as { capabilities: unknown }).capabilities);
  await until(() => regs().length === 1);
  land();
  await until(() => regs().length === 3);
  expect(regs()).toEqual([caps, full, full]);
  base.ctrl.abort();
  await loop;
});

test("every claim carries the memory reading, the first one too (read at start, not 5 s later)", async () => {
  const data = mkdtempSync(join(dir, "mem-"));
  writeFileSync(join(data, OWN_TOKEN_FILE), `ctk_w_${"m".repeat(43)}\n`);
  const { seen, fetch } = fakeServer((s) => {
    if (s.path === "/api/v1/workers") return json({ workerId: "wk_1", protocol: 1 }, 201);
  });
  const { ctrl, opts } = supervisor(data, okProbe, fetch);
  const loop = createSupervisor({ ...opts, memory: () => 0.414 }).loop();
  await until(() => seen.some((s) => s.path.endsWith("/claims")));
  ctrl.abort();
  await loop;
  expect(seen.find((s) => s.path.endsWith("/claims"))?.body).toMatchObject({ memoryPct: 41 });
});

// Staging, 28 Nov: the restarted worker claimed three trickplay attempts at once (a 4K one holds about 450 MB, the
// container 2 GB) and read 91 % five seconds later, too late for the brake.
test("a fresh worker with a memory limit asks for no second tuned attempt until a reading shows the first", async () => {
  const data = mkdtempSync(join(dir, "ramp-"));
  writeFileSync(join(data, OWN_TOKEN_FILE), `ctk_w_${"r".repeat(43)}\n`);
  const trick = {
    jobId: "jb_t1",
    attempt: 1,
    kind: "trickplay",
    spec: { kind: "trickplay", source: { path: "/media/a.mkv" } },
    leaseMs: 60_000,
  };
  const { seen, fetch } = fakeServer((s, n) => {
    if (s.path === "/api/v1/workers") return json({ workerId: "wk_1", protocol: 1 }, 201);
    if (s.path.endsWith("/claims") && n === 1) return json(trick);
    if (s.path.endsWith("/fail")) return new Response(null, { status: 204 });
  });
  const { ctrl, opts } = supervisor(data, okProbe, fetch);
  const kinds: JobKind[] = ["probe", "trickplay", "fingerprint", "keyframes"];
  const loop = createSupervisor({
    ...opts,
    capabilities: { ...caps, kinds, units: 4 },
    memory: () => 0.01,
    // Holds its attempt until the test stops the loop.
    run: (_env, att) =>
      new Promise((done) => att.signal.addEventListener("abort", () => done({ ok: false, aborted: true }))),
  }).loop();
  const claims = () => seen.filter((s) => s.path.endsWith("/claims")).map((s) => (s.body as { kinds: string[] }).kinds);
  await until(() => claims().length === 2);
  ctrl.abort();
  await loop;
  expect(claims()[0]).toEqual(["trickplay", "fingerprint", "probe", "keyframes"]);
  // Before the fix: trickplay (cap 2), fingerprint and keyframes again, at the same 1 %.
  expect(claims()[1]).toEqual(["probe"]);
});

test.skipIf(!process.env.CATODI_LOCAL_CHECK)(
  "a stall says whether the main thread ran (busy) or got no CPU (starved, a loaded host) [local]",
  async () => {
    const block = (ms: number) => {
      const end = performance.now() + ms;
      while (performance.now() < end) {}
    };
    const seen = async (cpu: () => number | undefined) => {
      const got: [number, string | undefined][] = [];
      const stop = watchLoop((ms, cause) => got.push([ms, cause]), 20, cpu);
      await Bun.sleep(50);
      block(700);
      await Bun.sleep(50);
      stop();
      return got;
    };
    // The thread's CPU clock advanced with the wall clock: it ran.
    expect((await seen(() => performance.now())).map(([, c]) => c)).toEqual(["busy"]);
    // The clock stood still through the stall: the host gave the thread no CPU (as at load 60 on staging-like cores).
    expect((await seen(() => 1000)).map(([, c]) => c)).toEqual(["starved"]);
    // A quarter of a CPU on a loaded host, 700 ms of wall clock: 175 ms of its own work, under STALL_MS: starved.
    const t0 = performance.now();
    expect((await seen(() => (performance.now() - t0) / 4)).map(([, c]) => c)).toEqual(["starved"]);
    // No clock (macOS): no cause.
    expect((await seen(() => undefined)).map(([, c]) => c)).toEqual([undefined]);
  },
);

test("the main thread's CPU time comes from its own stat line, parens in the name and all", () => {
  const line = "4242 (bun (x) y) S 1 2 3 4 5 6 7 8 9 10 250 30 0 0 20 0 9 0";
  expect(mainThreadCpuMs(() => line)).toBe(2800);
  expect(
    mainThreadCpuMs(() => {
      throw new Error("no /proc");
    }),
  ).toBeUndefined();
});
