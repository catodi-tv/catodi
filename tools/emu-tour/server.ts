// The local Catodi the emulators tour against: the e2e server (apps/app/e2e/serve.ts) with a same-host CPU worker, the
// fake TMDB behind a patched fetch, and generated fixtures (never real media): two films and a series in English, the
// Godfather with two audio tracks and two subtitle tracks. Sets the server up with the account Anna, waits for the scans,
// then writes <state file> (url, name, password) and runs until killed. Not app code; the tour starts and stops it.
//
//   bun tools/emu-tour/server.ts <state.json>          (PORT, default 18097, on all interfaces: the emulator is 10.0.2.2)
//   EMU_TITLES=<n>                                     also n generated films and n/10 series (tv-budget's library),
//                                                      so Home has full rows to scroll (jank.ts)
//   EMU_EXTREME=1                                      also titles at the edges (extremes below): 30 seasons plus specials,
//                                                      a season of 300 episodes, very long names, a film with 12 audio
//                                                      and 20 subtitle languages, one without a poster, a series to
//                                                      request (30 seasons, one of 500 episodes), a long profile, a
//                                                      long list and an empty one (some seconds more).
//   EMU_DISCOVER=<host>                                also a request service that takes films and series, 40 invented
//                                                      titles around today with their IMDb ratings (fake-tmdb/lists.ts):
//                                                      Discover's rows, filters and request buttons fill. <host>
//                                                      is this machine as the app sees it, for the posters
//                                                      (10.0.2.2 in the emulator, 127.0.0.1 in a browser here)
//   DEMO_LIBRARY=<dir>                                 the public-domain demo library instead (demo/fetch.ts, usually
//                                                      .local/demo-library): real TMDB with .local/secrets/tmdb, but
//                                                      only the library's own images (demo/tmdb.ts)
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { start } from "../../apps/app/e2e/serve.ts";
import { createFakeService } from "../../protocols/request/fake.ts";
import { serveCrp } from "../../protocols/request/http.ts";
import { budgetLibrary } from "../e2e/tv-budget.ts";
import { createArt } from "../fake-tmdb/art.ts";
import {
  createFakeTmdb,
  FAKE_TMDB_TOKEN,
  type FakeMovie,
  type FakeShow,
  inventedTitles,
  MOVIES,
  ratingsFile,
  SHOWS,
} from "../fake-tmdb/index.ts";
import { fixtureArgs } from "../fixtures/generate.ts";
import { FILMS, SERIES } from "./demo/sources.ts";
import { demoFetch } from "./demo/tmdb.ts";

const root = resolve(import.meta.dir, "../..");
const PATH = [resolve(root, ".local/tools"), resolve(root, "../../.local/tools"), process.env.PATH].join(delimiter);
const ffmpeg = Bun.which("ffmpeg", { PATH });
if (!ffmpeg) throw new Error("no ffmpeg (.local/tools or PATH)");
const stateFile = resolve(process.argv[2] ?? "state.json");

type Fixture = Parameters<typeof fixtureArgs>[0];
const fx = (path: string, seconds: number, audio = ["eng"], subs = [] as string[]): Fixture => ({
  path,
  video: "h264",
  seconds,
  audio: audio.map((lang) => ({ lang, codec: "aac" as const, channels: 2 as const, hz: 440 })),
  subs: subs.map((lang) => ({ lang, kind: "srt" as const })),
});
const extra = Number(process.env.EMU_TITLES) || 0;
const lib = budgetLibrary(extra, Math.ceil(extra / 10));
const extremes = process.env.EMU_EXTREME ? extremeTitles() : null;
const invented = process.env.EMU_DISCOVER
  ? inventedTitles(new Date().toISOString().slice(0, 10))
  : { movies: [], shows: [] };
const tmdb = createFakeTmdb({
  movies: [...MOVIES, ...lib.movies, ...(extremes?.movies ?? []), ...invented.movies],
  shows: [...SHOWS, ...lib.shows, ...(extremes?.shows ?? []), ...invented.shows],
});
const art = createArt(ffmpeg);
const realFetch = globalThis.fetch;
// The app loads posters of titles beyond the library straight from TMDB's image host: here a port of this process.
const tmdbBase = process.env.EMU_DISCOVER
  ? `http://${process.env.EMU_DISCOVER}:${Bun.serve({ port: 0, fetch: (req) => art.handle(req) }).port}`
  : "";
if (tmdbBase) process.env.CATODI_TMDB_BASE = tmdbBase;
const demo = process.env.DEMO_LIBRARY ? resolve(process.env.DEMO_LIBRARY) : null;
if (demo) {
  globalThis.fetch = demoFetch(demo, realFetch);
  process.env.CATODI_TMDB_TOKEN = readFileSync(resolve(root, ".local/secrets/tmdb"), "utf8").trim();
} else
  globalThis.fetch = Object.assign((input: string | URL | Request, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(String(input), init);
    const host = new URL(req.url).hostname;
    if (host === "image.tmdb.org" || (tmdbBase && req.url.startsWith(`${tmdbBase}/t/p/`)))
      return Promise.resolve(art.handle(req));
    if (host === "datasets.imdbws.com") return Promise.resolve(new Response(gzipSync(ratingsFile(invented))));
    return host === "api.themoviedb.org" || (tmdbBase && req.url.startsWith(tmdbBase))
      ? tmdb.handle(req)
      : realFetch(req);
  }, realFetch) as typeof fetch;
if (!demo) process.env.CATODI_TMDB_TOKEN = FAKE_TMDB_TOKEN;

const FIXTURES = [
  // Long enough for a real resume point (60 s or more, under the 90 % that counts as watched) and for the tour's
  // inset passes, scrubber hold (to 50 %) and seeks before the end (tour.ts MATRIX_MS).
  fx("movies-en/The Matrix (1999)/The Matrix (1999).mp4", 300),
  fx("movies-en/The Godfather (1972)/The Godfather (1972).mkv", 90, ["eng", "ita"], ["eng", "ita"]),
  fx("movies-en/The Intouchables (2011)/The Intouchables (2011).mp4", 30),
  ...[1, 2, 3].map((e) => fx(`shows-en/Friends/Season 01/Friends - S01E0${e}.mp4`, e < 3 ? 120 : 30)),
  ...(extremes?.fixtures ?? []),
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

// The extremes' episodes: one small clip, copied with a `free` box (players skip it) that numbers it, so no two files
// share bytes and hundreds take a second.
if (extremes && !demo) {
  const clip = readFileSync(join(media, extremes.fixtures[0]?.path as string));
  extremes.files.forEach((f, i) => {
    const free = Buffer.from(`\0\0\0\x10free${String(i).padStart(8, "0")}`, "latin1");
    mkdirSync(dirname(join(media, f)), { recursive: true });
    writeFileSync(join(media, f), Buffer.concat([clip, free]));
  });
}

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
const added = extremes && !demo ? extremes.titles : 0;
let refreshed = !added;
for (const end = Date.now() + 180_000 + (extra + added * 60) * 3000; ; await Bun.sleep(1000)) {
  // By state: hundreds of finished jobs would push a running scan off the list.
  const running = await json("GET", "/api/v1/jobs?state=running", undefined, token);
  const queued = await json("GET", "/api/v1/jobs?state=queued", undefined, token);
  const busy = [...running.items, ...queued.items].some((j: { kind: string }) =>
    ["files.scan", "video.place", "catalog.refresh", "transcode.probe"].includes(j.kind),
  );
  const titles = await json("GET", "/api/v1/titles?limit=200", undefined, token);
  const want = demo ? FILMS.length + SERIES.length : Math.min(200, 4 + extra + lib.shows.length + added);
  if (titles.items.length >= want && !busy) {
    if (refreshed) break;
    // A title is refreshed when its first file is placed: seasons placed after that have no names or stills yet.
    refreshed = true;
    for (const x of titles.items) await json("POST", `/api/v1/titles/${x.id}/refresh`, undefined, token);
    continue;
  }
  if (Date.now() > end) throw new Error("the scans did not finish");
}
if (process.env.EMU_DISCOVER && !demo) {
  const key = "emu-tour-requests-not-a-secret";
  const catalogue = Object.fromEntries([
    ...invented.movies.map((m) => [`tmdb:movie:${m.id}`, { name: m.title, year: Number(m.date.slice(0, 4)) }]),
    ...invented.shows.map((s) => [`tmdb:tv:${s.id}`, { name: s.name, year: Number(s.date.slice(0, 4)), seasons: [1] }]),
  ]);
  const { service } = createFakeService({ kinds: ["movie", "series"], catalogue });
  const crp = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: serveCrp({ token: key, service }) });
  for (const kind of ["movie", "series"]) {
    const url = `http://127.0.0.1:${crp.port}`;
    const target = await json("POST", "/api/v1/request-targets", { name: kind, kind, language: null, url }, token);
    const stored = await fetch(`${server.url}/api/v1/request-targets/${target.id}/secret`, {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ value: key }),
    });
    if (!stored.ok) throw new Error(`no request target for ${kind}: ${await stored.text()}`);
  }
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
if (added) {
  await json("POST", "/api/v1/profiles", { name: "Maximiliane-Charlotte-Philomen" }, token); // 30, the most
  const long = "Films for a very long winter weekend with the grandparents!"; // 60, the most
  const list = await json("POST", "/api/v1/me/lists", { kind: "playlist", name: long }, token);
  await json("POST", "/api/v1/me/lists", { kind: "playlist", name: "Empty" }, token);
  const movies = await json("GET", "/api/v1/screens/browse?kind=movie&lang=en", undefined, token);
  for (const m of movies.items) {
    const copy = (await json("GET", `/api/v1/screens/title/${m.id}`, undefined, token)).copies?.[0];
    if (copy) await json("POST", `/api/v1/me/lists/${list.id}/entries`, { ref: copy.itemId }, token);
  }
}
// database: the iOS tour reads the code a signed-out app shows from it.
writeFileSync(
  stateFile,
  JSON.stringify({ url: server.url, port: new URL(server.url).port, name, password, database: server.database }),
);
console.log(`ready ${server.url}`); // SIGINT or SIGTERM stops it (serve.ts cleanupOnSignal)

/** The titles at the edges (EMU_EXTREME): invented names only. `fixtures` go through ffmpeg, `files` are copies. */
function extremeTitles() {
  const overview = "A generated title for the edges of the layout. ".repeat(12).trim();
  const long = // 120 characters
    "The Extraordinarily Long and Winding Chronicles of the Lighthouse Keeper Who Counted Every Single Wave Until Winter Came";
  const word = "Lanternkeeperharbourmastersignalwinterbridgegardenferryorbit"; // 60 letters, one word
  const art = (kind: string, id: number, w: number, h: number) => [{ path: `/${kind}-${id}.jpg`, lang: null, w, h }];
  const base = (id: number, name: string, poster = true) => ({
    id,
    original: name,
    originalLanguage: "en",
    date: "1990-05-01",
    popularity: 10,
    imdb: null,
    text: { en: { name, overview } },
    ratings: { US: "R", DE: "16" },
    posters: poster ? art("poster", id, 1000, 1500) : [],
    backdrops: poster ? art("backdrop", id, 1920, 1080) : [],
    cast: Array.from({ length: 30 }, (_, i) => ({
      id: 960100 + i,
      name: i ? `Person Number ${i}` : "Wilhelmina-Alexandrina von Hohenstetten-Brandenfels the Younger",
      character: i ? `Role ${i}` : "The Second Assistant to the Deputy Lighthouse Keeper (voice)",
    })),
  });
  const film = (id: number, title: string, poster = true): FakeMovie => ({
    ...base(id, title, poster),
    title,
    runtime: 754,
    genres: [18, 80, 35, 878],
    collection: { id: 960050, name: "The Complete and Unabridged Lighthouse Keeper Chronicles Collection" },
  });
  const show = (id: number, name: string, seasons: Record<number, number>, episodeNames = {}): FakeShow => ({
    ...base(id, name),
    name,
    tvdb: null,
    genres: [16, 35, 10759],
    seasons,
    episodeNames,
  });
  const thirty = (n: number) => Object.fromEntries(Array.from({ length: 30 }, (_, i) => [i + 1, n]));
  const longNames = Object.fromEntries(
    Array.from({ length: 30 }, (_, i) => [`${i + 1}x1`, `${long.slice(0, 90)}, Part ${i + 1}`]),
  );
  const movies = [
    film(960001, long),
    film(960002, word),
    film(960003, "Tower of Tongues"),
    film(960004, "Film Without a Poster", false),
  ];
  const owned = [
    show(960011, "Thirty Winters", { 0: 3, ...thirty(4) }, { en: longNames }),
    show(960012, "Daily Harbour", { 1: 300 }),
  ];
  const wanted = show(960013, "Endless Ferry", { 0: 12, ...thirty(20), 30: 500 });
  const path = (m: FakeMovie, ext: string) => `movies-en/${m.title} (1990)/${m.title} (1990).${ext}`;
  const [a, b, tongues, bare] = movies as [FakeMovie, FakeMovie, FakeMovie, FakeMovie];
  const audio = ["eng", "ger", "ita", "fre", "spa", "por", "pol", "tur", "jpn", "kor", "rus", "ukr"];
  const subs = [...audio, "dut", "swe", "nor", "dan", "fin", "cze", "hun", "gre"];
  return {
    movies,
    shows: [...owned, wanted],
    titles: movies.length + owned.length,
    fixtures: [fx(path(a, "mp4"), 4), fx(path(tongues, "mkv"), 90, audio, subs)],
    files: [
      path(b, "mp4"),
      path(bare, "mp4"),
      ...owned.flatMap((s) =>
        Object.entries(s.seasons).flatMap(([n, count]) =>
          Array.from({ length: count }, (_, i) => {
            const [se, ep] = [n.padStart(2, "0"), String(i + 1).padStart(2, "0")];
            return `shows-en/${s.name}/Season ${se}/${s.name} - S${se}E${ep}.mp4`;
          }),
        ),
      ),
    ],
  };
}
