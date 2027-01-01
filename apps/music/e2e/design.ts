// The Music app's design run: a throwaway Catodi Music server (servers/music buildApp) on a fresh
// Postgres schema with the generated fixture library (never real media), the app's web export on the same origin,
// then every route at 390 and 1440 beside its board, the Paper and Contrast themes, axe and sideways scrolling.
// Not app code: the app never imports the server; the server and fixtures load through a variable.
//
//   bun e2e/design.ts <out dir>          (after `bun run export:web`; DIST=… for another export)
//   TEST_DATABASE_URL=…                   another Postgres (default: the shared test one)
//   KEEP=1                                keep serving after the shots (prints the URL), until Ctrl-C
//
// Writes route-<name>-<width>.png, board-<Board>-<width>.png and findings.md. Exits 1 when a route did not render
// or axe reports a violation. Needs agent-browser with Chromium and ffmpeg on PATH (.local/tools in the agent container).
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";

const root = resolve(import.meta.dir, "../../..");
const load = (path: string) => import(join(root, path));
process.env.PATH = [resolve(root, ".local/tools"), resolve(root, "../../.local/tools"), process.env.PATH].join(
  delimiter,
);

const out = resolve(process.argv[2] ?? join(tmpdir(), "catodi-music-design"));
mkdirSync(out, { recursive: true });
const dist = process.env.DIST ?? join(root, "apps/music/dist");
if (!existsSync(join(dist, "index.html"))) throw new Error(`no web export at ${dist}: bun run export:web first`);

// --- server ---------------------------------------------------------------------------------------------------------
const data = mkdtempSync(join(tmpdir(), "catodi-music-design-"));
const media = join(data, "media");
const { copyFixtures, library } = await load("products/music/scan/fixtures.ts");
copyFixtures(join(media, "music"));
const DB = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
const schema = `music_design_${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
const pg = new Bun.SQL(DB, { max: 1 });
await pg.unsafe(`CREATE SCHEMA "${schema}"`);
const lines: string[] = [];
const { buildApp } = await load("servers/music/app.ts");
const { createLogger } = await load("core/kernel/index.ts");
const { notePeer } = await load("core/identity/index.ts");
const built = await buildApp({
  env: { CATODI_DATA: data, CATODI_MEDIA: media, DATABASE_URL: `${DB}?search_path=${schema}` },
  log: createLogger("warn", (l: string) => {
    lines.push(l);
    // A 500 leaves its stack on stderr, not only in memory (an unexplained tour 500 left no trace).
    if (l.includes(`"level":"error"`)) console.error(l);
  }),
});
const app = built.app as { fetch: (req: Request) => Response | Promise<Response> };

// Boards: the Music screens with the shared stylesheet (as tools/screenshots.ts serves Catodi's).
const design = join(root, "docs/design");
const boardFile = (rest: string) =>
  rest === "support.js"
    ? join(root, "tools/screenshots-board.js")
    : rest.startsWith("ds/catodi/")
      ? join(design, "catodi/system", rest.slice("ds/catodi/".length))
      : rest === "placeholder-art.css"
        ? join(design, "catodi/system/components/placeholder-art.css")
        : /^[A-Za-z0-9]+\.dc\.html$/.test(rest)
          ? join(design, "catodi-music/screens", rest)
          : null;

const server = Bun.serve({
  port: Number(process.env.PORT ?? 0),
  async fetch(req, srv) {
    const { pathname } = new URL(req.url);
    if (pathname.startsWith("/__board/")) {
      const f = boardFile(pathname.slice("/__board/".length));
      return f && existsSync(f) ? new Response(Bun.file(f)) : new Response("not found", { status: 404 });
    }
    if (/^\/(api|mcp|s)(\/|$)/.test(pathname)) {
      notePeer(req, srv.requestIP(req)?.address);
      return app.fetch(req);
    }
    const file = Bun.file(join(dist, pathname));
    return pathname !== "/" && (await file.exists())
      ? new Response(file)
      : new Response(Bun.file(join(dist, "index.html")), { headers: { "content-type": "text/html" } });
  },
});
const url = `http://127.0.0.1:${server.port}`;
const stop = async () => {
  server.stop(true);
  await built.close();
  await pg.unsafe(`DROP SCHEMA "${schema}" CASCADE`);
  await pg.close();
  rmSync(data, { recursive: true, force: true });
};

// --- setup, scan, listens ---------------------------------------------------------------------------------------------
const NAME = "Anna";
const PASSWORD = "a good password";
let token = "";
const api = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(url + path, {
    method,
    headers: {
      "content-type": "application/json",
      origin: url,
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  // biome-ignore lint/suspicious/noExplicitAny: answers are read field by field
  return { status: res.status, json: (text.startsWith("{") ? JSON.parse(text) : {}) as any };
};
const code = lines.join("\n").match(/\/setup#code=([0-9a-z]{8})/)?.[1] ?? "";
const setup = await api("POST", "/api/v1/setup", {
  code,
  name: NAME,
  password: PASSWORD,
  language: "de",
  libraries: [{ name: "Musik", language: null, paths: [join(media, "music")] }],
  device: { name: "design run", platform: "ios", appVersion: "0.0.1" },
});
if (setup.status !== 200) throw new Error(`setup: ${setup.status} ${JSON.stringify(setup.json)}`);
token = setup.json.token;
if (!token) throw new Error("setup gave no token");
for (let i = 0; i < 150; i++) {
  if ((await api("GET", "/api/v1/tracks?limit=200")).json.items?.length === library.length) break;
  await Bun.sleep(200);
}
// The fixtures are 2 s tones; a listen counts from 30 s (ListenBrainz' rule), so give them song lengths in this
// throwaway schema, then listen to 14 of them so the day's mixes appear.
const db = new Bun.SQL(`${DB}?search_path=${schema}`, { max: 1 });
await db.unsafe(`update "${schema}".track set duration_ms = 180000 + (abs(hashtext(id)) % 120000)`);
await db.close();
const tracks = (await api("GET", "/api/v1/tracks?limit=200&sort=album")).json.items as { id: string }[];
for (let i = 0; i < 14; i++) {
  const tr = tracks[i % tracks.length] as { id: string };
  await api("PUT", `/api/v1/music/plays/design${String(i).padStart(4, "0")}`, {
    trackId: tr.id,
    startedAt: new Date(Date.now() - (20 - i) * 3_600_000).toISOString(),
    playedMs: 170_000,
    completed: true,
    context: null,
  });
}
const albums = (await api("GET", "/api/v1/albums?sort=year&order=desc")).json.items as {
  id: string;
  title: string;
  artists: { artistId: string }[];
}[];
const album = albums.find((a) => a.title === "The Long Room") ?? (albums[0] as (typeof albums)[number]);
const artistId = album.artists[0]?.artistId ?? "";
const mixes = (await api("GET", "/api/v1/me/mixes")).json.items as { id: string }[];
const playlist = await api("POST", "/api/v1/me/playlists", {
  name: "Sonntagmorgen",
  items: tracks.slice(0, 6).map((tr, i) => ({ id: `design-pl-${i}`, trackId: tr.id })),
});
if (playlist.status !== 201) throw new Error(`playlist: ${playlist.status} ${JSON.stringify(playlist.json)}`);
console.log(`server ${url}: ${tracks.length} tracks, ${albums.length} albums, ${mixes.length} mixes`);

// --- browser ------------------------------------------------------------------------------------------------------
const findings: string[] = [];
const session = `catodi-music-design-${process.pid}`;
async function ab(...cmd: string[]): Promise<string> {
  const p = Bun.spawn(["agent-browser", "--session", session, ...cmd], { stdout: "pipe", stderr: "pipe" });
  const [text, err, exit] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  if (exit !== 0) throw new Error(`agent-browser ${cmd.join(" ")}: ${err.trim() || text.trim()}`);
  return text.trim();
}
const js = async (code: string) => JSON.parse((await ab("eval", code)) || "null");

// One screen, one answer (the stagger sweep): on every page load, the rects of what a page names in `__watch` are
// kept each frame for 4 s, so a check compares the first paint with the settled page.
const sampler = join(out, "stagger-init.js");
writeFileSync(
  sampler,
  `(() => {
  const frames = []; window.__frames = frames; const t0 = performance.now();
  // Only what the person can see: under the session cover (the Stack renders beneath it) nothing counts.
  const r = (e) => { if (!e) return null; const b = e.getBoundingClientRect(); const top = document.elementFromPoint(b.x + b.width / 2, b.y + Math.min(b.height / 2, 10)); if (!top || !e.contains(top)) return null; return [Math.round(b.x), Math.round(b.y), Math.round(b.height)]; };
  const pick = () => {
    const hs = [...document.querySelectorAll('[role="heading"]')];
    const c = document.querySelector('[role="complementary"]');
    const qh = c?.querySelector('[role="heading"]');
    return {
      artist: hs.find((h) => h.getAttribute('aria-level') === '1') && location.pathname.startsWith('/artist/')
        ? [hs.find((h) => h.getAttribute('aria-level') === '1'), hs.find((h) => h.textContent === 'Beliebt'),
           hs.find((h) => h.textContent === 'Diskografie')].map(r) : null,
      texts: hs.map((h) => h.textContent).join('|'),
      queue: c ? [c, qh?.parentElement, qh].map(r) : null,
    };
  };
  const tick = () => { frames.push(pick()); if (performance.now() - t0 < 4000) requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
})();`,
);
/** How far the named elements moved between the first frame that showed them and the last one. */
async function moved(part: "artist" | "queue") {
  const frames = ((await js("window.__frames")) as Record<string, ([number, number, number] | null)[] | null>[])
    .map((f) => f[part])
    .filter((x): x is ([number, number, number] | null)[] => !!x?.[0]);
  const [first, last] = [frames[0], frames.at(-1)];
  if (!first || !last) return null;
  let max = 0;
  first.forEach((a, i) => {
    const b = last[i];
    if (a && b) for (let j = 0; j < 3; j++) max = Math.max(max, Math.abs((a[j] ?? 0) - (b[j] ?? 0)));
  });
  const all = (await js("window.__frames")) as { texts: string }[];
  const texts = [...new Set(all.map((f) => f.texts))].join(" / ");
  return { max, first: JSON.stringify(first), last: JSON.stringify(last), texts };
}

async function shot(name: string, width: number, height = width < 768 ? 844 : 900) {
  await ab("set", "viewport", String(width), String(height));
  await ab("wait", "700");
  const file = `route-${name}-${width}.png`;
  await ab("screenshot", join(out, file));
  const a11y = JSON.parse((await ab("a11y", "--json")) || "{}");
  for (const v of a11y?.data?.violations ?? [])
    findings.push(`${file}: axe ${v.id} (${v.impact}) on ${v.nodeCount ?? v.nodes?.length ?? "?"} nodes`);
  const sideways = Number(await ab("eval", "document.documentElement.scrollWidth - innerWidth")) || 0;
  if (sideways > 0) findings.push(`${file}: scrolls sideways by ${sideways} px`);
  const h1 = await js(`document.querySelectorAll('[role="heading"][aria-level="1"], h1').length`);
  if (!h1 && name !== "playing-empty") findings.push(`${file}: no h1`);
}

async function board(name: string, width: number, height: number) {
  await ab("set", "viewport", String(width), String(height));
  await ab("open", `${url}/__board/${name}.dc.html`);
  await ab("wait", "800");
  await ab("screenshot", join(out, `board-${name}-${width}.png`));
}

let failed = false;
try {
  await ab("--init-script", sampler, "open", `${url}/sign-in`);
  await ab("set", "viewport", "1440", "900");
  await ab("wait", "--text", "Catodi Music", "--timeout", "15000");
  await ab("find", "role", "textbox", "fill", NAME, "--name", "Name");
  await ab("find", "role", "textbox", "fill", PASSWORD, "--name", "Password");
  await ab("find", "role", "button", "click", "--name", "Sign in");
  await ab("wait", "--text", "Weiterhören", "--timeout", "15000");

  const routes: [string, string][] = [
    ["home", "/"],
    ["library", "/library"],
    ["search", "/search?q=long"],
    ["album", `/album/${album.id}`],
    ["artist", `/artist/${artistId}`],
    ...(mixes[0] ? ([["mix", `/mix/${mixes[0].id}`]] as [string, string][]) : []),
    ["settings", "/settings"],
    ["requests", "/requests"],
    ["playlists", "/playlists"],
    ["playlist", `/playlist/${playlist.json.id}`],
    ["discover", "/discover"],
    ["charts", "/charts"],
    ["podcasts", "/podcasts"],
    ["wrapped", "/wrapped"],
    ["admin", "/admin"],
  ];
  for (const [name, path] of routes) {
    await ab("open", url + path);
    await ab("wait", "1200");
    for (const w of [390, 1440]) await shot(name, w);
  }
  // Play the album: now playing, the mini player, the player bar, the queue (column at 1440, page on phones).
  await ab("open", `${url}/album/${album.id}`);
  await ab("set", "viewport", "1440", "900");
  await ab("wait", "1200");
  await ab("find", "role", "button", "click", "--name", "Abspielen");
  await ab("wait", "1500");
  const playing = await js(`!!document.querySelector('[aria-label="Läuft gerade"]')`);
  if (!playing) findings.push("the player bar did not appear after Abspielen");
  await shot("album-playing", 1440);
  await shot("album-playing", 390);
  // Nothing moves once painted: the queue column (with a queue now) and the artist page, each loaded afresh at 1440.
  await ab("set", "viewport", "1440", "900");
  for (const [part, path] of [
    ["queue", `/album/${album.id}`],
    ["artist", `/artist/${artistId}`],
  ] as const) {
    await ab("open", url + path);
    await ab("wait", "4300");
    const m = await moved(part);
    if (m === null) findings.push(`stagger: no ${part} on ${path}`);
    else if (m.max > 0)
      findings.push(
        `stagger: the ${part} moved ${m.max} px between first paint and settled ([x, y, h] ${m.first} → ${m.last}; headings ${m.texts})`,
      );
  }
  // No link reloads the page (W11.0): a marker on `window` and the player bar (its queue and audio element live in the page; the fixtures are 2 s tones, so only the bar is checked) survive a
  // click through every sidebar entry, the first card of Home and the Home quick links.
  await ab("set", "viewport", "1440", "900");
  await ab("wait", "500");
  await ab("eval", "window.__sameDocument = 1");
  const entries = (await js(
    `["/", "/library", "/search", "/discover", "/charts", "/podcasts", "/requests"].filter((h) => document.querySelector('a[href="' + h + '"]'))`,
  )) as string[];
  if (entries.length < 7) findings.push(`the sidebar has only ${entries.length} links`);
  for (const href of entries) {
    await ab("eval", `document.querySelector('a[href="${href}"]').click()`);
    await ab("wait", "400");
    const same = await js(`window.__sameDocument === 1 && !!document.querySelector('[aria-label="Läuft gerade"]')`);
    if (!same) findings.push(`clicking ${href} reloaded the page or stopped the music`);
  }
  // In-app navigation: a page load would start a new player.
  const click = (sel: string) => js(`([...document.querySelectorAll(${JSON.stringify(sel)})].pop()?.click(), true)`);
  await click('[aria-label^="Läuft: "]');
  await ab("wait", "1200");
  for (const w of [390, 1440]) await shot("playing", w);
  await click('[aria-label="Warteschlange"]');
  await ab("wait", "800");
  await shot("playing-queue", 390);
  await ab("set", "viewport", "1024", "800");
  await ab("wait", "500");
  await click('[aria-label="Warteschlange"]'); // the player bar's, the last one
  await ab("wait", "1200");
  await shot("queue", 390);
  // Themes: Paper and Contrast on Home.
  for (const th of ["paper", "contrast"]) {
    await ab("eval", `localStorage.setItem("catodi-music.theme", "${th}")`);
    await ab("open", `${url}/`);
    await ab("wait", "1500");
    for (const w of [390, 1440]) await shot(`home-${th}`, w);
  }
  await ab("eval", `localStorage.removeItem("catodi-music.theme")`);
  // The boards beside them.
  for (const [b, w, h] of [
    ["Main", 1440, 900],
    ["PhoneHome", 390, 844],
    ["PaperHome", 390, 844],
    ["ContrastHome", 390, 844],
    ["DeskAlbum", 1440, 900],
    ["DeskArtist", 1440, 900],
    ["DeskSearch", 1440, 900],
    ["PhoneNowPlaying", 390, 844],
    ["PhoneQueue", 390, 844],
    ["PhoneSettings", 390, 844],
    ["Library1900", 1440, 900],
    ["PhoneRooms", 390, 844],
    ["PhoneTakeover", 390, 844],
    ["DeskRequests", 1440, 900],
    ["DeskCharts", 1440, 900],
    ["DeskPodcasts", 1440, 900],
    ["PhoneWrapped", 390, 844],
    ["DeskAdmin", 1440, 900],
  ] as const)
    await board(b, w, h).catch((e) => findings.push(`board ${b}: ${e}`));
} catch (e) {
  failed = true;
  findings.push(`run stopped: ${e instanceof Error ? e.message : e}`);
} finally {
  await ab("close").catch(() => {});
}
writeFileSync(
  join(out, "findings.md"),
  `# Music design run\n\n${findings.length ? findings.map((f) => `- ${f}`).join("\n") : "No findings."}\n`,
);
console.log(findings.length ? findings.join("\n") : "no findings");
if (process.env.KEEP) {
  console.log(`serving ${url} (Ctrl-C to stop); sign in as ${NAME} / ${PASSWORD}`);
  process.on("SIGINT", () => stop().then(() => process.exit(0)));
} else {
  await stop();
  process.exit(failed || findings.some((f) => f.includes("axe")) ? 1 : 0);
}
