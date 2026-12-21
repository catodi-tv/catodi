// The TV budget run (roadmap W7.6, M5 exit "first card under 2 s on the C1"): tv-web's first card measured in
// Chromium with the CPU slowed as a C1 stand-in, against a real server on a generated test library (never real media).
// The server (apps/app/e2e/serve.ts) runs in this process with a same-host CPU worker and the fake TMDB behind a
// patched fetch; the TMDB image host answers real JPEGs at the asked width, so the browser decodes what a TV would.
// tv-web is served from its own origin (CORS and the preflights as from file:// on the TV), signed in by code, then
// launched RUNS times with the CPU throttled and the HTTP cache off; the median must stay under BUDGET_MS.
//
//   bun tools/e2e/tv-budget.ts [--c1-ms N]     (bun run e2e:tv-budget in tools/e2e; builds tv-web first)
//   PROFILE=<file.json>                        also save a DevTools trace of the key steps (home, browse)
//   KEEP=1                                     leave the server and the browser running until Ctrl-C
//   CDP=<port>                                 drive that browser (a GPU Chromium, tv-frames.ts) instead of a new one
//
// Why 10× slower than a high-end desktop: the C1 runs Chromium 79 on the α9 Gen 4's ARM cores, a 2021 TV SoC that is
// a low-end phone for JavaScript at best. Lighthouse's calibration table (docs/throttling.md, read 2026-11-25) gives
// 10× (range 5-20) from a high-end desktop to a low-end mobile, and 4× only to a mid-tier one (W2.9's number, too
// kind). CDP's CPU throttle is coarse (here "10×" slowed a JS loop by only 3.5-5×), so the run calibrates: it times a
// fixed loop (CALIBRATION) at full speed, then sets the CDP rate until that loop takes C1_LOOP_MS.
// The target is absolute, not "10× slower than whatever runs this": the CI runner is shared and about 3× slower than
// the desktop the 10× is measured from (loop 143 ms against 50 ms), so 10× of the runner was a CPU 30× below the
// desktop, far below the C1, and its first card (4.6 s) measured the runner, not tv-web. The noise is handled by
// medians (loop timings, launches) and by keeping the CDP rate that came closest, never just the last one tried.
// Once the C1 is reachable, time the same loop there over CDP (ares-inspect) and pass `--c1-ms <its ms>`.
//
// Needs agent-browser with Chromium, ffmpeg on PATH (or .local/tools) and the test Postgres. Exit 0 = within budget.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import type { FakeMovie, FakeShow } from "../fake-tmdb/index.ts";
import { cleanupOnSignal } from "./signals.ts";

export const BUDGET_MS = 2000;
/**
 * The CALIBRATION loop's time on the C1 stand-in: 10× the 50 ms (median, 43-66) it takes in Chromium on the reference
 * desktop (the agent box, Core Ultra 7 265K).
 */
export const C1_LOOP_MS = 500;
export const RUNS = 5;
/** Down presses through the browse grid: past four pages of 60 at six cards a row. */
export const DOWNS = 45;
/** Keydown to the frame after it, recorded in the page (rAF, then a task: the frame has been produced). */
export const KEY_TIMER =
  "(function(){if(!window.catodiKeys)document.addEventListener('keydown',function(){var t=performance.now();requestAnimationFrame(function(){setTimeout(function(){window.catodiKeys.push(Math.round(performance.now()-t))},0)})},true);window.catodiKeys=[];return true})()";
/** The JS the calibration runs, the same on any browser: allocation, string building and a sort. */
export const CALIBRATION =
  "(function(){var t=performance.now(),a=[];for(var i=0;i<1000000;i++)a.push({i:i,s:'x'+i});a.sort(function(x,y){return y.i-x.i});return Math.round(performance.now()-t)})()";

const WORDS = ["Amber", "Silent", "Paper", "Northern", "Glass", "Hollow", "Crimson", "Quiet", "Iron", "Velvet"];
const THINGS = ["Harbour", "Orbit", "Lanterns", "Hours", "Garden", "Ferry", "Signal", "Winter", "Bridge", "Static"];
const MOVIE_GENRES = [18, 80, 35, 878];

/**
 * The budget library: 300 German films (four genres, so home has full rows of 20 and browse pages on four times) and 12
 * English series (one with 24 episodes), with posters and backdrops the fake TMDB knows. IDs start at 900001 so
 * they never meet the fake's own titles. `files` are the media paths under the library root.
 */
export function budgetLibrary(movieCount = 300, showCount = 12) {
  const name = (i: number) => {
    const w = WORDS[i % 10] as string;
    const t = THINGS[Math.floor(i / 10) % 10] as string;
    return i < 100 ? `${w} ${t}` : `${w} ${t} ${Math.floor(i / 100) + 1}`;
  };
  const art = (kind: string, id: number) => [{ path: `/${kind}-${id}.jpg`, lang: null, w: 1000, h: 1500 }];
  const movies: FakeMovie[] = [];
  const shows: FakeShow[] = [];
  const files: string[] = [];
  for (let i = 0; i < movieCount; i++) {
    const id = 900001 + i;
    const title = name(i);
    const year = 1980 + (i % 45);
    movies.push({
      id,
      title,
      original: title,
      originalLanguage: "en",
      date: `${year}-05-01`,
      runtime: 90 + (i % 60),
      genres: [MOVIE_GENRES[i % 4] as number],
      popularity: 100 - (i % 100),
      imdb: null,
      text: { en: { name: title, overview: `${title}: a generated film for the TV budget run.` } },
      ratings: { DE: "12" },
      posters: art("poster", id),
      backdrops: art("backdrop", id).map((b) => ({ ...b, w: 1920, h: 1080 })),
      cast: [],
    });
    files.push(`filme-de/${title} (${year})/${title} (${year}).mp4`);
  }
  for (let i = 0; i < showCount; i++) {
    const id = 950001 + i;
    const title = `${name(99 - i)} Show`;
    const episodes = i === 0 ? 24 : 2;
    shows.push({
      id,
      name: title,
      original: title,
      originalLanguage: "en",
      date: `${2000 + i}-09-01`,
      genres: [i % 2 ? 35 : 10759],
      popularity: 50 - i,
      imdb: null,
      tvdb: null,
      text: { en: { name: title, overview: `${title}: a generated series.` } },
      ratings: { DE: "12" },
      posters: art("poster", id),
      backdrops: art("backdrop", id).map((b) => ({ ...b, w: 1920, h: 1080 })),
      cast: [],
      seasons: { 1: episodes },
    });
    for (let e = 1; e <= episodes; e++)
      files.push(`shows-en/${title}/Season 01/${title} - S01E${String(e).padStart(2, "0")}.mp4`);
  }
  return { movies, shows, files };
}

/** Width × height of a TMDB size key (`w342`), for the image the fake host answers: posters 2:3, the rest 16:9. */
export function imageSize(size: string, file: string): [number, number] {
  const w = Number(size.slice(1)) || 342;
  return [w, Math.round(file.startsWith("poster") || file.startsWith("season") ? w * 1.5 : (w * 9) / 16)];
}

export const p90 = (xs: number[]) =>
  [...xs].sort((a, b) => a - b)[Math.max(0, Math.ceil(xs.length * 0.9) - 1)] as number;
const spread = (xs: number[]) => `median ${median(xs)} ms, p90 ${p90(xs)} ms, max ${Math.max(...xs)} ms`;
export const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? (s[m] as number) : Math.round(((s[m - 1] as number) + (s[m] as number)) / 2);
};

if (import.meta.main) {
  const root = resolve(import.meta.dir, "../..");
  const arg = process.argv.indexOf("--c1-ms");
  const c1 = arg > 0 ? Number(process.argv[arg + 1]) : C1_LOOP_MS;
  if (!(c1 > 0)) throw new Error("--c1-ms takes the C1's CALIBRATION time in ms");
  const PATH = [resolve(root, ".local/tools"), resolve(root, "../../.local/tools"), process.env.PATH].join(delimiter);
  const ffmpeg = Bun.which("ffmpeg", { PATH });
  if (!ffmpeg) throw new Error("ffmpeg not found (PATH or .local/tools)");
  const tvDist = join(root, "apps/tv-web/dist/web");
  const build = Bun.spawnSync(["bun", "build.ts"], { cwd: join(root, "apps/tv-web"), stdout: "inherit" });
  if (build.exitCode !== 0) throw new Error("tv-web build failed");

  const work = mkdtempSync(join(tmpdir(), "catodi-tv-budget-"));
  const media = join(work, "media");
  const ff = (...args: string[]) => {
    const r = Bun.spawnSync([ffmpeg, "-nostdin", "-hide_banner", "-loglevel", "error", "-y", ...args]);
    if (r.exitCode !== 0) throw new Error(`ffmpeg ${args.at(-1)}: ${r.stderr.toString()}`);
  };

  // --- The library: one 2 s clip, remuxed per file with its own comment so no two files share bytes ---------------
  const lib = budgetLibrary();
  const clip = join(work, "clip.mp4");
  ff(
    ...[
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=320x180:rate=25",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:sample_rate=48000",
    ],
    ...["-t", "2", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", clip],
  );
  lib.files.forEach((f, i) => {
    mkdirSync(dirname(join(media, f)), { recursive: true });
    ff("-i", clip, "-c", "copy", "-metadata", `comment=budget-${i}`, join(media, f));
  });

  // --- Fakes: TMDB through fetch; its image host answers a real JPEG of the asked size, made once per size --------
  const { createFakeTmdb, FAKE_TMDB_TOKEN } = await import("../fake-tmdb/index.ts");
  const tmdb = createFakeTmdb({ movies: lib.movies, shows: lib.shows });
  const jpegs = new Map<string, Uint8Array>();
  const jpeg = async (size: string, file: string) => {
    const [w, h] = imageSize(size, file);
    const key = `${w}x${h}`;
    if (!jpegs.has(key)) {
      const out = join(work, `${key}.jpg`);
      ff("-f", "lavfi", "-i", `testsrc2=size=${key}`, "-frames:v", "1", "-q:v", "4", out);
      jpegs.set(key, new Uint8Array(await Bun.file(out).arrayBuffer()));
    }
    return new Response(jpegs.get(key), { headers: { "content-type": "image/jpeg" } });
  };
  const realFetch = globalThis.fetch;
  globalThis.fetch = Object.assign((input: string | URL | Request, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(String(input), init);
    const u = new URL(req.url);
    if (u.hostname === "image.tmdb.org") {
      const [, , , size = "w342", file = "x.jpg"] = u.pathname.split("/");
      return jpeg(size, file.replace(/^\//, ""));
    }
    return u.hostname === "api.themoviedb.org" ? tmdb.handle(req) : realFetch(req);
  }, realFetch) as typeof fetch;
  process.env.CATODI_TMDB_TOKEN = FAKE_TMDB_TOKEN;

  const { start } = await import("../../apps/app/e2e/serve.ts");
  const server = await start({ dist: tvDist, media, worker: true });
  const tv = Bun.serve({
    port: 0,
    async fetch(req) {
      const p = new URL(req.url).pathname;
      const file = Bun.file(join(tvDist, p === "/" ? "index.html" : p));
      return (await file.exists()) ? new Response(file) : new Response("", { status: 404 });
    },
  });
  const page = `http://127.0.0.1:${tv.port}/`;
  const session = `catodi-w7-6-tv-budget-${process.pid}`;
  const ab = async (...cmd: string[]) => {
    const p = Bun.spawn(["agent-browser", "--session", session, ...cmd], { stdout: "pipe", stderr: "pipe" });
    const [out, err, code] = await Promise.all([
      new Response(p.stdout).text(),
      new Response(p.stderr).text(),
      p.exited,
    ]);
    if (code !== 0) throw new Error(`agent-browser ${cmd.join(" ")}: ${err || out}`);
    return out.trim().replace(/^"|"$/g, "");
  };
  const until = async (what: string, js: string, ms = 30_000) => {
    for (const end = Date.now() + ms; ; await Bun.sleep(100)) {
      const v = await ab("eval", js);
      if (v && !["null", "false", "undefined", "0", ""].includes(v)) return v;
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    }
  };
  let token = "";
  const api = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const r = await realFetch(server.url + path, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${await r.text()}`);
    return (r.status === 204 ? undefined : await r.json()) as T;
  };

  let failed = false;
  let cdp: Awaited<ReturnType<typeof throttle>> | undefined;
  // Also on Ctrl-C or SIGTERM mid-run: without it the server's app_e2e_* schema stayed on the shared test database.
  const cleanup = cleanupOnSignal(async () => {
    cdp?.close();
    await ab("close").catch(() => "");
    tv.stop(true);
    await server.stop();
    rmSync(work, { recursive: true, force: true });
  });
  try {
    // 1. Anna sets the server up with both libraries; wait for the scans, matches and probes.
    const setup = await api<{ token: string }>("POST", "/api/v1/setup", {
      code: server.setupCode,
      name: "Anna",
      password: "a good password",
      language: "de",
      libraries: [
        { name: "Filme", language: "de", paths: ["filme-de"] },
        { name: "Shows", language: "en", paths: ["shows-en"] },
      ],
      device: { name: "Budget run", platform: "ios", appVersion: "0.0.1" },
    });
    token = setup.token;
    const total = lib.movies.length + lib.shows.length;
    for (const end = Date.now() + 300_000; ; await Bun.sleep(1000)) {
      const jobs = await api<{ items: { kind: string; state: string }[] }>("GET", "/api/v1/jobs?limit=500");
      const busy = jobs.items.some(
        (j) =>
          ["files.scan", "video.place", "catalog.refresh", "transcode.probe"].includes(j.kind) &&
          ["queued", "running"].includes(j.state),
      );
      let known = 0;
      for (let cursor: string | null = ""; cursor !== null; ) {
        const page: { items: unknown[]; nextCursor: string | null } = await api(
          "GET",
          `/api/v1/titles?limit=200${cursor ? `&cursor=${cursor}` : ""}`,
        );
        known += page.items.length;
        cursor = page.nextCursor;
      }
      if (!busy && known >= total) break;
      if (Date.now() > end) throw new Error(`the scans did not finish (${known} of ${total} titles)`);
    }
    // 2. Three resume points, so Continue watching (where home lands) has cards with stills.
    type Card = { id: string };
    const browse = await api<{ items: Card[] }>("GET", "/api/v1/screens/browse?kind=movie&lang=de,en");
    for (const c of browse.items.slice(0, 3)) {
      const t = await api<{ copies: { itemId: string; versions: { id: string }[] }[] }>(
        "GET",
        `/api/v1/screens/title/${c.id}`,
      );
      const copy = t.copies[0];
      if (copy)
        await api("PUT", `/api/v1/me/play-states/${copy.itemId}`, {
          positionMs: 1000,
          versionId: copy.versions[0]?.id,
        });
    }
    const home = await api<{ recent: unknown[]; genrePanels: { cards: unknown[] }[] }>("GET", "/api/v1/screens/home");
    const rows = [home.recent, ...home.genrePanels.map((p) => p.cards)].filter((r) => r.length);
    const cards = rows.reduce((n, r) => n + r.length, 0);
    console.log(
      `✓ library: ${lib.movies.length} films, ${lib.shows.length} series; home has ${rows.length} rows, ${cards} cards`,
    );

    // 3. The TV signs in by code, as on first start.
    if (process.env.CDP) await ab("connect", process.env.CDP);
    await ab("open", page);
    await ab("set", "viewport", "1920", "1080");
    await ab("eval", `localStorage.clear(); localStorage.setItem("catodi.server", ${JSON.stringify(server.url)})`);
    await ab("reload");
    const code = (await until("the code", `(document.querySelector("[data-code]") || {}).textContent`)).replace(
      /\D/g,
      "",
    );
    await api("POST", `/api/v1/device-codes/${code}/approve`, {});
    await until("the first card", "window.catodiFirstCard");

    // 4. Unthrottled once (and the calibration), then RUNS launches with the CPU slowed and no HTTP cache.
    const launch = async () => {
      await ab("reload");
      return Math.round(Number(await until("the first card", "window.catodiFirstCard")));
    };
    const fast = await launch();
    const calRuns = async () => {
      const r: number[] = [];
      for (let i = 0; i < 5; i++) r.push(Number(await ab("eval", CALIBRATION)));
      return median(r);
    };
    const calHere = await calRuns();
    cdp = await throttle(await ab("get", "cdp-url"), page);
    // The slowdown this machine needs to run like the C1; a machine already as slow runs at full speed.
    const target = c1 / calHere;
    let rate = Math.max(1, Math.round(target));
    let best = { rate: 1, ms: calHere };
    for (let i = 0; i < 6 && target > 1; i++) {
      await cdp.rate(rate);
      const ms = await calRuns();
      if (Math.abs(ms - c1) < Math.abs(best.ms - c1)) best = { rate, ms };
      const next = nextRate(rate, ms / calHere, target);
      if (next === rate) break;
      rate = next;
    }
    await cdp.rate(best.rate);
    const runs: number[] = [];
    for (let i = 0; i < RUNS; i++) runs.push(await launch());
    const m = median(runs);
    const calAfter = await calRuns(); // still throttled: shows whether the runner's speed moved during the launches
    const js = Bun.gzipSync(await Bun.file(join(tvDist, "main.js")).arrayBuffer()).length;
    console.log(
      `  calibration loop: ${calHere} ms here, ${best.ms} ms throttled at CDP rate ${best.rate} (${calAfter} ms after the launches; the C1 target is ${c1} ms, --c1-ms sets it)`,
    );
    console.log(`  main.js ${(js / 1024).toFixed(1)} KB gzipped; first card unthrottled ${fast} ms`);
    // 5. Still throttled: keys on home (the stage follows focus), then down the browse grid as it pages. One key per
    // frame, as a remote's key repeat sends them: a burst faster than the page draws only queues input ahead of the
    // render that brings the next page.
    const keys = async (list: string[]) => {
      await ab("eval", KEY_TIMER);
      for (let i = 0; i < list.length; i++) {
        await ab("press", list[i] as string);
        await until("the key's frame", `window.catodiKeys.length >= ${i + 1}`);
      }
      return JSON.parse(await ab("eval", "JSON.stringify(window.catodiKeys)")) as number[];
    };
    if (process.env.PROFILE) await ab("profiler", "start");
    const homeKeys = await keys(["ArrowDown", ...Array(8).fill("ArrowRight"), "ArrowDown", "ArrowDown", "ArrowDown"]);
    await ab("eval", `(document.querySelector('[data-key="menu/movies"]').click(), true)`);
    await until("the browse grid", `document.querySelectorAll(".lgrid .card, .grid .card").length > 0`);
    await ab("eval", `(document.querySelector(".lgrid .card, .grid .card").focus(), true)`);
    const browseKeys = await keys(Array(DOWNS).fill("ArrowDown"));
    if (process.env.PROFILE) await ab("profiler", "stop", resolve(process.env.PROFILE));
    // Where focus got to: the rows the window left out above, then the focused card among the mounted ones.
    const where = await ab(
      "eval",
      `(function(){var g=(document.querySelector(".lgrid")||document.querySelector(".grid")),c=g.querySelectorAll(".card"),s=g.firstElementChild,per=0;while(per<c.length&&c[per].offsetTop===c[0].offsetTop)per++;var rowH=c[per]?c[per].offsetTop-c[0].offsetTop:1;var above=s.classList.contains("spacer")?Math.round(s.offsetHeight/rowH):0;return [above*per+Array.prototype.indexOf.call(c,document.activeElement)+1,c.length].join(" ")})()`,
    );
    const [card, mounted] = where.split(" ").map(Number) as [number, number];
    const reached = card > 3 * 60; // into the fourth page: paging kept up with the keys
    console.log(`  home at C1 speed: ${homeKeys.length} keys, key to frame ${spread(homeKeys)}`);
    console.log(
      `  browse at C1 speed: ${DOWNS} downs to card ${card}, ${mounted} mounted; key to frame ${spread(browseKeys)}`,
    );
    console.log(
      `${m < BUDGET_MS ? "✓" : "✗"} first card at C1 speed: ${runs.join(", ")} ms, median ${m} ms (budget ${BUDGET_MS} ms)`,
    );
    if (!reached) console.error(`✗ browse: ${DOWNS} downs reached card ${card} only; paging fell behind`);
    failed = m >= BUDGET_MS || !reached;
  } catch (e) {
    failed = true;
    console.error(`✗ tv budget: ${(e as Error).message}`);
  } finally {
    if (process.env.KEEP) {
      console.log(`kept: tv-web ${page} (agent-browser --session ${session}), server ${server.url}; Ctrl-C ends`);
      process.exitCode = failed ? 1 : 0; // the run is over: Ctrl-C (signals.ts) ends with its result, not 130
      await new Promise((ok) => process.once("SIGINT", ok));
    }
    await cleanup();
  }
  process.exit(failed ? 1 : 0);
}

/**
 * The CDP rate to try next so a loop that ran `ratio` times slower at `rate` runs `target` times slower: unchanged
 * once within 15 %, else scaled by what is missing, between 1 and 100.
 */
export function nextRate(rate: number, ratio: number, target: number): number {
  if (Math.abs(ratio / target - 1) <= 0.15) return rate;
  return Math.min(100, Math.max(1, Math.round((rate * target) / Math.max(ratio, 0.1))));
}

/**
 * A CDP session on the page target with its HTTP cache off; `rate` sets the CPU throttle. Both last while the socket
 * is open, also across reloads.
 */
async function throttle(url: string, page: string) {
  const ws = new WebSocket(url);
  await new Promise((ok, fail) => {
    ws.onopen = ok;
    ws.onerror = fail;
  });
  let n = 0;
  const send = (method: string, params: object, sessionId?: string) =>
    new Promise<Record<string, unknown>>((ok, fail) => {
      const id = ++n;
      const on = (e: MessageEvent) => {
        const m = JSON.parse(String(e.data));
        if (m.id !== id) return;
        ws.removeEventListener("message", on);
        if (m.error) fail(new Error(JSON.stringify(m.error)));
        else ok(m.result);
      };
      ws.addEventListener("message", on);
      ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  const { targetInfos } = (await send("Target.getTargets", {})) as {
    targetInfos: { targetId: string; type: string; url: string }[];
  };
  const target = targetInfos.find((t) => t.type === "page" && t.url.startsWith(page));
  if (!target) throw new Error("no page target to throttle");
  const { sessionId } = (await send("Target.attachToTarget", { targetId: target.targetId, flatten: true })) as {
    sessionId: string;
  };
  await send("Network.enable", {}, sessionId);
  await send("Network.setCacheDisabled", { cacheDisabled: true }, sessionId);
  return {
    rate: (rate: number) => send("Emulation.setCPUThrottlingRate", { rate }, sessionId),
    close: () => ws.close(),
  };
}
