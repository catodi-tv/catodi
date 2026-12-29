// The request flows in Chromium through agent-browser, against a throwaway server, a same-host CPU
// worker, generated fixtures and fakes only (never the real arrs or TMDB):
//   Anna (admin) types a target's token on its secret page and tests it → Bruno (viewer, may request) sees a dashed
//   English on a film's page and requests it → he finds a film outside the library and requests it → Anna's queue
//   shows the badge, she approves one and declines the other with a reason → the sync job reports a phase, which
//   Bruno's list shows → an English copy lands, the scan flips the request to available in Bruno's list. Each screen is shot at five widths with axe.
//
//   (cd apps/app && bun run export:web) && bun apps/app/e2e/requests.ts [out dir, default .shots]
//
// TMDB is tools/fake-tmdb behind a patched fetch in this process (the server runs in it). The target is a request
// service on a local port (the CRP HTTP binding) that answers like a download app that has the title (the real
// service is tested in the catodi-requests repo). Needs ffmpeg 7 (.local/tools or PATH); skips without it.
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
const { en, de } = strings;
const out = resolve(process.argv[2] ?? ".shots");
const fill = (s: string, vars: Record<string, string | number>) =>
  s.replace(/{{(\w+)}}/g, (_, k: string) => String(vars[k]));

// --- Fakes: TMDB through fetch, the target as a request service ------------------------------------------------------
const { createFakeTmdb, FAKE_TMDB_TOKEN } = await import(join(root, "tools/fake-tmdb/index.ts"));
const tmdb = createFakeTmdb();
const realFetch = globalThis.fetch;
globalThis.fetch = Object.assign((input: string | URL | Request, init?: RequestInit) => {
  const req = input instanceof Request ? input : new Request(String(input), init);
  const host = new URL(req.url).hostname;
  return host === "api.themoviedb.org" || host === "image.tmdb.org" ? tmdb.handle(req) : realFetch(req);
}, realFetch) as typeof fetch;
process.env.CATODI_TMDB_TOKEN = FAKE_TMDB_TOKEN;

const KEY = "e2e-requests-token-not-a-secret";
const arr = { calls: [] as string[], phase: { kind: "queued" } as Record<string, unknown> };
const service = {
  describe: () => ({
    id: "e2e-requests",
    name: "E2E requests",
    version: "1",
    crp: 2,
    kinds: ["movie", "series"],
    subjectSchemes: ["tmdb:movie", "tmdb:tv"],
    scopes: ["seasons"],
    capabilities: {
      phases: ["queued", "downloading"],
      webhooks: false,
      withdraw: false,
    },
  }),
  async test() {
    arr.calls.push("test");
    return { app: "E2E requests", version: "1" };
  },
  async lookup() {
    arr.calls.push("lookup");
    return { externalRef: null };
  },
  async submit(input: { subjects: string[] }) {
    arr.calls.push("submit");
    return { externalRef: `ref-${input.subjects[0]}` };
  },
  async status() {
    arr.calls.push("status");
    return { phase: arr.phase, complete: false };
  },
  withdraw: async () => {},
  ingest: async () => [],
  connectHook: async () => {},
  disconnectHook: async () => {},
};
const { serveCrp } = (await import(join(root, "protocols/request/http.ts"))) as {
  serveCrp: (o: { token: string; service: unknown }) => (req: Request) => Promise<Response>;
};
const crp = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: serveCrp({ token: KEY, service }) });
const SERVICE = `http://127.0.0.1:${crp.port}`;

// --- Fixtures: The Matrix in German now, in English once "downloaded" ----------------------------------------------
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
const matrix = (folder: string, lang: string): Fixture => ({
  path: `${folder}/The Matrix (1999)/The Matrix (1999).mkv`,
  video: "h264",
  seconds: 2,
  audio: [{ lang, codec: "aac", channels: 2, hz: 440 }],
  subs: [],
});
function make(media: string, f: Fixture, into = media) {
  const work = mkdtempSync(join(tmpdir(), "catodi-requests-work-"));
  mkdirSync(dirname(join(into, f.path)), { recursive: true });
  const run = Bun.spawnSync(
    [ffmpeg as string, "-nostdin", "-hide_banner", "-loglevel", "error", "-y", ...fixtureArgs(f, into, work)],
    { env: { ...process.env, PATH } },
  );
  rmSync(work, { recursive: true, force: true });
  if (run.exitCode !== 0) throw new Error(`ffmpeg failed for ${f.path}: ${run.stderr.toString()}`);
}
const media = mkdtempSync(join(tmpdir(), "catodi-requests-media-"));
mkdirSync(join(media, "films-en"), { recursive: true });
make(media, matrix("filme-de", "ger"));
// The English copy is made aside and moved in later, so the scan sees a whole file.
const later = mkdtempSync(join(tmpdir(), "catodi-requests-later-"));
make(media, matrix("films-en", "eng"), later);

const { ab, see, press, tap, type, js, fetchJson, shoot, problems } = browser(`w44-e2e-${process.pid}`, out);
async function until<T>(get: () => Promise<T>, ok: (v: T) => boolean, what: string, ms = 120_000): Promise<T> {
  for (const end = Date.now() + ms; ; await Bun.sleep(1000)) {
    const v = await get();
    if (ok(v)) return v;
    if (Date.now() > end) throw new Error(`no ${what}: ${JSON.stringify(v)}`);
  }
}
const busyJobs = async () => {
  const jobs: { items: { kind: string; state: string }[] } = await fetchJson("anna", "GET", "/api/v1/jobs?limit=200");
  return jobs.items.filter(
    (j) =>
      ["files.scan", "video.place", "catalog.refresh", "transcode.probe"].includes(j.kind) &&
      ["queued", "running"].includes(j.state),
  ).length;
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
      { name: "Filme", language: "de", paths: ["filme-de"] },
      { name: "Films", language: "en", paths: ["films-en"] },
    ],
    device: { name: "e2e", platform: "web", appVersion: "0.0.1" },
  });
  if (!signedIn?.me) throw new Error(`setup failed: ${JSON.stringify(signedIn)}`);
  await until(
    async () => [await busyJobs(), (await fetchJson("anna", "GET", "/api/v1/titles")).items.length],
    ([busy, titles]) => busy === 0 && titles === 1,
    "scanned and matched film",
  );
  console.log("✓ The Matrix scanned (German), matched through fake TMDB");

  // 1. A target for English films, its token typed on the secret page, then tested.
  const tg = await fetchJson("anna", "POST", "/api/v1/request-targets", {
    name: "Films EN",
    kind: "movie",
    language: "en",
    url: SERVICE,
  });
  if (!tg?.id) throw new Error(`no target: ${JSON.stringify(tg)}`);
  await ab("anna", "open", url("/admin/requests"));
  await see("anna", "Films EN");
  await see("anna", en.targetKeyMissing);
  await shoot("anna", "admin-request-targets");
  await press("anna", en.targetSetKey);
  await see("anna", fill(en.targetSecretFor, { name: "Films EN", url: SERVICE }));
  await ab("anna", "fill", "input[type=password]", KEY); // a password field has no textbox role
  await shoot("anna", "admin-request-target-secret");
  await press("anna", en.secretStore);
  // Stored (the pairing: the service answered describe with it): back on the target.
  await see("anna", en.targetKeySet);
  await press("anna", en.targetTest);
  await see("anna", fill(en.targetTestOk, { app: "E2E requests", version: "1" }));
  console.log("✓ target token set on its page and tested");

  // 2. Bruno joins (a viewer who may request) and asks for the dashed English on the film's page.
  const invite = await fetchJson("anna", "POST", "/api/v1/invites", { flags: { request: true } });
  const token = new URL(invite.link.url).hash.replace(/^#t=/, "");
  await ab("bruno", "open", url("/sign-in"));
  const joined = await fetchJson("bruno", "POST", "/api/v1/invites/accept", {
    token,
    name: "Bruno",
    language: "en",
    device: { name: "e2e", platform: "web", appVersion: "0.0.1" },
  });
  if (!joined?.me) throw new Error(`join failed: ${JSON.stringify(joined)}`);
  const ti = (await fetchJson("bruno", "GET", "/api/v1/titles")).items[0].id;
  await ab("bruno", "open", url(`/title/${ti}`));
  await see("bruno", "The Matrix");
  // W6.2: the dashed row of the LanguageTable opens the request panel.
  await press(
    "bruno",
    `${fill(en.titleLangWish, { lang: "English" })}, ${fill(en.titleLangNone, { lang: "English" })}`,
  );
  await see("bruno", fill(en.requestIn, { lang: "English" }));
  await shoot("bruno", "title-request");
  await press("bruno", fill(en.requestIn, { lang: "English" }));
  await see("bruno", fill(en.requestMade, { status: en.requestPending }));
  console.log("✓ Bruno requested the missing English from the title page");

  // Search shows what the library lacks next to its own hits; a card opens the details page with Request.
  await ab("bruno", "open", url("/search?q=the"));
  await see("bruno", "The Matrix");
  await see("bruno", en.personNotInLibrary);
  await see("bruno", "The Godfather");
  await shoot("bruno", "search-requestable");
  await tap("bruno", "The Godfather");
  await ab("bruno", "wait", "--url", "**/discover/tmdb-movie-*");
  await see("bruno", en.requestButton);
  console.log("✓ search offers a film the library lacks next to its own hits");

  // 3. A film outside the library, found by name on the requests page.
  await ab("bruno", "open", url("/requests"));
  await see("bruno", en.requestsFind.toUpperCase()); // an overline (W6.5): shown in capitals
  await ab("bruno", "find", "role", "searchbox", "fill", "Godfather", "--name", en.requestsFindLabel);
  await see("bruno", "The Godfather (1972)");
  // The button comes with the targets, a moment after the hit; its name carries the title.
  await until(
    () =>
      ab("bruno", "find", "role", "button", "click", "--name", `${en.requestButton}, The Godfather`).then(
        () => true,
        () => false,
      ),
    Boolean,
    "request button",
    20_000,
  );
  await see("bruno", fill(en.requestMade, { status: en.requestPending }));
  await shoot("bruno", "requests-mine");

  // 4. Anna's badge and queue: approve the Matrix, decline the Godfather with a reason.
  await ab("anna", "open", url("/"));
  // The shell's Wünsche button carries the count in its name: its text from 768 px, its label as an icon below.
  await until(
    () =>
      ab("anna", "find", "role", "button", "click", "--name", fill(en.requestsBadge, { n: 2 })).then(
        () => true,
        () => false,
      ),
    Boolean,
    "queue badge",
    20_000,
  );
  await see("anna", en.requestsMine);
  await ab("anna", "find", "role", "link", "click", "--name", fill(en.requestsQueueBadge, { n: 2 }));
  await see("anna", fill(en.requestBy, { name: "Bruno" }));
  await shoot("anna", "requests-queue");
  // Rows are newest first: the Godfather, then the Matrix.
  await ab("anna", "find", "role", "button", "click", "--name", en.requestDecline);
  await type("anna", en.requestDeclineReason, "We have it on disc");
  await ab("anna", "press", "Enter"); // Enter in the reason sends the decline (W6.5)
  await see("anna", fill(en.requestsQueueBadge, { n: 1 }));
  await press("anna", en.requestApprove);
  await see("anna", en.requestsQueueEmpty.slice(0, 10), 20000).catch(() =>
    see("anna", en.requestsOnTheWay.toUpperCase()),
  );
  if (!arr.calls.includes("submit")) throw new Error(`approve sent nothing: ${arr.calls.join(",")}`);
  console.log("✓ queue: declined with a reason, approved and sent");

  // 5. The sync job reports a phase; Bruno's list shows it and the decline reason.
  arr.phase = { kind: "downloading", pct: 40, etaS: 120 };
  const sync: { items: { id: string; kind: string; state: string }[] } = await fetchJson(
    "anna",
    "GET",
    "/api/v1/jobs?state=queued",
  );
  const job = sync.items.find((j) => j.kind === "requests.sync");
  if (!job) throw new Error("no queued requests.sync job");
  await fetchJson("anna", "POST", `/api/v1/jobs/${job.id}/run-now`);
  await until(async () => arr.calls.includes("status"), Boolean, "status call", 30_000);
  await ab("bruno", "open", url("/requests"));
  await see("bruno", fill(en.phaseDownloading, { pct: 40 }), 20000);
  await see("bruno", `${en.requestDeclined}: We have it on disc`);
  await shoot("bruno", "requests-phases");
  console.log("✓ phase and decline reason shown to Bruno");

  // 6. The English copy lands; a scan of the English library places it and the request turns available.
  mkdirSync(join(media, "films-en/The Matrix (1999)"), { recursive: true });
  Bun.spawnSync([
    "mv",
    join(later, "films-en/The Matrix (1999)/The Matrix (1999).mkv"),
    join(media, "films-en/The Matrix (1999)/"),
  ]);
  const libs: { items: { id: string; language: string }[] } = await fetchJson("anna", "GET", "/api/v1/libraries");
  const enLib = libs.items.find((l) => l.language === "en");
  await fetchJson("anna", "POST", `/api/v1/libraries/${enLib?.id}/scans`);
  await until(
    async () => (await fetchJson("bruno", "GET", "/api/v1/requests?status=available")).items.length,
    (n) => n === 1,
    "available request",
  );
  // Home shows each title once: with The Matrix the only title it is the hero, not an arrival; his list says it.
  await ab("bruno", "open", url("/requests"));
  await see("bruno", en.requestAvailable, 20000);
  await shoot("bruno", "requests-available");
  console.log("✓ the English copy arrived: available in Bruno's requests");

  // 7. Only German picked in the library: the app speaks it, and "Request again" starts on it and offers the others.
  for (const [name, language] of [
    ["Films DE", "de"],
    ["Films IT", "it"],
  ]) {
    const made = await fetchJson("anna", "POST", "/api/v1/request-targets", {
      name,
      kind: "movie",
      language,
      url: SERVICE,
    });
    await ab("anna", "open", url(`/admin/requests/targets/${made.id}`));
    await press("anna", en.targetSetKey);
    await see("anna", fill(en.targetSecretFor, { name: name as string, url: SERVICE }));
    await ab("anna", "fill", "input[type=password]", KEY);
    await press("anna", en.secretStore);
    await see("anna", en.targetKeySet);
  }
  await ab("bruno", "open", url("/browse/movie"));
  await see("bruno", "The Matrix");
  await press("bruno", "Deutsch");
  await press("bruno", "English");
  await see("bruno", de.navMovies);
  await shoot("bruno", "library-german");
  await ab("bruno", "wait", "--url", "**/browse/movie*");
  await tap("bruno", "Matrix");
  await press("bruno", de.titleMore);
  await ab("bruno", "find", "role", "menuitem", "click", "--name", de.requestAgain);
  await see("bruno", "Italiano");
  const first = await js(
    "bruno",
    `[...document.querySelectorAll('[role=dialog] [role=radio][aria-checked=true]')].map((x) => x.textContent)`,
  );
  if (first[0] !== "Deutsch") throw new Error(`Request again starts on ${JSON.stringify(first)}`);
  await shoot("bruno", "request-again-german");
  await ab("bruno", "find", "role", "radio", "click", "--name", "Italiano");
  await see("bruno", fill(de.requestIn, { lang: "Italiano" }));
  await shoot("bruno", "request-again-other");
  await press("bruno", fill(de.requestIn, { lang: "Italiano" }));
  await see("bruno", fill(de.requestMade, { status: de.requestPending }));
  const asked = (await fetchJson("bruno", "GET", "/api/v1/requests")).items[0];
  if (asked.scope.language !== "it" || asked.again) throw new Error(`wrong request: ${JSON.stringify(asked)}`);
  if ((await fetchJson("bruno", "GET", "/api/v1/me")).person.language !== "en")
    throw new Error("saved language changed");
  console.log("✓ German library: German app, and the film requested in another language from Request again");
} catch (e) {
  failed = e;
  for (const who of ["anna", "bruno"])
    console.error(`--- ${who}'s page:\n${await ab(who, "get", "text", "body").catch(() => "?")}`);
} finally {
  for (const who of ["anna", "bruno"]) await ab(who, "close").catch(() => {});
  await server.stop();
  crp.stop(true);
  rmSync(media, { recursive: true, force: true });
  rmSync(later, { recursive: true, force: true });
}
writeFileSync(join(out, "axe-requests.txt"), problems.length ? `${problems.join("\n")}\n` : "no violations\n");
if (failed) {
  console.error(failed);
  process.exit(1);
}
if (problems.length) console.error(problems.join("\n"));
console.log(problems.length ? `done with ${problems.length} problems` : "done");
