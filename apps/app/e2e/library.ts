// The M2 library flows (roadmap W2.8) against a throwaway server that reads the test library in place (read-only: no
// step here trashes, moves or writes a media file), in Chromium through agent-browser, with a screenshot and axe of
// every screen at five widths:
//   setup with six language libraries → scans and matching → home (hero, rows, chips) → a chip on → browse films →
//   a film (copy switcher, versions) → a show (seasons, episodes) → search by a spelling without umlauts (by the folder name without a token) → admin:
//   libraries and a scan, duplicates, identify → a title that is gone.
//
//   (cd apps/app && bun run export:web) && CATODI_TMDB_TOKEN=… bun apps/app/e2e/library.ts [out dir, default .shots]
//
// CATODI_TEST_LIBRARY: the library root (default: `.local/test-media/library` of this checkout, or of main's from a worktree); the run skips without
// it. Without CATODI_TMDB_TOKEN titles are known by file name only, so the title checks use file names.
import { existsSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { strings } from "@catodi/i18n";
import { browser } from "./browser.ts";
import { start } from "./serve.ts";

const above = (dir: string): string =>
  existsSync(join(dir, ".local/test-media")) || dirname(dir) === dir ? dir : above(dirname(dir));
const local = join(above(import.meta.dir), ".local/test-media/library");
const media = process.env.CATODI_TEST_LIBRARY || (existsSync(local) ? local : undefined);
if (!media) {
  console.log("skipped: no test library (set CATODI_TEST_LIBRARY)");
  process.exit(0);
}
const matched = !!process.env.CATODI_TMDB_TOKEN;
const out = resolve(process.argv[2] ?? ".shots");
const de = strings.de;
const { ab, see, choose, js, fetchJson, shoot, problems } = browser(`w28-e2e-${process.pid}`, out);

const LIBRARIES = [
  { name: "Filme", language: "de", paths: ["nas/movies/de", "one18T/movies/de"] },
  { name: "Serien", language: "de", paths: ["nas/tv/de", "one18T/tv/de"] },
  { name: "Film", language: "it", paths: ["nas/movies/it", "one18T/movies/it"] },
  { name: "Serie TV", language: "it", paths: ["nas/tv/it"] },
  { name: "Movies", language: "en", paths: ["nas/movies/en", "one18T/movies/en"] },
  { name: "Shows", language: "en", paths: ["nas/tv/en", "one18T/tv/en"] },
];
type Job = { kind: string; state: string };
type Library = { id: string; name: string };

/** Polls a page expression until it is true. */
async function waitFor(who: string, expr: string, what: string, ms = 10000) {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(300)) if (await js(who, expr)) return;
  throw new Error(`no ${what}`);
}

const server = await start({ media });
const url = (path: string) => server.url + path;
let failed: unknown = null;
try {
  // Setup from the page (so the session cookie lands in the browser), in German.
  await ab("anna", "open", url("/setup"));
  const signedIn = await fetchJson("anna", "POST", "/api/v1/setup", {
    code: server.setupCode,
    name: "Anna",
    password: "a good password",
    language: "de",
    libraries: LIBRARIES,
    device: { name: "e2e", platform: "web", appVersion: "0.0.1" },
  });
  if (!signedIn?.me) throw new Error(`setup failed: ${JSON.stringify(signedIn)}`);

  // Adding a library scans it; each scan places its files (TMDB when there is a token).
  const t0 = Date.now();
  for (;;) {
    const libs: { items: Library[] } = await fetchJson("anna", "GET", "/api/v1/libraries");
    const scans: { state: string }[] = await Promise.all(
      libs.items.map((l) => fetchJson("anna", "GET", `/api/v1/libraries/${l.id}/scan`)),
    );
    const jobs: { items: Job[] } = await fetchJson("anna", "GET", "/api/v1/jobs?limit=200");
    const busy = jobs.items.some(
      (j) =>
        ["files.scan", "video.place", "catalog.refresh"].includes(j.kind) && ["queued", "running"].includes(j.state),
    );
    if (scans.every((s) => s.state === "done") && !busy) break;
    if (Date.now() - t0 > 300_000) throw new Error("scans and matching did not finish in 5 minutes");
    await Bun.sleep(2000);
  }
  console.log(`✓ scanned and matched in ${Math.round((Date.now() - t0) / 1000)} s`);

  await ab("anna", "open", url("/"));
  await see("anna", de.rowRecent);
  await shoot("anna", "library-home");
  // Italian on: Italian titles join the rows.
  const rows = `document.body.innerText.split(${JSON.stringify(de.rowRecent)})[1]`;
  const before = await js("anna", rows);
  // The chips are toggle buttons (components/Chip: on by fill and aria-pressed, no tick).
  await ab("anna", "find", "role", "button", "click", "--name", "Italiano");
  await waitFor("anna", `${rows} !== ${JSON.stringify(before)}`, "new rows after the Italian chip");
  await shoot("anna", "library-home-chips");

  await choose("anna", "link", de.navMovies);
  await see("anna", de.sortAdded); // the order select (its "Reihenfolge" label shows from 768)
  await shoot("anna", "library-browse");

  // Unmatched, a title is named by its folder.
  const film = matched ? "Plötzlich Papa" : "Two Is a Family";
  await see("anna", film);
  await ab("anna", "find", "text", film, "click");
  await ab("anna", "wait", `[aria-label="${de.titleLanguages}"]`); // the language table (W6.2)
  await shoot("anna", "library-title-movie");

  await ab("anna", "open", url("/browse/series"));
  const show = matched ? "Die Schlange von Essex" : "Andor";
  await see("anna", show);
  await ab("anna", "find", "text", show, "click");
  await ab("anna", "wait", `[aria-label="${de.titleSeasons}"]`);
  await shoot("anna", "library-title-series");

  await ab("anna", "open", url("/search"));
  await see("anna", de.searchHint);
  await ab("anna", "find", "role", "searchbox", "fill", matched ? "ploetzlich" : "family", "--name", de.searchLabel);
  await see("anna", film);
  await shoot("anna", "library-search");

  await ab("anna", "open", url("/admin/libraries"));
  await see("anna", "Filme · Deutsch");
  await shoot("anna", "library-admin-libraries");
  await ab("anna", "find", "role", "button", "click", "--name", de.scanNow);
  await see("anna", `${de.scanDone.split("{{")[0]}`, 60000);

  const libs: { items: Library[] } = await fetchJson("anna", "GET", "/api/v1/libraries");
  const filme = libs.items.find((l) => l.name === "Filme");
  await ab("anna", "open", url(`/admin/duplicates/${filme?.id}`));
  await see("anna", de.dupKeepBoth);
  await shoot("anna", "library-duplicates");

  // The first unmatched title of whatever library this runs on (no real title named in the repo).
  const unmatched: { items: { title: { name: string } }[] } = await fetchJson(
    "anna",
    "GET",
    "/api/v1/unmatched-titles",
  );
  const first = unmatched.items[0]?.title.name ?? "(no unmatched title)";
  await choose("anna", "link", de.identifyListTitle);
  await see("anna", first);
  await shoot("anna", "library-identify");
  await ab("anna", "find", "text", first, "click");
  await see("anna", de.identifyCandidates);
  if (matched) await see("anna", de.identifyPick);
  await shoot("anna", "library-identify-title");

  await ab("anna", "open", url("/title/ti_0000000000000000"));
  await see("anna", de.titleGoneBody);
  await shoot("anna", "library-title-gone");
} catch (e) {
  failed = e;
} finally {
  await ab("anna", "close").catch(() => {});
  await server.stop();
}

writeFileSync(join(out, "axe-library.txt"), problems.length ? `${problems.join("\n")}\n` : "no violations\n");
if (failed) console.error(`✗ ${failed instanceof Error ? failed.message : failed}`);
if (problems.length) console.error(problems.join("\n"));
process.exit(failed || problems.length ? 1 : 0);
