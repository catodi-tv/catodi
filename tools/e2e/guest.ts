// The guest half of the household run (roadmap W4.10; the old finding "the guest page … was not driven in
// Chromium"): Anna shares a copy of a generated film; a browser with no account opens the link, sees what was shared,
// plays it until the picture moves, and after Anna revokes the link a reload shows the translated refusal and no
// further guest call works. Throwaway server and same-host CPU worker (apps/app/e2e/serve.ts), never real media.
//
//   (cd apps/app && bun run export:web) && bun tools/e2e/guest.ts      needs ffmpeg 7 (.local/tools or PATH), agent-browser
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { strings } from "@catodi/i18n";

const root = resolve(import.meta.dir, "../..");
const load = (path: string) => import(join(root, path));
const PATH = [resolve(root, ".local/tools"), resolve(root, "../../.local/tools"), process.env.PATH].join(delimiter);
const ffmpeg = Bun.which("ffmpeg", { PATH });
if (!ffmpeg) {
  console.log("skipped: no ffmpeg");
  process.exit(0);
}
const en = strings.en;
const { fixtureArgs } = await load("tools/fixtures/generate.ts");
const { start } = await load("apps/app/e2e/serve.ts");
const { browser } = await load("apps/app/e2e/browser.ts");

const media = mkdtempSync(join(tmpdir(), "catodi-guest-media-"));
const film = "movies/Small Hours (2020)/Small Hours (2020).mp4";
const work = mkdtempSync(join(tmpdir(), "catodi-guest-work-"));
mkdirSync(dirname(join(media, film)), { recursive: true });
const gen = Bun.spawnSync(
  [
    ffmpeg,
    "-nostdin",
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    ...fixtureArgs(
      { path: film, video: "h264", seconds: 6, audio: [{ lang: "deu", codec: "aac", channels: 2, hz: 440 }], subs: [] },
      media,
      work,
    ),
  ],
  { env: { ...process.env, PATH } },
);
rmSync(work, { recursive: true, force: true });
if (gen.exitCode !== 0) throw new Error(`ffmpeg: ${gen.stderr.toString()}`);

const out = resolve(process.argv[2] ?? ".shots");
const { ab, see, press, js, fetchJson, shoot, problems } = browser(`w410-guest-${process.pid}`, out);
const server = await start({ media, worker: true });
const VIDEO = "document.querySelector('video')";
let failed: unknown = null;
try {
  await ab("anna", "open", `${server.url}/setup`);
  const signedIn = await fetchJson("anna", "POST", "/api/v1/setup", {
    code: server.setupCode,
    name: "Anna",
    password: "a good password",
    language: "en",
    libraries: [{ name: "Filme", language: "de", paths: ["movies"] }],
    device: { name: "e2e", platform: "web", appVersion: "0.0.1" },
  });
  if (!signedIn?.me) throw new Error(`setup failed: ${JSON.stringify(signedIn)}`);
  const t0 = Date.now();
  let title: { id: string } | undefined;
  for (;;) {
    const jobs: { items: { kind: string; state: string }[] } = await fetchJson("anna", "GET", "/api/v1/jobs?limit=200");
    const busy = jobs.items.some((j) => j.kind !== "requests.sync" && ["running"].includes(j.state));
    const probing = jobs.items.some((j) => j.kind === "transcode.probe" && j.state !== "done");
    const workers: { workers: unknown[] } = await fetchJson("anna", "GET", "/api/v1/workers");
    title = ((await fetchJson("anna", "GET", "/api/v1/titles")) as { items: { id: string }[] }).items[0];
    if (title && !busy && !probing && workers.workers.length) break;
    if (Date.now() - t0 > 180_000) throw new Error("scan, probe and worker did not settle in 3 minutes");
    await Bun.sleep(1000);
  }
  console.log(`✓ scanned, probed and a worker joined in ${Math.round((Date.now() - t0) / 1000)} s`);

  const screen = await fetchJson("anna", "GET", `/api/v1/screens/title/${title.id}`);
  const copy = screen.copies[0];
  const link = await fetchJson("anna", "POST", "/api/v1/share-links", {
    itemId: copy.itemId,
    copyId: copy.id,
    days: 1,
  });
  if (!String(link?.url).includes("/g/sh_")) throw new Error(`no link: ${JSON.stringify(link)}`);
  const guestUrl = `${server.url}/g/${String(link.url).split("/g/")[1]}`; // the link names the public URL; same path

  // The guest: a fresh browser session, no cookie, no account.
  await ab("guest", "open", guestUrl);
  await see("guest", "Small Hours");
  await see("guest", "Deutsch"); // language names are endonyms
  await see("guest", "Shared by Anna");
  await shoot("guest", "guest-share");
  await press("guest", en.guestPlay);
  for (let end = Date.now() + 30_000; ; await Bun.sleep(300)) {
    if (await js("guest", `!!${VIDEO} && ${VIDEO}.currentTime > 1`)) break;
    if (Date.now() > end) throw new Error("the guest's picture did not move");
  }
  if (await js("guest", "document.cookie.length > 0 || location.href.includes('token=')"))
    throw new Error("the guest page holds a cookie or a token in the URL");
  const src: string = await js("guest", `${VIDEO}.currentSrc`);
  console.log(`✓ guest plays (${src.includes("/s/") ? "capability URL" : src.slice(0, 40)})`);

  // Revoke while the guest watches: the next heartbeat (10 s) stops the session, and its URLs stop with it.
  const tRevoke = Date.now();
  await fetchJson("anna", "DELETE", `/api/v1/share-links/${link.id}`);
  const status = () =>
    js("guest", `fetch(${JSON.stringify(src)}, { headers: { range: "bytes=0-0" } }).then((r) => r.status)`);
  for (let end = Date.now() + 40_000; ; await Bun.sleep(500)) {
    const [has, code] = [await js("guest", `!!${VIDEO}`), await status()];
    if (!has && code >= 400) {
      console.log(`✓ revoked: player closed and the stream URL answers ${code} after ${Date.now() - tRevoke} ms`);
      break;
    }
    if (Date.now() > end) throw new Error(`after revoke: player open ${has}, stream ${code}`);
  }
  await shoot("guest", "guest-stopped");
  await ab("guest", "open", guestUrl);
  await see("guest", en["share.not-found"]);
  await shoot("guest", "guest-revoked");
  console.log("✓ revoked link: the page shows the translated refusal");
} catch (err) {
  failed = err;
  console.error("guest page:", await js("guest", "document.body.innerText + ' @ ' + location.href").catch(() => "?"));
  console.error("errors:", await ab("guest", "errors").catch(() => "?"));
  console.error("console:", await ab("guest", "console").catch(() => "?"));
} finally {
  await ab("anna", "close").catch(() => {});
  await ab("guest", "close").catch(() => {});
  await server.stop();
  rmSync(media, { recursive: true, force: true });
}
for (const p of problems) console.log(`! ${p}`);
if (failed) {
  console.error(failed);
  process.exit(1);
}
