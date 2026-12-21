// The M3 real playback run (roadmap W3.10): per backend, the real server and one `catodi-worker` container (the image
// as shipped) on a throwaway schema scan the read-only test library with the real TMDB, then every manifest file goes
// through decide() for every reference device, and one file per class is played through the real HLS origin or by
// range: first two segments and one far seek, each segment checked with ffprobe. Then subtitles (WebVTT extraction,
// PGS burn-in), cross-language resume between two clients, and a forced failure per client read back through MCP.
// docs/reports/m3-playback.md reports a run.
//
//   CATODI_REAL_TMDB=1 bun tools/e2e/playback.ts --image catodi-worker [cpu] [vaapi] [nvenc] [--json out.json]
//   CATODI_E2E_NETWORK=container:<id>   the network the worker joins to reach :7787 (default: this container's)
//   CATODI_RENDER_NODE=renderD129       the VAAPI node (default renderD128); its group is read from /dev/dri
//
// Worker containers are named `catodi-<branch>-worker-<backend>`, pinned to cores 0-7 and capped at
// two hours (the CPU phase takes over an hour). The
// test library is mounted read-only; data and cache live in a folder inside the checkout (`.e2e-playback/`).
import { appendFileSync, existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join, resolve } from "node:path";
import { REFERENCE, type ReferenceName } from "@catodi/playback-decision/reference";
import { BASE, boot, HOME, householdLibraries, type Manifest, MEDIA, type Stack, scanAll } from "./library.ts";

const root = resolve(import.meta.dir, "../..");
const tool = (t: string) => (existsSync(join(root, ".local/tools", t)) ? join(root, ".local/tools", t) : t);
const FFPROBE = tool("ffprobe");
const FFMPEG = tool("ffmpeg");
const BRANCH = Bun.spawnSync(["git", "-C", root, "rev-parse", "--abbrev-ref", "HEAD"]).stdout.toString().trim();
type Backend = "cpu" | "vaapi" | "nvenc";

/** A web client that can direct-play nothing and decodes only 720p H.264 with stereo AAC: forces the worker. */
export const TIGHT = {
  platform: "web",
  os: "W3.10 tight",
  containers: [],
  hls: { native: false, mse: true },
  video: [{ codec: "h264", maxWidth: 1280, maxHeight: 720, profiles: ["Main", "High"], maxLevel: 41 }],
  audio: [{ codec: "aac", maxChannels: 2 }],
  network: "wifi",
};
const PROFILES = { ...REFERENCE, tight: TIGHT } as Record<ReferenceName | "tight", unknown>;
type ProfileName = keyof typeof PROFILES;

/** The segment URIs of a media playlist, in order. */
export const segments = (m3u8: string) => m3u8.split("\n").filter((l) => l && !l.startsWith("#"));

/** Where each segment starts in seconds, from the EXTINF durations (a copied video's segments are its GOPs, D19). */
export function starts(m3u8: string): number[] {
  const out: number[] = [];
  let at = 0;
  for (const m of m3u8.matchAll(/#EXTINF:([0-9.]+),/g)) {
    out.push(Math.round(at * 1000) / 1000);
    at += Number(m[1]);
  }
  return out;
}

const SEGMENT_S = 6;

/** Seconds between where a segment starts and where the playlist puts it (null when the probe has no start). */
export const drift = (p: Probe, startS: number) =>
  p.startS === undefined ? undefined : Math.round((p.startS - startS) * 10) / 10;

/** The segment a far seek asks for: 70 % in, never the first three. */
export const farIndex = (n: number) => Math.max(Math.min(3, n - 1), Math.floor(n * 0.7));

function workerIn(backend: Backend, image: string, logs: string[]) {
  const name = `catodi-${BRANCH}-worker-${backend}`;
  const node = `/dev/dri/${process.env.CATODI_RENDER_NODE ?? "renderD128"}`;
  const device = {
    cpu: [],
    vaapi: ["--device", node, "--group-add", existsSync(node) ? String(statSync(node).gid) : "988"],
    nvenc: ["--gpus", "all"],
  }[backend];
  const net = process.env.CATODI_E2E_NETWORK ?? `container:${hostname()}`;
  return (env: Record<string, string>) => {
    Bun.spawnSync(["docker", "rm", "-f", name], { stderr: "ignore", stdout: "ignore" });
    const keep = ["CATODI_SERVER", "CATODI_DATA", "CATODI_CACHE"] as const; // never the TMDB token
    const p = Bun.spawn(
      [
        "docker",
        "run",
        "--rm",
        "--name",
        name,
        "--network",
        net,
        "--cpuset-cpus",
        "0-7",
        "-v",
        `${env.CATODI_DATA}:${env.CATODI_DATA}`,
        "-v",
        `${MEDIA}:${MEDIA}:ro`,
        ...keep.flatMap((k) => ["-e", `${k}=${env[k]}`]),
        ...(backend === "vaapi" ? ["-e", `CATODI_RENDER_NODE=${node.split("/").at(-1)}`] : []),
        ...device,
        "--entrypoint",
        "timeout",
        image,
        "7200",
        "catodi-worker",
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    for (const s of [p.stdout, p.stderr]) void new Response(s as ReadableStream).text().then((t) => logs.push(t));
    return {
      kill: () => void Bun.spawnSync(["docker", "rm", "-f", name], { stderr: "ignore", stdout: "ignore" }),
      exited: p.exited,
    };
  };
}

/** Is the NVIDIA card idle (no compute or encode load)? Read through the worker image's runtime. */
function gpuIdle(image: string): string | null {
  const r = Bun.spawnSync([
    "docker",
    "run",
    "--rm",
    "--name",
    `catodi-${BRANCH}-smi`,
    "--gpus",
    "all",
    "--entrypoint",
    "nvidia-smi",
    image,
    "--query-gpu=utilization.gpu,utilization.encoder",
    "--format=csv,noheader,nounits",
  ]);
  const [gpu, enc] = r.stdout.toString().trim().split(",").map(Number);
  return gpu !== undefined && gpu < 10 && enc === 0 ? null : `busy: ${r.stdout.toString().trim()}`;
}

export type Probe = {
  video?: string;
  audio?: string;
  width?: number;
  height?: number;
  durationS?: number;
  /** Where the video starts on the file's timeline (a segment's first timestamp). */
  startS?: number;
  error?: string;
};

/** ffprobe over init + one segment. */
function probeBytes(bytes: Uint8Array, dir: string): Probe {
  const f = join(dir, `probe-${crypto.randomUUID()}`);
  writeFileSync(f, bytes);
  const p = probeUrl(f);
  rmSync(f, { force: true });
  return p;
}

/** ffprobe over a file or URL: the first video and audio codec, the size and the duration. */
function probeUrl(f: string): Probe {
  const r = Bun.spawnSync([
    FFPROBE,
    "-v",
    "error",
    "-show_entries",
    "stream=codec_type,codec_name,width,height,start_time:format=duration",
    "-of",
    "json",
    f,
  ]);
  if (r.exitCode !== 0) return { error: r.stderr.toString().slice(0, 300) };
  const j = JSON.parse(r.stdout.toString()) as {
    streams?: { codec_type: string; codec_name: string; width?: number; height?: number; start_time?: string }[];
    format?: { duration?: string };
  };
  const v = j.streams?.find((s) => s.codec_type === "video");
  const a = j.streams?.find((s) => s.codec_type === "audio");
  return {
    ...(v ? { video: v.codec_name, width: v.width, height: v.height } : {}),
    ...(a ? { audio: a.codec_name } : {}),
    ...(j.format?.duration ? { durationS: Math.round(Number(j.format.duration) * 10) / 10 } : {}),
    ...(v?.start_time ? { startS: Math.round(Number(v.start_time) * 10) / 10 } : {}),
  };
}

type Client = Stack & { token: string };

/** A second sign-in as Anna from another device (each client is its own device and session). */
async function signIn(s: Stack, platform: string): Promise<Client> {
  const r = await fetch(`${BASE}/api/v1/auth/password`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      name: "Anna",
      password: "a good password",
      device: { name: `W3.10 ${platform}`, platform, appVersion: "0.1.0" },
    }),
  });
  if (r.status !== 200) throw new Error(`sign-in ${platform}: ${r.status} ${await r.text()}`);
  // Web gets the session as a cookie (and must name its own Origin on writes); every other platform a token.
  const token = ((await r.json()) as { token?: string }).token;
  const cookie = r.headers
    .getSetCookie()
    .find((c) => c.startsWith("catodi_session="))
    ?.split(";")[0];
  const auth: Record<string, string> = token
    ? { authorization: `Bearer ${token}` }
    : { cookie: cookie ?? "", origin: BASE };
  const api = (path: string, init: RequestInit = {}) =>
    fetch(`${BASE}${path}`, { ...init, headers: { ...auth, "content-type": "application/json", ...init.headers } });
  return { ...s, api, token: token ?? "" };
}

/**
 * GET with retries on 503 (the origin answers it while a segment is not written yet), up to `ms`; heartbeats every
 * 10 s meanwhile like a player, or the server closes the session after 60 s without one.
 */
async function getBytes(url: string, ms: number, beat: () => Promise<unknown>) {
  const t0 = Date.now();
  let last = t0;
  for (;;) {
    if (Date.now() - last >= 10_000) [last] = [Date.now(), await beat()];
    const r = await fetch(url);
    if (r.status !== 503 || Date.now() - t0 > ms) {
      const body = new Uint8Array(await r.arrayBuffer());
      return { status: r.status, body, ms: Date.now() - t0, headers: r.headers };
    }
    await Bun.sleep(Number(r.headers.get("retry-after") ?? 1) * 1000);
  }
}

type Session = {
  id: string;
  mode: string;
  reasons: { code: string }[];
  url: string;
  startMs: number;
  durationMs: number | null;
  subtitles: { index: number; image: boolean; url: string | null; language: string | null }[];
};

export type Play = {
  mode: string;
  reasons: string[];
  createMs?: number;
  first?: { ms: number; probe: Probe };
  second?: { ms: number; probe: Probe };
  /** driftS: how far the far segment's first timestamp is from where the playlist puts it. */
  far?: { index: number; of: number; ms: number; probe: Probe; driftS?: number };
  /** The last segment, after the far one: a copy that ran out early never wrote it (W3.10). */
  last?: { index: number; ms: number; probe: Probe; driftS?: number };
  ok: boolean;
  error?: string;
  sessionId?: string;
};

/** Creates a session and plays it partially: two segments and a far seek, or a range at the start and far in. */
async function play(c: Client, input: Record<string, unknown>, dir: string, end = true): Promise<Play> {
  const t0 = Date.now();
  const res = await c.api("/api/v1/playback-sessions", { method: "POST", body: JSON.stringify(input) });
  if (!res.ok) {
    const e = (await res.json()) as { code: string; params?: { reasons?: { code: string }[] } };
    return { mode: e.code, reasons: e.params?.reasons?.map((r) => r.code) ?? [], ok: false, error: e.code };
  }
  const s = (await res.json()) as Session;
  const out: Play = {
    mode: s.mode,
    reasons: s.reasons.map((r) => r.code),
    createMs: Date.now() - t0,
    ok: false,
    sessionId: s.id,
  };
  try {
    const url = new URL(s.url, BASE).href;
    if (s.mode === "direct-play") {
      // As a player does: ffprobe reads the header by range (moov at the end included), ffmpeg seeks 70 % in.
      const t1 = Date.now();
      out.first = { ms: 0, probe: probeUrl(url) };
      out.first.ms = Date.now() - t1;
      const dur = (s.durationMs ?? 0) / 1000;
      const t2 = Date.now();
      const seek = Bun.spawnSync(
        [FFMPEG, "-v", "error", "-ss", String(Math.floor(dur * 0.7)), "-i", url, "-frames:v", "5", "-f", "null", "-"],
        { timeout: 60_000 },
      );
      out.far = {
        index: Math.floor(dur * 0.7),
        of: Math.floor(dur),
        ms: Date.now() - t2,
        probe: seek.exitCode === 0 ? {} : { error: seek.stderr.toString().slice(0, 300) || `exit ${seek.exitCode}` },
      };
      out.ok = !out.first.probe.error && !out.far.probe.error && Boolean(out.first.probe.video);
      return out;
    }
    const master = await (await fetch(url)).text();
    const mediaUrl = new URL(segments(master)[0] ?? "media.m3u8", url).href;
    const media = await (await fetch(mediaUrl)).text();
    const segs = segments(media);
    const at = starts(media);
    let init: Uint8Array | undefined;
    const seg = async (i: number) => {
      const beat = () =>
        c.api(`/api/v1/playback-sessions/${s.id}`, {
          method: "PATCH",
          body: JSON.stringify({ positionMs: Math.round((at[i] ?? 0) * 1000), paused: false, buffering: true }),
        });
      const r = await getBytes(new URL(segs[i] as string, mediaUrl).href, 180_000, beat);
      // init.mp4 once, after the first segment, as a player does (EXT-X-MAP never changes); a far seek's restart
      // rewrites the file, and reading it mid-write is not what a player sees.
      init ??= (await getBytes(new URL("init.mp4", mediaUrl).href, 30_000, beat)).body;
      if (r.status !== 200) return { ms: r.ms, probe: { error: `segment status ${r.status}` } };
      return { ms: r.ms, probe: probeBytes(new Uint8Array([...init, ...r.body]), dir) };
    };
    out.first = await seg(0);
    if (segs.length > 1) out.second = await seg(1);
    if (segs.length > 4) {
      const i = farIndex(segs.length);
      const r = await seg(i);
      out.far = { index: i, of: segs.length, ...r, driftS: drift(r.probe, at[i] ?? 0) };
      const n = segs.length - 1;
      const l = await seg(n);
      out.last = { index: n, ...l, driftS: drift(l.probe, at[n] ?? 0) };
    }
    const good = (p?: { probe: Probe }) => !p || (!p.probe.error && Boolean(p.probe.video));
    // Since D19 a copied stream's segments are the source's GOPs, so a far seek lands where the playlist says
    // (B-frame delay aside); a transcode cuts at its forced keyframes.
    const tolerance = s.mode === "direct-stream" ? 1 : SEGMENT_S;
    const onTime = [out.far, out.last].every((x) => Math.abs(x?.driftS ?? 0) <= tolerance);
    out.ok =
      Boolean(out.first.probe.video) &&
      good(out.first) &&
      good(out.second) &&
      good(out.far) &&
      good(out.last) &&
      onTime;
    // One heartbeat at the far position, so the report and play state see the session.
    await c.api(`/api/v1/playback-sessions/${s.id}`, {
      method: "PATCH",
      body: JSON.stringify({ positionMs: Math.round((at[out.far?.index ?? 0] ?? 0) * 1000), paused: false }),
    });
    return out;
  } catch (e) {
    out.error = String(e).slice(0, 300);
    return out;
  } finally {
    if (end) await c.api(`/api/v1/playback-sessions/${s.id}`, { method: "DELETE" });
  }
}

type FileRow = {
  id: string;
  path: string;
  item_id: string | null;
  duration_ms: number | null;
  probe_error: string | null;
  subs: { index: number; codec: string; language: string | null; external: boolean }[] | null;
};

async function files(s: Stack) {
  return (await s.sql`select f.id, f.path, f.item_id, f.duration_ms, f.probe_error,
      (select json_agg(json_build_object('index', ms.index, 'codec', ms.codec, 'language', ms.language,
        'external', ms.external_path is not null) order by ms.index)
       from media_stream ms where ms.file_id = f.id and ms.kind = 'subtitle') as subs
    from media_file f`) as FileRow[];
}

/** The copy of the item that holds this version, from the diagnosis (which lists every version of a copy). */
async function copyOf(c: Client, itemId: string, versionId: string): Promise<string | null> {
  const screen = (await (await c.api(`/api/v1/screens/player/${itemId}`)).json()) as { copies?: { id: string }[] };
  for (const cp of screen.copies ?? []) {
    const d = (await (
      await c.api("/api/v1/playback-diagnoses", {
        method: "POST",
        body: JSON.stringify({ itemId, copyId: cp.id, platform: "web" }),
      })
    ).json()) as { versions?: { versionId: string }[] };
    if (d.versions?.some((v) => v.versionId === versionId)) return cp.id;
  }
  return null;
}

async function mcp(token: string, name: string, args: Record<string, unknown>) {
  const r = await fetch(`${BASE}/mcp`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const j = (await r.json()) as { result?: { content?: { text: string }[]; isError?: boolean }; error?: unknown };
  const text = j.result?.content?.[0]?.text ?? JSON.stringify(j.error ?? j);
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { text };
  }
}

async function phase(backend: Backend, image: string, all: boolean, progress?: string) {
  const logs: string[] = [];
  const work = join(root, ".e2e-playback");
  mkdirSync(work, { recursive: true });
  const s = await boot(`pb_${backend}`, MEDIA, householdLibraries(), {
    dataIn: work,
    worker: workerIn(backend, image, logs),
  });
  const scratch = join(s.data, "probe");
  mkdirSync(scratch);
  const anna: Client = { ...s, token: s.session };
  try {
    const scan = await scanAll(s);
    // D19: the keyframe index of every file (queued after each probe), then the self-test again: the nightly run
    // hands the Dolby Vision cases a library file (W4.0), which the start-up one had none of.
    const keyframes = await indexed(s, 30 * 60_000);
    await selftestAgain(s, 20 * 60_000);
    const selftests = (await (await s.api("/api/v1/playback/selftests")).json()) as {
      items: { backend: string; device: string | null; cases: { id: string; outcome: string; expected: string }[] }[];
    };
    const workers = (await (await s.api("/api/v1/workers")).json()) as {
      workers: { capabilities: { backend: string; encode?: string[]; tonemap?: string[]; units?: number } }[];
    };
    const manifest = JSON.parse(await Bun.file(join(MEDIA, "manifest.json")).text()) as Manifest;
    const rows = new Map((await files(s)).map((f) => [f.path, f]));
    const seen = new Set<string>();
    const out = [];
    const only = process.env.CATODI_E2E_ONLY; // a comma-separated list of classes, to rerun a few
    for (const m of manifest.filter((x) => !only || only.split(",").includes(x.class))) {
      const f = rows.get(join(MEDIA, m.path));
      const t0 = Date.now();
      const entry: Record<string, unknown> = { class: m.class, path: m.path };
      out.push(entry);
      if (!f?.item_id) {
        entry.error = f ? (f.probe_error ?? "not placed") : "not scanned";
        continue;
      }
      const copyId = await copyOf(anna, f.item_id, f.id);
      if (!copyId) {
        entry.error = "no copy holds the version";
        continue;
      }
      // decide() for every reference device, through the diagnosis.
      const decisions: Record<string, string> = {};
      for (const [name, profile] of Object.entries(REFERENCE)) {
        const d = (await (
          await s.api("/api/v1/playback-diagnoses", {
            method: "POST",
            body: JSON.stringify({ itemId: f.item_id, copyId, deviceProfile: profile }),
          })
        ).json()) as { versions?: { versionId: string; mode: string; reasons: { code: string }[] }[] };
        const v = d.versions?.find((x) => x.versionId === f.id);
        decisions[name] = v ? [v.mode, ...v.reasons.map((r) => r.code)].join(" ") : "missing";
      }
      entry.decisions = decisions;
      // Play one file per class (all of them with --all).
      if (seen.has(m.class) && !all) continue;
      seen.add(m.class);
      const input = { itemId: f.item_id, copyId, versionId: f.id, subtitle: null };
      const plays: Partial<Record<ProfileName, Play>> = {};
      for (const name of (backend === "cpu" ? ["chrome", "c1", "tight"] : ["tight"]) as ProfileName[])
        plays[name] = await play(anna, { ...input, deviceProfile: PROFILES[name] }, scratch);
      entry.plays = plays;
      // Subtitles: an image track is burned in (one segment); text tracks are extracted to WebVTT for later sessions.
      const subs = f.subs ?? [];
      const image = subs.find((x) => /pgs|dvd_sub|dvb_sub/.test(x.codec));
      if (image) {
        const r = await play(
          anna,
          {
            ...input,
            subtitle: { lang: image.language, forced: false, hearingImpaired: false },
            deviceProfile: PROFILES.tight,
          },
          scratch,
        );
        entry.burnIn = { codec: image.codec, mode: r.mode, ok: r.ok, ms: r.first?.ms, error: r.error };
      }
      if (subs.some((x) => !/pgs|dvd_sub|dvb_sub/.test(x.codec))) {
        await idleJobs(s, 120_000);
        const r = await s.api("/api/v1/playback-sessions", {
          method: "POST",
          body: JSON.stringify({ ...input, deviceProfile: PROFILES.chrome }),
        });
        const sess = (await r.json()) as Session;
        const text = (sess.subtitles ?? []).filter((x) => !x.image);
        const vtt = [];
        for (const t of text) {
          const sub = subs.find((x) => x.index === t.index);
          let head = null;
          if (t.url) head = (await (await fetch(new URL(t.url, BASE))).text()).slice(0, 6);
          vtt.push({ index: t.index, codec: sub?.codec, external: sub?.external, url: Boolean(t.url), head });
        }
        entry.webvtt = vtt;
        if (sess.id) await s.api(`/api/v1/playback-sessions/${sess.id}`, { method: "DELETE" });
      }
      entry.seconds = Math.round((Date.now() - t0) / 1000);
      if (progress) appendFileSync(progress, `${JSON.stringify({ backend, ...entry })}\n`);
      for (const [name, p] of Object.entries(plays))
        console.log(`${backend} ${m.class} ${name}: ${p?.ok ? "ok" : `FAIL ${JSON.stringify(p)}`}`);
    }
    const extra = backend === "cpu" && !only ? await clients(s, rows, manifest, scratch) : undefined;
    return {
      backend,
      scan,
      keyframes,
      worker: workers.workers.map((w) => w.capabilities),
      selftests: selftests.items.map((w) => ({
        backend: w.backend,
        device: w.device,
        cases: Object.fromEntries(
          w.cases.map((c) => [c.id, `${c.outcome}${c.outcome === c.expected ? "" : `≠${c.expected}`}`]),
        ),
      })),
      files: out,
      ...extra,
    };
  } catch (e) {
    console.error(s.log.join("").slice(-4000), logs.join("").slice(-4000));
    throw e;
  } finally {
    await s.stop();
    rmSync(work, { recursive: true, force: true });
  }
}

/** Waits for the keyframe jobs; how many files got an index and how long it took. */
async function indexed(s: Stack, ms: number) {
  const t0 = Date.now();
  for (;;) {
    const [{ n }] = await s.sql`select count(*)::int as n from job
      where kind in ('transcode.keyframes', 'transcode.keyframes-scan') and state in ('queued', 'running')`;
    if (n === 0 || Date.now() - t0 > ms) break;
    await Bun.sleep(1000);
  }
  const [{ files, failed }] = await s.sql`select
      (select count(*)::int from playback_keyframes) as files,
      (select count(*)::int from job where kind in ('transcode.keyframes', 'transcode.keyframes-scan') and state = 'failed') as failed`;
  return { files, failed, seconds: Math.round((Date.now() - t0) / 1000) };
}

/** Runs the nightly self-test now (an admin's `run-now` on the scheduled job) and waits for its result. */
async function selftestAgain(s: Stack, ms: number) {
  const [nightly] = (await s.sql`select id from job
    where kind = 'workers.selftest-nightly' and state = 'queued' limit 1`) as { id: string }[];
  if (!nightly) return;
  const before = new Date();
  await s.api(`/api/v1/jobs/${nightly.id}/run-now`, { method: "POST" });
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const [{ n }] = await s.sql`select count(*)::int as n from worker_selftest where at > ${before}`;
    if (n > 0) return;
    await Bun.sleep(2000);
  }
}

async function idleJobs(s: Stack, ms: number) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const [{ n }] = await s.sql`select count(*)::int as n from job
      where state in ('queued', 'running') and kind <> 'transcode.live' and run_at <= now() + interval '5 seconds'`;
    if (n === 0) return;
    await Bun.sleep(250);
  }
}

/** Cross-language resume between two clients, and a forced failure per client read back through MCP. */
async function clients(s: Stack, rows: Map<string, FileRow>, manifest: Manifest, scratch: string) {
  const web = await signIn(s, "web");
  const tv = await signIn(s, "webos");
  // Resume: the web app plays one language copy to 40 %, the TV resumes the same item in the other language.
  const two = manifest.filter((m) => m.class === "copies-two-langs").map((m) => rows.get(join(MEDIA, m.path)));
  const item = two[0]?.item_id;
  let resume: Record<string, unknown> = { error: "no copies-two-langs item" };
  if (item) {
    const sr = await web.api(`/api/v1/screens/player/${item}`);
    if (!sr.ok) throw new Error(`player screen on a second device: ${sr.status} ${await sr.text()}`);
    const screen = (await sr.json()) as {
      copies: { id: string; audioLanguage: string | null }[];
    };
    // Italian first where there is one; the other client resumes in the other language.
    const a = screen.copies.find((c) => c.audioLanguage === "it") ?? screen.copies[0];
    const b = screen.copies.find((c) => c !== a);
    if (a && b) {
      const first = await play(web, { itemId: item, copyId: a.id, deviceProfile: REFERENCE.chrome }, scratch, false);
      const session = first.sessionId as string;
      const durationMs = (two[0]?.duration_ms ?? 0) as number;
      const at = Math.floor(durationMs * 0.4);
      await web.api(`/api/v1/playback-sessions/${session}`, {
        method: "PATCH",
        body: JSON.stringify({ positionMs: at, paused: true }),
      });
      await web.api(`/api/v1/playback-sessions/${session}`, { method: "DELETE" });
      const tvScreen = (await (await tv.api(`/api/v1/screens/player/${item}`)).json()) as {
        resume: { positionMs: number; startOver: boolean } | null;
        defaults: { copyId: string };
      };
      const pos = tvScreen.resume?.positionMs ?? 0;
      const second = await play(
        tv,
        { itemId: item, copyId: b.id, startMs: pos, deviceProfile: REFERENCE.c1 },
        scratch,
        false,
      );
      const r2 = (await (await tv.api(`/api/v1/playback-sessions`, { method: "GET" })).json()) as {
        items?: { id: string; positionMs?: number }[];
      };
      await tv.api(`/api/v1/playback-sessions/${second.sessionId}`, { method: "DELETE" });
      resume = {
        item,
        from: { copy: a.audioLanguage, positionMs: at, mode: first.mode },
        to: {
          copy: b.audioLanguage,
          resumeMs: pos,
          startOver: tvScreen.resume?.startOver,
          mode: second.mode,
          ok: second.ok,
        },
        openSessions: r2.items?.length,
      };
    } else resume = { error: `copies: ${screen.copies.map((c) => c.audioLanguage).join(",")}` };
  }

  // A forced failure per client: a player error on a session from each kind of client, then the reports via MCP.
  const agent = (await (
    await s.api("/api/v1/agent-tokens", {
      method: "POST",
      body: JSON.stringify({ name: "W3.10 run", scopes: ["admin.read"], expiresInDays: 30 }),
    })
  ).json()) as { token: string };
  const h264 = rows.get(join(MEDIA, manifest.find((m) => m.class === "movie-en-h264")?.path ?? ""));
  const failures = [];
  for (const [platform, ref] of [
    ["web", "chrome"],
    ["android", "androidPhone"],
    ["ios", "iphone"],
    ["webos", "c1"],
    ["tizen", "tizen"],
  ] as const) {
    const c = await signIn(s, platform);
    const sel = h264?.item_id ? await copyOf(c, h264.item_id, h264.id) : null;
    // The tight profile makes the worker run, so the report carries argv and stderr too.
    const p = await play(
      c,
      { itemId: h264?.item_id, copyId: sel, deviceProfile: { ...TIGHT, platform } },
      scratch,
      false,
    );
    await c.api(`/api/v1/playback-sessions/${p.sessionId}`, {
      method: "PATCH",
      body: JSON.stringify({
        positionMs: 6000,
        paused: false,
        events: [{ at: new Date().toISOString(), kind: "error", positionMs: 6000, detail: "e2e.forced" }],
        error: { code: "e2e.forced", message: `forced failure from the W3.10 run on ${ref}` },
      }),
    });
    const tap =
      platform === "webos"
        ? await (
            await c.api(`/api/v1/playback-sessions/${p.sessionId}/report`, {
              method: "POST",
              body: JSON.stringify({ note: "W3.10: forced, tapped on the TV" }),
            })
          ).json()
        : null;
    await Bun.sleep(Number(process.env.CATODI_E2E_CAPTURE_WAIT ?? 15_000)); // the capture needs two worker heartbeats
    await c.api(`/api/v1/playback-sessions/${p.sessionId}`, { method: "DELETE" });
    failures.push({ platform, profile: ref, sessionId: p.sessionId, mode: p.mode, tap });
  }
  await Bun.sleep(2000);
  const list = await mcp(agent.token, "playback_reports", { action: "list" });
  const items = (list.items ?? []) as { id: string; sessionId?: string; trigger?: string; state?: string }[];
  const reports = [];
  for (const f of failures) {
    const r = items.find((x) => JSON.stringify(x).includes(f.sessionId as string));
    const full = r ? await mcp(agent.token, "playback_reports", { action: "get", report: r.id }) : null;
    const text = JSON.stringify(full ?? {});
    reports.push({
      ...f,
      report: r?.id ?? null,
      state: r?.state,
      trigger: r?.trigger,
      hasArgv: text.includes("-i") && text.includes("ffmpeg"),
      hasPlayerError: text.includes("e2e.forced"),
      hasProfile: text.includes(`"platform":"${f.platform}"`),
      leaked: /ctk_[a-z]+_[A-Za-z0-9]{8}|\/s\/[A-Za-z0-9_-]{16,}/.test(text),
      bytes: text.length,
    });
  }
  const diagnose = await mcp(agent.token, "playback_diagnose", {
    item: h264?.item_id,
    platform: "webos",
    modelYear: 2021,
  });
  const sample = reports[0]?.report
    ? await mcp(agent.token, "playback_reports", { action: "get", report: reports[0].report })
    : null;
  return { resume, reports, sample, diagnose };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const image = args[args.indexOf("--image") + 1];
  if (process.env.CATODI_REAL_TMDB !== "1" || !existsSync(MEDIA) || !args.includes("--image") || !image) {
    console.log("skipped: set CATODI_REAL_TMDB=1, pass --image <catodi-worker image>, have the test library");
    process.exit(0);
  }
  const backends = (["cpu", "vaapi", "nvenc"] as const).filter((b) => args.includes(b));
  const results = [];
  const out = args.indexOf("--json");
  for (const b of backends.length ? backends : (["cpu"] as const)) {
    if (b === "nvenc") {
      const busy = gpuIdle(image);
      if (busy) {
        results.push({ backend: b, skipped: busy });
        continue;
      }
    }
    const t0 = Date.now();
    results.push({
      ...(await phase(b, image, args.includes("--all"), out > 0 ? `${args[out + 1]}.jsonl` : undefined)),
      seconds: Math.round((Date.now() - t0) / 1000),
    });
  }
  const json = JSON.stringify({ at: new Date().toISOString(), results }, null, 1);
  if (out > 0 && args[out + 1]) await Bun.write(args[out + 1] as string, json);
  else console.log(json);
}
