// The wave 4 household screens in Chromium through agent-browser, against a throwaway server and a
// same-host CPU worker over generated fixtures (never real media; the media folder is a temp copy):
//   a rated film (IMDb, seeded into this run's schema) → My list → share a copy (link and QR) → report a content
//   problem → lists: a playlist with the film, My list, a smart list by rating → a manual collection filled by search
//   → settings: my reports and my share links (revoke) → admin: health with an unreadable file, content reports
//   (resolve), a duplicate deleted into the trash and restored.
// Each screen is shot at five widths with axe.
//
//   (cd apps/app && bun run export:web) && bun apps/app/e2e/household.ts [out dir, default .shots]
//
// Needs ffmpeg 7 (.local/tools or PATH); skips without it.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
const clip = (path: string, lang = "eng"): Fixture => ({
  path,
  video: "h264",
  seconds: 3,
  audio: [{ lang, codec: "aac", channels: 2, hz: 440 }],
  subs: [],
});
const FIXTURES = [
  clip("movies/Small Hours (2020)/Small Hours (2020).mp4"),
  clip("movies/Paper Lanterns (2019)/Paper Lanterns (2019).mkv"),
  clip("tv/Harbour Lights/Season 01/Harbour Lights - S01E01.mkv"),
];
const media = mkdtempSync(join(tmpdir(), "catodi-household-media-"));
for (const f of FIXTURES) {
  const work = mkdtempSync(join(tmpdir(), "catodi-household-work-"));
  mkdirSync(dirname(join(media, f.path)), { recursive: true });
  const run = Bun.spawnSync(
    [ffmpeg, "-nostdin", "-hide_banner", "-loglevel", "error", "-y", ...fixtureArgs(f, media, work)],
    { env: { ...process.env, PATH } },
  );
  rmSync(work, { recursive: true, force: true });
  if (run.exitCode !== 0) throw new Error(`ffmpeg failed for ${f.path}: ${run.stderr.toString()}`);
}
// A byte copy of the first film (a true duplicate) and a file no probe can read (for health).
const small = join(media, "movies/Small Hours (2020)");
copyFileSync(join(small, "Small Hours (2020).mp4"), join(small, "Small Hours (2020) - Copy.mp4"));
mkdirSync(join(media, "movies/Broken Glass (2001)"));
writeFileSync(join(media, "movies/Broken Glass (2001)/Broken Glass (2001).mkv"), "not a video ".repeat(4000));

const { ab, see, press, tap, menu, choose, type, js, fetchJson, shoot, problems } = browser(
  `w49-e2e-${process.pid}`,
  out,
);
const open = async (name: string) => {
  await see("anna", name);
  // tap waits out the loading cover that briefly lies over a freshly opened page.
  await tap("anna", name);
};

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
    libraries: [
      { name: "Movies", language: "en", paths: ["movies"] },
      { name: "Shows", language: "en", paths: ["tv"] },
    ],
    device: { name: "e2e", platform: "web", appVersion: "0.0.1" },
  });
  if (!signedIn?.me) throw new Error(`setup failed: ${JSON.stringify(signedIn)}`);

  const t0 = Date.now();
  type Card = { id: string; name: string };
  let titles: Card[] = [];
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
    titles = ((await fetchJson("anna", "GET", "/api/v1/titles")) as { items: Card[] }).items;
    if (titles.length >= 3 && scans.every((s) => s.state === "done") && !busy) break;
    if (Date.now() - t0 > 180_000) throw new Error("scans and probes did not settle in 3 minutes");
    await Bun.sleep(1000);
  }
  console.log(`✓ scanned and probed in ${Math.round((Date.now() - t0) / 1000)} s`);

  // IMDb ratings come from a daily dataset import; this run seeds one row for the first film instead.
  const hours = titles.find((x) => x.name.startsWith("Small Hours"));
  if (!hours) throw new Error(`no Small Hours in ${JSON.stringify(titles)}`);
  const pg = new Bun.SQL(server.database, { max: 1 });
  await pg`INSERT INTO external_id (owner, source, value) VALUES (${hours.id}, 'imdb', 'tt9999001') ON CONFLICT DO NOTHING`;
  await pg`INSERT INTO rating (imdb_id, value, votes, updated_at) VALUES ('tt9999001', 7.9, 1234, now())`;
  await pg.close();

  // 1. The title: rating, My list, share, content report.
  await ab("anna", "open", url(`/title/${hours.id}`));
  await see("anna", "IMDb 7.9 (1,234 votes)");
  await see("anna", en.imdbNotice);
  await see("anna", en.myListAdd); // its own small call
  await press("anna", en.myListAdd);
  await see("anna", en.myListOn);
  await press("anna", en.shareTitle);
  await press("anna", en.shareMake);
  await see("anna", en.shareMade.split("{{")[0] as string);
  const link = await js("anna", `document.querySelector('[data-testid="share-link"]').textContent`);
  if (!String(link).includes("/g/sh_")) throw new Error(`no guest link: ${link}`);
  await shoot("anna", "household-title-share");
  await press("anna", en.sheetClose); // the share sheet is a modal (W6.2)
  // Report and Add to are in the More menu, each in a sheet.
  await menu("anna", en.titleMore, en.playerReport);
  await choose("anna", "radio", en.problemBadSubtitles);
  await shoot("anna", "household-title-report");
  await type("anna", en.contentNote, "The subtitles are late");
  await press("anna", en.playerReportSend);
  await see("anna", en.contentSent);
  console.log("✓ title: rating, My list, share link, content report");

  // 2. Lists: a playlist with the film, My list, a smart list of titles rated 7 or more.
  await ab("anna", "open", url("/lists"));
  await see("anna", en.myList);
  await press("anna", en.listNew);
  await type("anna", en.listName, "Evening");
  await press("anna", en.listCreate);
  await see("anna", en.listEmpty);
  await ab("anna", "open", url(`/title/${hours.id}`));
  await see("anna", en.tmdbNotice);
  await menu("anna", en.titleMore, en.addToTitle);
  await see("anna", "Evening");
  await press("anna", "Evening");
  await see("anna", en.addedTo.replace("{{name}}", "Evening"));
  await ab("anna", "open", url("/lists"));
  await open("Evening");
  await see("anna", "Small Hours");
  await see("anna", en.play);
  await shoot("anna", "household-playlist");
  // My list is the first row of /lists (ListsDesk); its "See all" opens the list page.
  await ab("anna", "open", url("/lists"));
  await see("anna", en.listsToWatch_one.replace("{{n}}", "1"));
  await see("anna", "Small Hours");
  await shoot("anna", "household-mylist");
  await press("anna", en.listNew);
  await type("anna", en.listName, "Good films");
  await choose("anna", "radio", en.listSmart);
  await choose("anna", "radio", "★ 7+");
  await shoot("anna", "household-lists");
  await press("anna", en.listCreate);
  await see("anna", "Small Hours");
  if (await js("anna", "document.body.innerText.includes('Paper Lanterns')"))
    throw new Error("the smart list shows an unrated film");
  await shoot("anna", "household-smartlist");
  console.log("✓ lists: playlist, My list, smart list");

  // 3. A manual collection, filled from search.
  await ab("anna", "open", url("/collections"));
  await see("anna", en.collectionsTitle);
  await press("anna", en.collectionNew);
  await type("anna", en.listName, "Rainy days");
  await press("anna", en.listCreate);
  await see("anna", en.collectionAdd);
  await type("anna", en.searchLabel, "Paper");
  await see("anna", "Paper Lanterns");
  await press("anna", en.add);
  await see("anna", en.remove);
  await shoot("anna", "household-collection");
  await ab("anna", "open", url("/collections"));
  await see("anna", "Rainy days");
  await shoot("anna", "household-collections");
  console.log("✓ a manual collection");

  // 4. Settings: my content reports; my share links, one revoked.
  await ab("anna", "open", url("/settings"));
  await see("anna", en.contentMine);
  await see("anna", en.problemBadSubtitles);
  await ab("anna", "open", url("/settings/shares"));
  await see("anna", "/g/sh_");
  await shoot("anna", "household-shares");
  await press("anna", en.revoke);
  await press("anna", en.confirmYes);
  await see("anna", en.sharesNone);
  console.log("✓ share link revoked");

  // 5. Admin: health (the unreadable file), content reports (resolve), one copy into the trash and back.
  await ab("anna", "open", url("/admin/health"));
  await see("anna", en.healthFiles);
  await choose("anna", "radio", en.healthProbeFailed);
  await see("anna", "Broken Glass", 20000);
  await shoot("anna", "household-admin-health");

  await ab("anna", "open", url("/admin/content-reports"));
  await see("anna", "The subtitles are late");
  await type("anna", en.reportResolution, "Synced the subtitles");
  await shoot("anna", "household-admin-content-reports");
  await press("anna", en.contentFixed);
  await see("anna", en.reportsNone);

  const libs: { items: { id: string }[] } = await fetchJson("anna", "GET", "/api/v1/libraries");
  const lb = libs.items[0]?.id;
  if (!lb) throw new Error("no library");
  await ab("anna", "open", url(`/admin/duplicates/${lb}`));
  await see("anna", en.dupSameHint, 20000);
  await shoot("anna", "household-admin-duplicates");
  const copy = join(small, "Small Hours (2020) - Copy.mp4");
  await press("anna", `${en.filesDelete}: Small Hours (2020)/Small Hours (2020) - Copy.mp4`);
  await see("anna", copy.slice(media.length + 1));
  await press("anna", en.filesDelete, true);
  await see("anna", en.filesDone_one.replace("{{n}}", "1"), 20000);
  if (existsSync(copy)) throw new Error("the deleted file is still there");
  await ab("anna", "open", url("/admin/trash"));
  await see("anna", en.trashHint);
  await shoot("anna", "household-admin-trash");
  await press("anna", `${en.filesRestore}: Small Hours`);
  await see("anna", copy.slice(media.length + 1));
  await press("anna", en.filesRestore, true);
  await see("anna", en.filesDone_one.replace("{{n}}", "1"), 20000);
  if (!existsSync(copy)) throw new Error("the restored file is not back");
  console.log("✓ admin: health, content report resolved, a duplicate into the trash and back");
} catch (e) {
  failed = e;
  await ab("anna", "screenshot", join(out, "household-failure.png")).catch(() => {});
  console.error("errors:", await ab("anna", "errors").catch(() => "?"));
  console.error("console:", await ab("anna", "console").catch(() => "?"));
} finally {
  await ab("anna", "close").catch(() => {});
  await server.stop();
  rmSync(media, { recursive: true, force: true });
}

writeFileSync(join(out, "axe-household.txt"), problems.length ? `${problems.join("\n")}\n` : "no violations\n");
if (failed) console.error(`✗ ${failed instanceof Error ? failed.message : failed}`);
if (problems.length) console.error(problems.join("\n"));
process.exit(failed || problems.length ? 1 : 0);
