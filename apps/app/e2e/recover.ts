// W10b.1: the player recovers on its own. A film streams as HLS (Matroska: a direct stream), the server dies and starts
// again mid-stream (serve.ts `restart`: connections cut, live jobs and caches gone, database and worker stay), and the
// picture must play on at the position within ~10 s without a click or a reload. Four cases: the server back at once,
// away for 15 s, forgetting the session, and a seek only after the restart (W10b.4). The first two seek past the buffer
// meanwhile, the way a person does after a stall.
//
//   (cd apps/app && bun run export:web) && bun apps/app/e2e/recover.ts [out dir, default .shots]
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
const out = resolve(process.argv[2] ?? ".shots");

type Fixture = {
  path: string;
  video: "h264";
  seconds: number;
  audio: { lang?: string; codec: "aac"; channels: 2; hz: number }[];
  subs: { lang: string; kind: "pgs" }[];
};
const { fixtureArgs } = (await import(join(root, "tools/fixtures/generate.ts"))) as {
  fixtureArgs: (f: Fixture, out: string, work: string) => string[];
};
const film: Fixture = {
  path: "movies/Slow Tide (2021)/Slow Tide (2021).mkv",
  video: "h264",
  seconds: 1200,
  audio: [{ lang: "eng", codec: "aac", channels: 2, hz: 440 }],
  subs: [{ lang: "ita", kind: "pgs" }],
};
const media = mkdtempSync(join(tmpdir(), "catodi-recover-media-"));
{
  const work = mkdtempSync(join(tmpdir(), "catodi-recover-work-"));
  mkdirSync(dirname(join(media, film.path)), { recursive: true });
  const run = Bun.spawnSync(
    [ffmpeg, "-nostdin", "-hide_banner", "-loglevel", "error", "-y", ...fixtureArgs(film, media, work)],
    { env: { ...process.env, PATH } },
  );
  rmSync(work, { recursive: true, force: true });
  if (run.exitCode !== 0) throw new Error(`ffmpeg failed: ${run.stderr.toString()}`);
}

const en = strings.en;
const { ab, find, js, fetchJson, press } = browser(`w10b1-e2e-${process.pid}`, out);
const VIDEO = "document.querySelector('video')";
const time = async () => Number(await js("anna", `${VIDEO} ? ${VIDEO}.currentTime : -1`).catch(() => -1));
const playingAt = async () =>
  Number(
    await js(
      "anna",
      `${VIDEO} && !${VIDEO}.paused && !${VIDEO}.seeking && ${VIDEO}.readyState >= 3 ? ${VIDEO}.currentTime : -1`,
    ).catch(() => -1),
  );
/** Waits until the picture plays and its time is past `above`; resolves with the seconds it took. */
async function playsPast(above: number, within: number, what: string) {
  const t0 = Date.now();
  let last = -1;
  for (; Date.now() - t0 < within * 1000; await Bun.sleep(250)) {
    last = await playingAt();
    if (last > above) return (Date.now() - t0) / 1000;
  }
  throw new Error(
    `${what}: no playback past ${above.toFixed(1)} s within ${within} s (video at ${last}, now ${await time()})`,
  );
}
type NowPlaying = { id: string };
const sessions = async () =>
  ((await fetchJson("anna", "GET", "/api/v1/playback-sessions")) as { items: NowPlaying[] }).items.map((s) => s.id);

const server = await start({ media, worker: true });
let failed: unknown = null;
try {
  await ab("anna", "open", `${server.url}/setup`);
  await ab("anna", "set", "viewport", "1280", "720");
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
  let itemId = "";
  for (; ; await Bun.sleep(1000)) {
    const titles = (await fetchJson("anna", "GET", "/api/v1/titles")) as { items: { id: string }[] };
    const workers = (await fetchJson("anna", "GET", "/api/v1/workers")) as { workers: unknown[] };
    const jobs = (await fetchJson("anna", "GET", "/api/v1/jobs?limit=200")) as {
      items: { kind: string; state: string }[];
    };
    const busy = jobs.items.some(
      (j) =>
        ["files.scan", "video.place", "catalog.refresh", "transcode.probe"].includes(j.kind) &&
        ["queued", "running"].includes(j.state),
    );
    const title = titles.items[0];
    if (title && !busy && workers.workers.length) {
      itemId = (
        (await fetchJson("anna", "GET", `/api/v1/screens/title/${title.id}`)) as { copies: { itemId: string }[] }
      ).copies[0]?.itemId as string;
      break;
    }
    if (Date.now() - t0 > 180_000) throw new Error("scan, probe and the worker did not settle in 3 minutes");
  }

  const pg = new Bun.SQL(server.database, { max: 1 });
  for (const [round, downMs, forget, late] of [
    ["server back at once", 0, false, false],
    // The picture needs the server (a seek past the buffer) while it is away: the stall is noticed and recovered.
    ["server away for 15 s", 15_000, false, false],
    // The server comes back knowing nothing of the session (a restore, another instance): its calls answer 404.
    ["server forgot the session", 1000, true, false],
    // W10b.4: the server restarted while the stream ran; only afterwards the viewer seeks far past the buffer. The new
    // server must restart the live job there from what it can read (job row, segments on disk), not hang on 503.
    ["seek after the restart", 0, false, true],
  ] as const) {
    await ab("anna", "open", `${server.url}/play/${itemId}?start=0`);
    for (let i = 0; i < 40 && (await time()) < 0; i++) await Bun.sleep(250);
    await ab("anna", "mouse", "move", "640", "360");
    await ab("anna", "mouse", "down");
    await ab("anna", "mouse", "up"); // a click on the picture plays; it also lets later streams start by themselves
    await playsPast(2, 60, `${round}: first picture`);
    // Image subtitles are burned in: a live transcode on the worker, the stream that dies with a restart.
    await ab("anna", "mouse", "move", "600", "400");
    await press("anna", en.playerSubtitles);
    await find("anna", "role", "menuitemradio", "click", "--name", "Italiano"); // waits: the menu may still be opening
    await playsPast(-1, 60, `${round}: transcode started`);
    await Bun.sleep(1000);
    await playsPast(1, 60, `${round}: transcode plays`);
    const before = (await sessions())[0];
    await Bun.sleep(3000);
    const restarted = server.restart(downMs);
    if (!forget && !late) {
      // The viewer seeks past everything the browser buffered: that stream must come from the new server.
      await js("anna", `(${VIDEO}.currentTime = ${VIDEO}.buffered.end(${VIDEO}.buffered.length - 1) + 20, true)`);
    }
    await restarted;
    const up = Date.now();
    if (forget) await pg`DELETE FROM playback_session`;
    // The stall watch may have reopened the session meanwhile (a seek counts): the picture is gone for a moment.
    let target = await time();
    for (let i = 0; i < 80 && target < 0; i++) {
      await Bun.sleep(250);
      target = await time();
    }
    // Back up (or told "no such session"): playing on past the position within 12 s, and for a forgotten session on
    // a new one (the server lists only open sessions).
    const took = await playsPast(target + 1.5, 40, `${round}: after the restart`);
    let after = (await sessions())[0];
    // The list shows a new session only once it has a heartbeat.
    for (let i = 0; i < 40 && forget && (!after || after === before); i++) {
      await Bun.sleep(250);
      after = (await sessions())[0];
    }
    console.log(
      `✓ ${round}: playing at ${(await time()).toFixed(1)} s, ${((Date.now() - up) / 1000).toFixed(1)} s after the server was back; session ${before === after ? "kept" : "reopened"}`,
    );
    if (forget && (!after || before === after))
      throw new Error(`${round}: the session was not reopened (${before} -> ${after})`);
    if (forget) {
      // The new stream goes on where the viewer was, not at the page's `start`.
      let at = -1;
      for (let i = 0; i < 80 && at < 0; i++, await Bun.sleep(250)) at = await playingAt();
      if (at < target) throw new Error(`${round}: reopened at ${at.toFixed(1)} s, was at ${target.toFixed(1)} s`);
      console.log(`✓ ${round}: the new stream plays at ${at.toFixed(1)} s (was at ${target.toFixed(1)} s)`);
    }
    if (took > 12) throw new Error(`${round}: recovery took ${took.toFixed(1)} s`);
    if (late) {
      const to = Number(
        await js("anna", `(${VIDEO}.currentTime = ${VIDEO}.buffered.end(${VIDEO}.buffered.length - 1) + 300)`),
      );
      const seeked = await playsPast(to + 1, 14, `${round}: playing at the seek target`);
      console.log(`✓ ${round}: playing at ${(await time()).toFixed(1)} s, ${seeked.toFixed(1)} s after the seek`);
      if (seeked > 11) throw new Error(`${round}: the seek took ${seeked.toFixed(1)} s`);
    }
  }
  await pg.close();
  console.log("✓ recover journey done");
} catch (e) {
  failed = e;
  await ab("anna", "screenshot", join(out, "recover-failure.png")).catch(() => {});
} finally {
  await ab("anna", "close").catch(() => {});
  await server.stop();
  rmSync(media, { recursive: true, force: true });
}
if (failed) console.error(`✗ ${failed instanceof Error ? failed.message : failed}`);
process.exit(failed ? 1 : 0);
