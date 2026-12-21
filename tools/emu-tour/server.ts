// The local Catodi the emulators tour against: the e2e server (apps/app/e2e/serve.ts) with a same-host CPU worker, the
// fake TMDB behind a patched fetch, and generated fixtures (never real media): two films and a series in English, the
// Godfather with two audio tracks and two subtitle tracks. Sets the server up with the account Anna, waits for the scans,
// then writes <state file> (url, name, password) and runs until killed. Not app code; the tour starts and stops it.
//
//   bun tools/emu-tour/server.ts <state.json>          (PORT, default 18097, on all interfaces: the emulator is 10.0.2.2)
//   EMU_TITLES=<n>                                     also n generated films and n/10 series (tv-budget's library),
//                                                      so Home has full rows to scroll (jank.ts)
//   DEMO_LIBRARY=<dir>                                 the public-domain demo library instead (demo/fetch.ts, usually
//                                                      .local/demo-library): real TMDB with .local/secrets/tmdb, but
//                                                      only the library's own images (demo/tmdb.ts)
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { start } from "../../apps/app/e2e/serve.ts";
import { budgetLibrary } from "../e2e/tv-budget.ts";
import { createArt } from "../fake-tmdb/art.ts";
import { createFakeTmdb, FAKE_TMDB_TOKEN, MOVIES, SHOWS } from "../fake-tmdb/index.ts";
import { fixtureArgs } from "../fixtures/generate.ts";
import { FILMS, SERIES } from "./demo/sources.ts";
import { demoFetch } from "./demo/tmdb.ts";

const root = resolve(import.meta.dir, "../..");
const PATH = [resolve(root, ".local/tools"), resolve(root, "../../.local/tools"), process.env.PATH].join(delimiter);
const ffmpeg = Bun.which("ffmpeg", { PATH });
if (!ffmpeg) throw new Error("no ffmpeg (.local/tools or PATH)");
const stateFile = resolve(process.argv[2] ?? "state.json");

const extra = Number(process.env.EMU_TITLES) || 0;
const lib = budgetLibrary(extra, Math.ceil(extra / 10));
const tmdb = createFakeTmdb({ movies: [...MOVIES, ...lib.movies], shows: [...SHOWS, ...lib.shows] });
const art = createArt(ffmpeg);
const realFetch = globalThis.fetch;
const demo = process.env.DEMO_LIBRARY ? resolve(process.env.DEMO_LIBRARY) : null;
if (demo) {
  globalThis.fetch = demoFetch(demo, realFetch);
  process.env.CATODI_TMDB_TOKEN = readFileSync(resolve(root, ".local/secrets/tmdb"), "utf8").trim();
} else
  globalThis.fetch = Object.assign((input: string | URL | Request, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(String(input), init);
    const host = new URL(req.url).hostname;
    if (host === "image.tmdb.org") return Promise.resolve(art.handle(req));
    return host === "api.themoviedb.org" ? tmdb.handle(req) : realFetch(req);
  }, realFetch) as typeof fetch;
if (!demo) process.env.CATODI_TMDB_TOKEN = FAKE_TMDB_TOKEN;

type Fixture = Parameters<typeof fixtureArgs>[0];
const fx = (path: string, seconds: number, audio = ["eng"], subs = [] as string[]): Fixture => ({
  path,
  video: "h264",
  seconds,
  audio: audio.map((lang) => ({ lang, codec: "aac" as const, channels: 2 as const, hz: 440 })),
  subs: subs.map((lang) => ({ lang, kind: "srt" as const })),
});
const FIXTURES = [
  // Long enough for a real resume point (60 s or more, under the 90 % that counts as watched) and for the tour's
  // inset passes, scrubber hold (to 50 %) and seeks before the end (tour.ts MATRIX_MS).
  fx("movies-en/The Matrix (1999)/The Matrix (1999).mp4", 300),
  fx("movies-en/The Godfather (1972)/The Godfather (1972).mkv", 90, ["eng", "ita"], ["eng", "ita"]),
  fx("movies-en/The Intouchables (2011)/The Intouchables (2011).mp4", 30),
  ...[1, 2, 3].map((e) => fx(`shows-en/Friends/Season 01/Friends - S01E0${e}.mp4`, e < 3 ? 120 : 30)),
];
const media = demo ? join(demo, "media") : mkdtempSync(join(tmpdir(), "catodi-emu-media-"));
for (const f of demo ? [] : FIXTURES) {
  const work = mkdtempSync(join(tmpdir(), "catodi-emu-work-"));
  mkdirSync(dirname(join(media, f.path)), { recursive: true });
  const run = Bun.spawnSync(
    [ffmpeg, "-nostdin", "-hide_banner", "-loglevel", "error", "-y", ...fixtureArgs(f, media, work)],
    {
      env: { ...process.env, PATH },
    },
  );
  rmSync(work, { recursive: true, force: true });
  if (run.exitCode !== 0) throw new Error(`ffmpeg failed for ${f.path}: ${run.stderr.toString()}`);
}
// The generated titles: The Matrix's clip (120 s: a resume point needs 60 s, STARTED_MS), remuxed per file with its own
// comment so no two files share bytes.
(demo ? [] : lib.files).forEach((f, i) => {
  const out = join(media, f.replace(/^filme-de\//, "movies-en/"));
  mkdirSync(dirname(out), { recursive: true });
  const src = join(media, FIXTURES[0]?.path as string);
  const args = ["-nostdin", "-loglevel", "error", "-y", "-i", src, "-c", "copy", "-metadata", `comment=emu-${i}`, out];
  const run = Bun.spawnSync([ffmpeg, ...args]);
  if (run.exitCode !== 0) throw new Error(`ffmpeg failed for ${f}: ${run.stderr.toString()}`);
});

process.env.PORT ??= "18097";
const server = await start({ dist: join(root, "apps/app/dist"), media, worker: true });
const name = "Anna";
const password = "a good password";
const json = async (method: string, path: string, body?: unknown, token?: string) => {
  const r = await fetch(server.url + path, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  // biome-ignore lint/suspicious/noExplicitAny: a throwaway harness reading a few fields
  return (await r.json()) as any;
};
const setup = await json("POST", "/api/v1/setup", {
  code: server.setupCode,
  name,
  password,
  language: "en",
  libraries: demo
    ? [
        { name: "Movies", language: "en", paths: ["movies"] },
        { name: "Shows", language: "en", paths: ["shows"] },
      ]
    : [
        { name: "Movies", language: "en", paths: ["movies-en"] },
        { name: "Shows", language: "en", paths: ["shows-en"] },
      ],
  device: { name: "emu-tour", platform: "other", appVersion: "0.0.1" },
});
const token = setup?.token as string | undefined;
if (!token) throw new Error(`setup failed: ${JSON.stringify(setup)}`);
for (const end = Date.now() + 180_000 + extra * 3000; ; await Bun.sleep(1000)) {
  const jobs = await json("GET", "/api/v1/jobs?limit=200", undefined, token);
  const busy = jobs.items.some(
    (j: { kind: string; state: string }) =>
      ["files.scan", "video.place", "catalog.refresh", "transcode.probe"].includes(j.kind) &&
      ["queued", "running"].includes(j.state),
  );
  const titles = await json("GET", "/api/v1/titles?limit=200", undefined, token);
  const want = demo ? FILMS.length + SERIES.length : Math.min(200, 4 + extra + lib.shows.length);
  if (titles.items.length >= want && !busy) break;
  if (Date.now() > end) throw new Error("the scans did not finish");
}
// With generated titles, eight resume points too, so Home has its Continue watching row (as tv-budget.ts does).
if (extra) {
  const browse = await json("GET", "/api/v1/screens/browse?kind=movie&lang=en", undefined, token);
  for (const c of browse.items.slice(0, 8)) {
    const copy = (await json("GET", `/api/v1/screens/title/${c.id}`, undefined, token)).copies?.[0];
    if (copy)
      await json(
        "PUT",
        `/api/v1/me/play-states/${copy.itemId}`,
        { positionMs: 70_000, versionId: copy.versions[0]?.id },
        token,
      ).catch(() => null); // 204: no body
  }
}
// database: the iOS tour reads the code a signed-out app shows from it (tools/ios-tour).
writeFileSync(
  stateFile,
  JSON.stringify({ url: server.url, port: new URL(server.url).port, name, password, database: server.database }),
);
console.log(`ready ${server.url}`); // SIGINT or SIGTERM stops it (serve.ts cleanupOnSignal)
