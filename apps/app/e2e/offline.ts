// Offline downloads (roadmap W5.5) in Chromium through agent-browser, against a throwaway server and a same-host CPU
// worker over a generated fixture (two sound tracks, English and German, and English text subtitles; never real
// media): ask for the film at "Small" with the German (second) track and English subtitles → the worker prepares
// the MP4 → the app brings it into OPFS, saves the screens and the server forgets the download → the browser goes
// offline → a reload opens on Downloads from the service worker's shell → it plays from the device with the German
// track and the subtitle line → the position is queued → back online, the queue is sent and the server has it.
//
//   (cd apps/app && bun run export:web) && bun apps/app/e2e/offline.ts [out dir, default .shots]
//
// Needs ffmpeg 7 (.local/tools or PATH); skips without it.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { strings } from "@catodi/i18n";
import { browser } from "./browser.ts";
import { start } from "./serve.ts";

const root = resolve(import.meta.dir, "../../..");
const PATH = [resolve(root, ".local/tools"), resolve(root, "../../.local/tools"), process.env.PATH].join(delimiter);
const ffmpeg = Bun.which("ffmpeg", { PATH });
if (!ffmpeg) {
  console.log("skipped: no ffmpeg");
  process.exit(0);
}
const en = strings.en;
const out = resolve(process.argv[2] ?? ".shots");

type Fixture = {
  path: string;
  video: "h264";
  seconds: number;
  audio: { lang?: string; codec: "aac"; channels: 2; hz: number }[];
  subs: { lang: string; kind: "srt" | "pgs"; forced?: boolean }[];
};
const { fixtureArgs } = (await import(join(root, "tools/fixtures/generate.ts"))) as {
  fixtureArgs: (f: Fixture, out: string, work: string) => string[];
};
const FILM: Fixture = {
  path: "movies/Paper Lanterns (2019)/Paper Lanterns (2019).mkv",
  video: "h264",
  seconds: 12,
  audio: [
    { lang: "eng", codec: "aac", channels: 2, hz: 440 },
    { lang: "ger", codec: "aac", channels: 2, hz: 550 },
  ],
  subs: [{ lang: "eng", kind: "srt" }],
};
const media = mkdtempSync(join(tmpdir(), "catodi-offline-media-"));
{
  const work = mkdtempSync(join(tmpdir(), "catodi-offline-work-"));
  mkdirSync(dirname(join(media, FILM.path)), { recursive: true });
  const run = Bun.spawnSync(
    [ffmpeg, "-nostdin", "-hide_banner", "-loglevel", "error", "-y", ...fixtureArgs(FILM, media, work)],
    { env: { ...process.env, PATH } },
  );
  rmSync(work, { recursive: true, force: true });
  if (run.exitCode !== 0) throw new Error(`ffmpeg failed: ${run.stderr.toString()}`);
}

const { ab, see, press, choose, js, fetchJson, shoot, problems } = browser(`w55-e2e-${process.pid}`, out);
async function waitFor(expr: string, what: string, ms = 30000) {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(400)) if (await js("anna", expr)) return;
  throw new Error(`no ${what}`);
}
const SAVED = `Object.values(JSON.parse(localStorage.getItem("catodi.downloads") || "{}").saved || {})`;
const VIDEO = "document.querySelector('video')";

const server = await start({ media, worker: true });
const url = (path: string) => server.url + path;
let failed: unknown = null;
try {
  await ab("anna", "open", url("/setup"));
  const signedIn = await fetchJson("anna", "POST", "/api/v1/setup", {
    code: server.setupCode,
    name: "Anna",
    password: "a good password",
    language: "en",
    libraries: [{ name: "Movies", language: "en", paths: ["movies"] }],
    device: { name: "e2e", platform: "web", appVersion: "0.0.1" },
  });
  if (!signedIn?.me) throw new Error(`setup failed: ${JSON.stringify(signedIn)}`);

  const t0 = Date.now();
  for (;;) {
    const libs: { items: { id: string }[] } = await fetchJson("anna", "GET", "/api/v1/libraries");
    const scans: { state: string }[] = await Promise.all(
      libs.items.map((l) => fetchJson("anna", "GET", `/api/v1/libraries/${l.id}/scan`)),
    );
    const jobs: { items: { kind: string; state: string }[] } = await fetchJson("anna", "GET", "/api/v1/jobs?limit=200");
    const busy = jobs.items.some(
      (j) =>
        ["files.scan", "video.place", "transcode.probe"].includes(j.kind) && ["queued", "running"].includes(j.state),
    );
    const workers: { workers: unknown[] } = await fetchJson("anna", "GET", "/api/v1/workers");
    const titles: { items: unknown[] } = await fetchJson("anna", "GET", "/api/v1/titles");
    if (titles.items.length && scans.every((x) => x.state === "done") && !busy && workers.workers.length) break;
    if (Date.now() - t0 > 180_000) throw new Error("scan, probe and the worker did not settle in 3 minutes");
  }
  console.log(`✓ scanned, probed and a worker joined in ${Math.round((Date.now() - t0) / 1000)} s`);

  // 1. Ask: the default preset, the German track (the second one), English subtitles.
  // "Download" is on every device but a TV (README build default 8, VAPP-30): a desktop window.
  await ab("anna", "set", "viewport", "1440", "900");
  await ab("anna", "open", url("/browse/movie"));
  await see("anna", "Paper Lanterns");
  await ab("anna", "find", "text", "Paper Lanterns", "click");
  await ab("anna", "wait", `[aria-label="${en.titleLanguages}"]`); // the language table (W6.2)
  // The German copy: the sheet then defaults to its sound (the web build takes one track).
  await choose("anna", "radio", "Deutsch");
  await see("anna", en.dlTile);
  // A tap opens the quality choice (APP-68): the presets the server offers, then sound and subtitles.
  await press("anna", en.dlTile);
  await see("anna", en.dlTitle);
  // The sheet's default preset: a 180p fixture gets no HD or SD (never bigger than the original).
  await choose("anna", "checkbox", "English");
  await ab("anna", "screenshot", join(out, "w55-download-sheet-1440.png"));
  await press("anna", en.dlStart);

  // 2. Prepared by the worker, brought into OPFS, checked; the server forgets it.
  await waitFor(`${SAVED}.some((s) => s.state === "saved")`, "download saved on the device", 120_000);
  const saved = (await js("anna", `${SAVED}[0]`)) as {
    id: string;
    itemId: string;
    bytes: number;
    audio: { lang: string }[];
  };
  // Original is the file 1:1 (owner, 13 Dec 2026): every sound track, the file's default first, so "has German".
  if (!saved.audio.some((a) => a.lang === "de")) throw new Error(`audio ${JSON.stringify(saved.audio)}`);
  const opfs = await js(
    "anna",
    `navigator.storage.getDirectory().then((r) => r.getDirectoryHandle("downloads")).then((d) => d.getDirectoryHandle(${JSON.stringify(saved.id)})).then((d) => d.getFileHandle("video")).then((h) => h.getFile()).then((f) => f.size)`,
  );
  if (opfs !== saved.bytes) throw new Error(`OPFS has ${opfs} of ${saved.bytes} bytes`);
  for (let i = 0; i < 20 && (await fetchJson("anna", "GET", "/api/v1/downloads")).items.length; i++)
    await Bun.sleep(500);
  if ((await fetchJson("anna", "GET", "/api/v1/downloads")).items.length)
    throw new Error("the server kept the download");
  await see("anna", "Paper Lanterns");
  await shoot("anna", "w55-downloads");
  console.log(`✓ prepared and saved: ${saved.bytes} bytes in OPFS, the server forgot it`);

  // 3. Offline: the shell comes from the service worker and the app opens on Downloads.
  await waitFor("navigator.serviceWorker.controller !== null", "service worker in control", 15_000);
  await ab("anna", "set", "offline", "on");
  await ab("anna", "open", url("/"));
  await see("anna", en.dlOffline, 20_000);
  if (!String(await js("anna", "location.pathname")).startsWith("/downloads"))
    throw new Error("offline: not on Downloads");
  await shoot("anna", "w55-offline");

  // 4. Plays from the device with the German track and the English subtitle line.
  await choose("anna", "link", "Paper Lanterns");
  await see("anna", "Deutsch · CC EN");
  await press("anna", en.play);
  await waitFor(`${VIDEO} && ${VIDEO}.readyState >= 2 && ${VIDEO}.src.startsWith("blob:")`, "picture from the device");
  await choose("anna", "radio", "English");
  await js("anna", `(${VIDEO}.pause(), ${VIDEO}.currentTime = 1, true)`);
  await waitFor(`document.querySelector('[data-testid="cue"]')?.textContent.trim().length > 0`, "subtitle cue");
  await shoot("anna", "w55-offline-player");
  await js("anna", `(${VIDEO}.currentTime = 5, ${VIDEO}.play(), true)`);
  await waitFor(`${VIDEO}.currentTime > 6.5`, "playing on");
  await js("anna", `(${VIDEO}.pause(), true)`);
  await Bun.sleep(1000);
  // By exact name: "Back 10 seconds" also matches "Back".
  await js(
    "anna",
    `([...document.querySelectorAll('[role=button]')].find((b) => b.textContent.trim() === ${JSON.stringify(en.back)}).click(), true)`,
  );
  await waitFor(
    `Object.values(JSON.parse(localStorage.getItem("catodi.playQueue") || "{}")).some((e) => e.value.positionMs > 6000)`,
    "a queued play state",
  );
  const queued = (await js("anna", `Object.values(JSON.parse(localStorage.getItem("catodi.playQueue")))[0]`)) as {
    at: number;
  };
  console.log("✓ played offline from OPFS with the subtitle line; the position is queued");

  // 5. Online again: the queue is sent and the server keeps it.
  await ab("anna", "set", "offline", "off");
  await ab("anna", "open", url("/"));
  await waitFor(`Object.keys(JSON.parse(localStorage.getItem("catodi.playQueue") || "{}")).length === 0`, "queue sent");
  const state = await fetchJson("anna", "GET", `/api/v1/me/play-states/${saved.itemId}`);
  // The write landed with its offline time (a 12 s fixture keeps no resume point: video.state's 60 s rule).
  if (Date.parse(state.updatedAt) !== queued.at)
    throw new Error(`play state not synced: ${JSON.stringify(state)} vs ${JSON.stringify(queued)}`);
  console.log(`✓ queued play state synced, written at ${state.updatedAt}`);
} catch (e) {
  failed = e;
} finally {
  await ab("anna", "close").catch(() => {});
  await server.stop();
  rmSync(media, { recursive: true, force: true });
}
if (problems.length) console.log(`problems:\n${problems.join("\n")}`);
if (failed) {
  console.error(failed);
  process.exit(1);
}
