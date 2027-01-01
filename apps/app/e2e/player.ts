// The M3 player flows in Chromium through agent-browser, against a throwaway server and a same-host CPU
// worker over generated fixtures (tools/fixtures' ffmpeg recipe, 30 s each; never real media):
//   a film in MP4 plays directly → a film in Matroska plays as a direct stream (HLS) → switch the sound to German (Deutsch) (a
//   new stream) → English subtitles drawn from WebVTT → Italian image subtitles burned in (a transcode) → report a
//   problem with a note → the admin Playback page shows it → the next-episode card starts the next one. The subtitle
//   menu's filter field: ↓ and Esc. W8.4: the resume
//   dialog by keyboard (focus on Resume, Esc goes back, Enter resumes at the point, the title link last in the tab
//   order and absent with from=title). W10.4: the player's keys and a click on the picture.
// Each player state is shot at five widths with axe.
//
//   (cd apps/app && bun run export:web) && bun apps/app/e2e/player.ts [out dir, default .shots]
//
// Needs ffmpeg 7 (.local/tools or PATH); skips without it.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

// Fixtures: the generator's recipe (tools/fixtures), longer, so a flow has time to switch tracks while it plays.
// The shape of tools/fixtures/library.ts' Fixture (an app may not import tools; the module is loaded by path).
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
const FIXTURES: Fixture[] = [
  {
    path: "movies/Small Hours (2020)/Small Hours (2020).mp4",
    video: "h264",
    seconds: 30,
    audio: [{ lang: "eng", codec: "aac", channels: 2, hz: 440 }],
    subs: [],
  },
  {
    path: "movies/Paper Lanterns (2019)/Paper Lanterns (2019).mkv",
    video: "h264",
    seconds: 30,
    audio: [
      { lang: "eng", codec: "aac", channels: 2, hz: 440 },
      { lang: "ger", codec: "aac", channels: 2, hz: 550 },
    ],
    subs: [
      { lang: "eng", kind: "srt" },
      { lang: "ita", kind: "pgs" },
      // Enough rows for the menu's filter field.
      ...["dan", "dut", "fin", "fre", "por", "spa", "swe"].map((lang) => ({ lang, kind: "srt" as const })),
    ],
  },
  // Long enough for a resume point (video.state keeps none under 60 s).
  {
    path: "movies/Long Night (2018)/Long Night (2018).mp4",
    video: "h264",
    seconds: 90,
    audio: [{ lang: "eng", codec: "aac", channels: 2, hz: 330 }],
    subs: [],
  },
  ...[1, 2].map(
    (e): Fixture => ({
      path: `tv/Harbour Lights/Season 01/Harbour Lights - S01E0${e}.mkv`,
      video: "h264",
      seconds: 4,
      audio: [{ lang: "eng", codec: "aac", channels: 2, hz: 600 + 100 * e }],
      subs: [],
    }),
  ),
];
const media = mkdtempSync(join(tmpdir(), "catodi-player-media-"));
for (const f of FIXTURES) {
  const work = mkdtempSync(join(tmpdir(), "catodi-player-work-"));
  mkdirSync(dirname(join(media, f.path)), { recursive: true });
  const run = Bun.spawnSync(
    [ffmpeg, "-nostdin", "-hide_banner", "-loglevel", "error", "-y", ...fixtureArgs(f, media, work)],
    { env: { ...process.env, PATH } },
  );
  rmSync(work, { recursive: true, force: true });
  if (run.exitCode !== 0) throw new Error(`ffmpeg failed for ${f.path}: ${run.stderr.toString()}`);
}

const { ab, see, press, tap, js, fetchJson, shoot, problems } = browser(`w37-e2e-${process.pid}`, out);
async function waitFor(expr: string, what: string, ms = 20000) {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(300)) if (await js("anna", expr)) return;
  throw new Error(
    `no ${what} (video: ${await js("anna", `JSON.stringify([${VIDEO}?.paused, ${VIDEO}?.currentTime])`).catch(() => "?")})`,
  );
}
type NowPlaying = { id: string; mode: string; item: { titleName: string } };
const nowPlaying = async (): Promise<NowPlaying[]> =>
  ((await fetchJson("anna", "GET", "/api/v1/playback-sessions")) as { items: NowPlaying[] }).items;
const VIDEO = "document.querySelector('video')";
/** A row of the sound or subtitle Menu (ui-core Menu: `menuitemradio`, named "label, detail"). */
/** Info or report: behind More (W14.1); tries a button of that name first. */
const more = async (name: string) => {
  try {
    await ab("anna", "find", "role", "button", "click", "--exact", "--name", name);
  } catch {
    await ab("anna", "find", "role", "button", "click", "--exact", "--name", en.playerMoreMenu);
    await ab("anna", "find", "role", "menuitem", "click", "--exact", "--name", name);
  }
};
const radio = (name: string) => ab("anna", "find", "role", "menuitemradio", "click", "--name", name);

const server = await start({ media, worker: true });
const url = (path: string) => server.url + path;
let failed: unknown = null;
try {
  // Headless Chromium reports no hover and no fine pointer, so the player would take it for a touch screen (its tap
  // gestures, src/gestures.ts); the journey is a desktop with a mouse. The first command launches the browser.
  const mouse =
    "--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4";
  await ab("anna", "--args", mouse, "open", url("/setup"));
  const signedIn = await fetchJson("anna", "POST", "/api/v1/setup", {
    code: server.setupCode,
    name: "Anna",
    password: "a good password",
    language: "en",
    libraries: [
      { name: "Movies", language: "en", paths: ["movies"] },
      { name: "Shows", language: "en", paths: ["tv"] },
    ],
    device: { name: "e2e", platform: "web", appVersion: "0.0.1" },
  });
  if (!signedIn?.me) throw new Error(`setup failed: ${JSON.stringify(signedIn)}`);

  // Scans, placing and the worker's probes; the worker must have joined, since streams need it.
  const t0 = Date.now();
  for (;;) {
    const libs: { items: { id: string }[] } = await fetchJson("anna", "GET", "/api/v1/libraries");
    const scans: { state: string }[] = await Promise.all(
      libs.items.map((l) => fetchJson("anna", "GET", `/api/v1/libraries/${l.id}/scan`)),
    );
    const jobs: { items: { kind: string; state: string }[] } = await fetchJson("anna", "GET", "/api/v1/jobs?limit=200");
    const busy = jobs.items.some(
      (j) =>
        ["files.scan", "video.place", "catalog.refresh", "transcode.probe"].includes(j.kind) &&
        ["queued", "running"].includes(j.state),
    );
    const workers: { workers: unknown[] } = await fetchJson("anna", "GET", "/api/v1/workers");
    const titles: { items: unknown[] } = await fetchJson("anna", "GET", "/api/v1/titles");
    const placed = titles.items.length >= 4;
    if (placed && scans.every((s) => s.state === "done") && !busy && workers.workers.length) break;
    if (Date.now() - t0 > 180_000) throw new Error("scans, probes and the worker did not settle in 3 minutes");
    await Bun.sleep(1000);
  }
  console.log(`✓ scanned, probed and a worker joined in ${Math.round((Date.now() - t0) / 1000)} s`);

  // 0. Continue watching continues: no question (owner, 26 Dec 2026).
  await ab("anna", "set", "viewport", "1280", "720");
  const longTitle = (
    (await fetchJson("anna", "GET", "/api/v1/titles")) as { items: { id: string; name: string }[] }
  ).items.find((x) => x.name.startsWith("Long Night"))?.id;
  type Copy = { itemId: string; versions: { id: string }[] };
  const longCopy = ((await fetchJson("anna", "GET", `/api/v1/screens/title/${longTitle}`)) as { copies: Copy[] })
    .copies[0] as Copy;
  await fetchJson("anna", "PUT", `/api/v1/me/play-states/${longCopy.itemId}`, {
    positionMs: 70_000,
    versionId: longCopy.versions[0]?.id,
  });
  await ab("anna", "open", url(`/play/${longCopy.itemId}`));
  await waitFor(`${VIDEO} && ${VIDEO}.readyState >= 2 && ${VIDEO}.currentTime >= 60`, "resumed at the point");
  console.log("✓ a resume point starts there without asking");

  // 1. Direct play: an MP4 with H.264 and AAC is the file itself.
  await ab("anna", "set", "viewport", "1280", "720"); // shoot() leaves the phone width; the journey runs on desktop
  await ab("anna", "open", url("/browse/movie"));
  await see("anna", "Small Hours");
  await tap("anna", "Small Hours");
  await ab("anna", "wait", `[aria-label="${en.titleAudio}"]`); // the language list
  // While loading (owner, 7 Dec): the bar's Quality badge says the kept choice (FHD); a pick there restarts this
  // playback at that quality and leaves the kept choice alone. The page holds the start until the pick.
  await js("anna", `(localStorage.setItem("catodi.quality", "1080"), true)`);
  await js(
    "anna",
    "(function(){var f=window.fetch,open,gate=new Promise(function(r){open=r});window.catodiStarts=[];" +
      "window.catodiRelease=function(){open()};window.fetch=function(u,o){var r=new Request(u,o);" +
      "if(r.method==='POST'&&/\\/playback-sessions$/.test(r.url)){r.clone().json().then(function(b){" +
      "window.catodiStarts.push(b.deviceProfile.maxHeight||null)});return gate.then(function(){return f(r)})}" +
      "return f(u,o)};return true})()",
  );
  await press("anna", en.play);
  const fhd = en.playerQualityIs.replace("{{quality}}", en.playerResNameFHD);
  await waitFor(`!!document.querySelector('[role=button][aria-label=${JSON.stringify(fhd)}]')`, "the FHD badge");
  await ab("anna", "find", "role", "button", "click", "--exact", "--name", fhd);
  await waitFor("document.querySelectorAll('[role=menuitemradio]').length === 5", "the loading Quality menu");
  await shoot("anna", "player-loading-badge");
  await ab("anna", "set", "viewport", "1280", "720");
  await ab("anna", "find", "role", "menuitemradio", "click", "--exact", "--name", en.playerResHD);
  await js("anna", "(window.catodiRelease(), true)");
  await waitFor(
    "window.catodiStarts.length >= 2 && window.catodiStarts[window.catodiStarts.length - 1] === 720",
    "a restart at HD",
  );
  if ((await js("anna", `localStorage.getItem("catodi.quality")`)) !== "1080")
    throw new Error("the loading pick changed the kept Quality choice");
  await js("anna", `(localStorage.removeItem("catodi.quality"), true)`);
  console.log("✓ loading: the bar's badge says FHD, HD restarts this playback at 720, the kept choice stays");
  await waitFor(`${VIDEO} && ${VIDEO}.readyState >= 2`, "picture (direct play)");
  let np = await nowPlaying();
  if (np[0]?.mode !== "direct-play") throw new Error(`expected direct play, got ${JSON.stringify(np)}`);
  if (!(await js("anna", `${VIDEO}.currentSrc.includes('/v/')`))) throw new Error("direct play is not the file URL");
  // W10.4: the keyboard. Space plays and pauses, the arrows seek 10 s and change the volume, M mutes, `.` steps one
  // frame while paused, `?` opens the sheet, a click on the picture plays or pauses.
  const paused = async (want: boolean, what: string) =>
    waitFor(`${VIDEO}.paused === ${want}`, what, 5000).catch(async (e) => {
      const v = await js(
        "anna",
        `JSON.stringify([${VIDEO}.paused, ${VIDEO}.currentTime, ${VIDEO}.readyState, ${VIDEO}.ended])`,
      );
      throw new Error(`${e.message} (paused, time, ready, ended: ${v})`);
    });
  await js("anna", `(${VIDEO}.play(), document.activeElement && document.activeElement.blur(), true)`);
  await paused(false, "playing before the keys");
  await ab("anna", "press", "Space");
  await paused(true, "Space pauses");
  await ab("anna", "press", "k");
  await paused(false, "K plays");
  await ab("anna", "press", "k");
  await paused(true, "K pauses again");
  // The keys seek from the player's own position, which follows the picture's time updates: read it, then step from it.
  const tStart = Number(await js("anna", `${VIDEO}.currentTime`));
  await ab("anna", "press", "ArrowRight");
  await waitFor(`Math.abs(${VIDEO}.currentTime - ${tStart + 10}) < 0.6`, "→ seeks 10 s forward");
  await ab("anna", "press", "ArrowLeft");
  await waitFor(`Math.abs(${VIDEO}.currentTime - ${tStart}) < 0.6`, "← seeks 10 s back");
  const t12 = Number(await js("anna", `${VIDEO}.currentTime`));
  await ab("anna", "press", ".");
  await waitFor(
    `${VIDEO}.paused && ${VIDEO}.currentTime > ${t12 + 0.03} && ${VIDEO}.currentTime < ${t12 + 0.06}`,
    ". steps one frame",
  );
  await ab("anna", "press", ",");
  await waitFor(`Math.abs(${VIDEO}.currentTime - ${t12}) < 0.01`, ", steps one frame back");
  // From the player's own volume (kept on the device; the <video> follows it), not one set on the element.
  const v0 = Number(await js("anna", `${VIDEO}.volume`));
  await ab("anna", "press", "ArrowDown");
  await waitFor(`Math.abs(${VIDEO}.volume - ${v0 - 0.1}) < 0.01`, "↓ is quieter");
  await see("anna", en.playerVolume.replace("{{n}}", String(Math.round((v0 - 0.1) * 100))));
  await ab("anna", "press", "ArrowUp");
  await waitFor(`Math.abs(${VIDEO}.volume - ${v0}) < 0.01`, "↑ is louder");
  await ab("anna", "press", "m");
  await waitFor(`${VIDEO}.muted`, "M mutes");
  await ab("anna", "press", "m");
  await waitFor(`!${VIDEO}.muted`, "M unmutes");
  await ab("anna", "press", "?");
  await waitFor(`!!document.querySelector('[role=dialog][aria-label=${JSON.stringify(en.keysTitle)}]')`, "the ? sheet");
  await see("anna", en.keysFrameForward);
  await shoot("anna", "player-keys");
  await ab("anna", "set", "viewport", "1280", "720");
  await ab("anna", "press", "Escape");
  await waitFor("!document.querySelector('[role=dialog]')", "Esc closes the sheet");
  // A click on the picture plays, a second one (later than a double click) pauses.
  await ab("anna", "mouse", "move", "640", "360");
  await ab("anna", "mouse", "down");
  await ab("anna", "mouse", "up");
  await paused(false, "a click on the picture plays");
  await Bun.sleep(400);
  await ab("anna", "mouse", "down");
  await ab("anna", "mouse", "up");
  await paused(true, "a second click pauses");
  console.log("✓ keyboard: Space/K, ←/→, ↑/↓, M, , and ., ?, a click on the picture");
  await js("anna", `(${VIDEO}.pause(), true)`);
  // The Quality badge (owner, 7 Dec): the bar names the picture as 4K/FHD/HD/SD; a tap opens the Quality menu, whose
  // rows use the same badges ("Auto (SD)", never "480p").
  const quality = en.playerQualityIs.replace("{{quality}}", "");
  await waitFor(
    `[...document.querySelectorAll('[role=button]')].some((e) => (e.getAttribute('aria-label') || '').startsWith(${JSON.stringify(quality)}))`,
    "the Quality badge",
  );
  await js(
    "anna",
    `([...document.querySelectorAll('[role=button]')].find((e) => (e.getAttribute('aria-label') || '').startsWith(${JSON.stringify(quality)})).click(), true)`,
  );
  await waitFor("document.querySelectorAll('[role=menuitemradio]').length > 0", "the Quality menu");
  const rows = JSON.parse(
    await js(
      "anna",
      "JSON.stringify([...document.querySelectorAll('[role=menuitemradio]')].map((e) => e.textContent))",
    ),
  ) as string[];
  if (!rows[0]?.startsWith(en.playerQualityAuto) || rows.some((r) => /\d{3,4}p/.test(r)))
    throw new Error(`Quality rows not named by badge: ${JSON.stringify(rows)}`);
  await shoot("anna", "player-quality-menu");
  await ab("anna", "set", "viewport", "1280", "720");
  await ab("anna", "press", "Escape");
  await waitFor("!document.querySelector('[role=menuitemradio]')", "Esc closes the Quality menu");
  console.log(`✓ the Quality badge opens the menu: ${rows.join(" | ")}`);
  // DeskPlayer (W6.3): icon buttons carry their names (W14.1: info and report live behind More).
  await ab("anna", "find", "role", "button", "hover", "--exact", "--name", en.playerMoreMenu);
  await shoot("anna", "player-direct");
  await ab("anna", "find", "role", "button", "click", "--exact", "--name", en.back);
  await waitFor("!document.querySelector('video')", "player closed");

  // 2. Direct stream: Matroska is not a browser container, so HLS with the video copied.
  await ab("anna", "set", "viewport", "1280", "720"); // shoot() leaves the phone width; the journey runs on desktop
  await ab("anna", "open", url("/browse/movie"));
  await see("anna", "Paper Lanterns");
  await tap("anna", "Paper Lanterns");
  await ab("anna", "wait", `[aria-label="${en.titleAudio}"]`); // the language list
  await press("anna", en.play);
  await waitFor(`${VIDEO} && ${VIDEO}.readyState >= 2`, "picture (direct stream)");
  np = await nowPlaying();
  if (np[0]?.mode !== "direct-stream") throw new Error(`expected direct stream, got ${JSON.stringify(np)}`);
  const first = await js("anna", `${VIDEO}.currentSrc`);

  // 3. Sound to German: a new stream from the current position.
  await press("anna", en.playerAudio);
  await shoot("anna", "player-audio-menu");
  await radio("Deutsch, AAC · 2 ch");
  await waitFor(`${VIDEO}.currentSrc !== ${JSON.stringify(first)} && ${VIDEO}.readyState >= 2`, "German stream");
  console.log("✓ sound switched to German (new stream)");

  // 4. English subtitles: WebVTT drawn by the player; the cue runs from 0.5 s to 1.5 s.
  // The menu opens with the focus in its filter field (a mouse) or on its ticked row (touch); the field gives the arrows
  // to the list, and Escape closes the menu from it.
  await press("anna", en.playerSubtitles);
  await waitFor("!!document.activeElement?.closest('#player-panel')", "the focus in the menu");
  const inField = `(document.querySelector('#player-panel input').focus(), true)`;
  await js("anna", inField);
  await ab("anna", "press", "ArrowDown");
  await waitFor(
    "document.activeElement?.getAttribute('role') === 'menuitemradio'",
    "↓ leaves the filter field for the list",
  );
  await js("anna", inField);
  await ab("anna", "press", "Escape");
  await waitFor("!document.querySelector('[role=menu]')", "Esc closes the menu from its filter field");
  await press("anna", en.playerSubtitles);
  await radio("English");
  await js("anna", `(${VIDEO}.pause(), ${VIDEO}.currentTime = 1.0, true)`);
  await see("anna", "The lanterns are lit.", 20000);
  await shoot("anna", "player-subtitles");
  // PG-5: the profile's subtitle look from the same menu, drawn at once and kept on the profile.
  await press("anna", en.playerSubtitles);
  await shoot("anna", "player-subtitle-look-menu");
  await radio(en.subSizeL);
  await radio(en.subBox);
  await ab("anna", "press", "Escape");
  await waitFor(
    `(s => s.fontSize === "28px" && s.backgroundColor === "rgba(0, 0, 0, 0)")(getComputedStyle(document.querySelector('[data-testid="cue"]')))`,
    "the large cue without its box",
  );
  const looks = (await fetchJson("anna", "GET", "/api/v1/profiles")) as { items: { subtitleSize: string }[] };
  if (looks.items[0]?.subtitleSize !== "l") throw new Error(`the look was not kept: ${JSON.stringify(looks)}`);
  await shoot("anna", "player-subtitles-large-bare");
  console.log("✓ the subtitle look: Large without the box, drawn at once and kept on the profile");

  // Safari on an iPhone: a page has no full screen, only a video in the phone's own player. The button opens that one,
  // and the subtitles go along as a text track (the screen's own line is covered there).
  await js(
    "anna",
    `(document.documentElement.requestFullscreen = undefined,
      HTMLVideoElement.prototype.webkitEnterFullscreen = function () { this.dispatchEvent(new Event("webkitbeginfullscreen")); },
      ${VIDEO}.currentTime = 1.1, true)`,
  );
  await press("anna", en.playerFullscreen);
  const line = `(t => t?.mode === "showing" && [...t.activeCues].map((c) => c.text).join())(${VIDEO}.textTracks[0])`;
  await waitFor(`${line} === "The lanterns are lit."`, "subtitles in the phone's own full screen player");
  await js("anna", `(${VIDEO}.dispatchEvent(new Event("webkitendfullscreen")), true)`);
  await waitFor(`${VIDEO}.textTracks[0].mode === "disabled"`, "the text track off again");
  await js("anna", "(delete document.documentElement.requestFullscreen, true)");
  console.log("✓ iPhone Safari: the phone's own full screen player, with the subtitles");

  // 5. Italian image subtitles: burned in, so a transcode.
  const second = await js("anna", `${VIDEO}.currentSrc`);
  await press("anna", en.playerSubtitles);
  await radio("Italiano");
  await waitFor(
    `${VIDEO}.currentSrc !== ${JSON.stringify(second)} && ${VIDEO}.readyState >= 2`,
    "burned-in stream",
    60000,
  );
  np = await nowPlaying();
  if (np[0]?.mode !== "transcode") throw new Error(`expected transcode, got ${JSON.stringify(np)}`);
  console.log("✓ image subtitles burned in (transcode)");
  await more(en.playerInfo);
  await see("anna", en.playerModeTranscode);
  await press("anna", en.playerClose);

  // 6. Report a problem, with a note; the admin page lists it as sent.
  await js("anna", `(${VIDEO}.pause(), true)`);
  await more(en.playerReport);
  await ab("anna", "find", "role", "textbox", "fill", "The sound drifts", "--name", en.playerReportNote);
  await shoot("anna", "player-report");
  await ab("anna", "wait", "300"); // shoot() ends on a viewport change; let the sheet settle before the tap
  await press("anna", en.playerReportSend);
  await see("anna", en.playerReportSent.replace("{{names}}", "Anna"));
  console.log("✓ report sent");
  await ab("anna", "open", url("/admin/playback"));
  await see("anna", "The sound drifts");
  await see("anna", en.selftestTitle);
  await shoot("anna", "admin-playback");
  await tap("anna", "The sound drifts");
  await see("anna", en.reportDecision);
  await shoot("anna", "admin-report");

  // 7. Next episode: the first one ends, the countdown offers the next.
  await ab("anna", "set", "viewport", "1280", "720"); // shoot() leaves the phone width; the journey runs on desktop
  await ab("anna", "open", url("/browse/series"));
  await see("anna", "Harbour Lights");
  await tap("anna", "Harbour Lights");
  await ab("anna", "wait", `[aria-label="${en.titleSeasons}"]`);
  await ab("anna", "find", "role", "button", "click", "--name", en.play);
  // The card (DeskPlayerEnd): 25 s before the end, so at once on a 4 s episode; its button counts down.
  await ab("anna", "wait", `[role="dialog"][aria-label="${en.playerNext}"]`);
  await see("anna", en.playerPlayIn.split("{{")[0] as string);
  // The countdown waits while paused; the episode would end meanwhile. The mark: the next one plays in the same element.
  await js("anna", `(${VIDEO}.pause(), ${VIDEO}.dataset.mark = "1", true)`);
  await shoot("anna", "player-next");
  await ab("anna", "set", "viewport", "1280", "720");
  const before = await js("anna", "location.pathname");
  await ab("anna", "find", "role", "button", "click", "--name", en.playerPlayIn.split("{{")[0] as string);
  await waitFor(
    `location.pathname !== ${JSON.stringify(before)} && ${VIDEO}?.dataset.mark === "1" && !${VIDEO}.paused`,
    "the next episode, playing in the same <video> (Safari refuses sound in a new one)",
  );
  console.log("✓ next episode");

  // 8. PG-9: the Episodes button lists the season (the one playing marked); a tap plays another one in the player.
  await js("anna", `(${VIDEO}.pause(), true)`); // 4 s episodes: the last one would end and close the player meanwhile
  await ab("anna", "find", "role", "button", "click", "--exact", "--name", en.playerEpisodes);
  await ab("anna", "wait", `[role="dialog"][aria-label="${en.playerEpisodes}"]`);
  await waitFor(
    `!!document.querySelector('[role="dialog"] [aria-label*=${JSON.stringify(en.playerEpisodeNow)}]')`,
    "the episode playing, marked",
  );
  await shoot("anna", "player-episodes");
  const onSecond = await js("anna", "location.pathname");
  await js(
    "anna",
    `(function(){var rows=document.querySelectorAll('[role="dialog"][aria-label="${en.playerEpisodes}"] [role="button"]');for(var i=0;i<rows.length;i++){if((rows[i].getAttribute("aria-label")||"").indexOf(${JSON.stringify(en.playerEpisodeNow)})<0){rows[i].click();return true}}return false})()`,
  );
  await waitFor(`location.pathname !== ${JSON.stringify(onSecond)} && !!${VIDEO}`, "the episode picked in the list");
  console.log("✓ episode list in the player");
} catch (e) {
  failed = e;
  await ab("anna", "screenshot", join(out, "player-failure.png")).catch(() => {});
} finally {
  await ab("anna", "close").catch(() => {});
  await server.stop();
  rmSync(media, { recursive: true, force: true });
}

writeFileSync(join(out, "axe-player.txt"), problems.length ? `${problems.join("\n")}\n` : "no violations\n");
if (failed) console.error(`✗ ${failed instanceof Error ? failed.message : failed}`);
if (problems.length) console.error(problems.join("\n"));
process.exit(failed || problems.length ? 1 : 0);
