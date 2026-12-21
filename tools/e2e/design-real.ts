// The design checks with real artwork (roadmap W7b.6): the built server and worker images on a throwaway database,
// the read-only test library as the media folder and the real TMDB, so the pages carry real posters, backdrops and
// cast photos instead of design.ts's generated pictures. Home, browse, search, lists, collections and every title
// page at 390, 1440 and 1920 px, tv-web's home and its first title pages at 1920. Staging sits behind the household's
// sign-on, so this run stands in for "how it looks on staging".
//
//   bun tools/e2e/design-real.ts <out dir> [--strict]     (bun run e2e:design-real in tools/e2e)
//   SERVER_IMAGE / WORKER_IMAGE        the images (default image.ts's catodi-smoke/*:local; built by image.ts)
//   CATODI_SMOKE_PROJECT=<name>        container and database name (default catodi-design-real-<pid>)
//   CATODI_SMOKE_NETNS=<container>     whose network the containers share (default: this one, by hostname)
//   CATODI_SMOKE_KEEP=1                leave the containers and database for a look
//
// The token comes from CATODI_TMDB_TOKEN or `.local/secrets/tmdb` (this checkout's, else main's) and reaches only the server container
// (by environment, never on a command line); the library is mounted read-only. Needs Docker, agent-browser with
// Chromium, ffmpeg (the checks decode the shots), the test Postgres and port 7787 free on loopback. Writes
// `findings.md`/`findings.json` and the `check-*` shots; exits 1 on a failed step, or on findings with --strict.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { browser } from "../../apps/app/e2e/browser.ts";
import { CHECK_SIZES, checker, findingsReport } from "./design.ts";
import { countByCheck, type Finding } from "./design-checks.ts";
import { SERVER, sh, WORKER } from "./image.ts";
import { BASE, HOME, MEDIA } from "./library.ts";

/** The routes every size checks, besides every title page. */
export const ROUTES: [string, string][] = [
  ["Home", "/"],
  ["Browse films", "/browse/movie"],
  ["Browse series", "/browse/series"],
  ["Search", "/search"],
  ["Lists", "/lists"],
  ["Collections", "/collections"],
];

/** Which titles get all three sizes: the first `n` films and series by name; the rest are checked at 1440 only. */
export const pickFull = <T extends { name: string }>(list: T[], n: number): T[] =>
  list.toSorted((a, b) => a.name.localeCompare(b.name)).slice(0, n);

if (import.meta.main) {
  const out = resolve(process.argv[2] ?? ".shots/design-real");
  const strict = process.argv.includes("--strict");
  const PATH = [resolve(import.meta.dir, "../../.local/tools"), process.env.PATH].join(delimiter);
  const ffmpeg = Bun.which("ffmpeg", { PATH });
  if (!ffmpeg) throw new Error("no ffmpeg on PATH or in .local/tools");
  if (
    await fetch(`${BASE}/api/v1/health`).then(
      () => true,
      () => false,
    )
  )
    throw new Error("port 7787 is in use: stop the other server first");
  mkdirSync(out, { recursive: true });
  const tag = process.env.CATODI_SMOKE_PROJECT || `catodi-design-real-${process.pid}`;
  const netns = process.env.CATODI_SMOKE_NETNS || hostname();
  const serverImage = process.env.SERVER_IMAGE || SERVER;
  const workerImage = process.env.WORKER_IMAGE || WORKER;
  const DB = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
  const dbName = tag.replaceAll("-", "_");
  const dbUrl = DB.replace(/\/[^/]*$/, `/${dbName}`);
  const pg = new Bun.SQL(DB, { max: 1 });
  const token = process.env.CATODI_TMDB_TOKEN || readFileSync(join(HOME, "secrets/tmdb"), "utf8").trim();
  const work = join(tmpdir(), `${tag}-work`);
  mkdirSync(work, { recursive: true });
  const btag = `design-real-${process.pid}`;
  const { ab, js, fetchJson } = browser(btag, out);
  const findings: Finding[] = [];
  const failed: string[] = [];
  const settle = async (who: string) => {
    await ab(who, "wait", "--load", "networkidle", "--timeout", "10000").catch(() => "");
    await ab(who, "wait", "800");
  };
  const FINE = "--blink-settings=primaryPointerType=4,availablePointerTypes=4,primaryHoverType=2,availableHoverTypes=2";
  const opened = new Set<string>();
  const open = (who: string, url: string) => {
    if (opened.has(who) || who === "tv") return ab(who, "open", url);
    opened.add(who);
    return ab(who, "--args", FINE, "open", url);
  };
  // No steps: every route is checked as it loads. No pointer checks: they do not depend on the artwork and
  // design.ts runs them on every route.
  const { audit, visit, shots } = checker({ tag: btag, out, work, ffmpeg, findings, ab, js, open, settle, steps: {} });
  const logs = () => {
    const r = Bun.spawnSync(["docker", "logs", `${tag}-server`]);
    return r.stdout.toString() + r.stderr.toString();
  };
  const t0 = Date.now();
  const step = (what: string) => console.log(`✓ ${((Date.now() - t0) / 1000).toFixed(0).padStart(5)} s  ${what}`);
  // Read before the containers go: after `docker rm` the log is gone and the token check would see nothing.
  let serverLog = "";

  try {
    await pg.unsafe(`CREATE DATABASE "${dbName}"`);
    const common = ["--network", `container:${netns}`, "-v", `${tag}-cache:/cache`, "-v", `${MEDIA}:/media:ro`];
    // The token by name only: docker reads its value from this process's environment.
    const run = Bun.spawnSync(
      ["docker", "run", "-d", "--name", `${tag}-server`, ...common, "-v", `${tag}-data:/data`].concat([
        "-e",
        `DATABASE_URL=${dbUrl}`,
        "-e",
        "CATODI_TMDB_TOKEN",
        serverImage,
      ]),
      { env: { ...process.env, CATODI_TMDB_TOKEN: token }, stdout: "ignore" },
    );
    if (run.exitCode !== 0) throw new Error(`docker run server: ${run.stderr.toString()}`);
    for (let end = Date.now() + 60_000; ; await Bun.sleep(500)) {
      if ((await fetch(`${BASE}/api/v1/health`).catch(() => null))?.ok) break;
      if (Date.now() > end) throw new Error(`the server did not start:\n${logs()}`);
    }
    sh(
      ["docker", "run", "-d", "--name", `${tag}-worker`, ...common, "-v", `${tag}-data:/data:ro`].concat([
        "-e",
        `CATODI_SERVER=${BASE}`,
        workerImage,
      ]),
    );
    const code = /#code=([0-9a-z]{8})/i.exec(logs())?.[1];
    if (!code) throw new Error("no setup link in the server log");

    // Setup as the setup page sends it, every suggested library, Anna in German as the boards are.
    await open("anna", `${BASE}/setup`);
    const folders = (await fetchJson("anna", "POST", "/api/v1/setup/folders", { code })) as {
      suggestions: { name: string; language: string | null; paths: string[] }[];
    };
    const setup = await fetchJson("anna", "POST", "/api/v1/setup", {
      code,
      name: "Anna",
      password: "a good password",
      language: "de",
      libraries: folders.suggestions.map(({ name, language, paths }) => ({ name, language, paths })),
      device: { name: "Design run (real)", platform: "web", appVersion: "0.0.1" },
    });
    if (!setup?.me) throw new Error(`setup failed: ${JSON.stringify(setup)}`);
    step(`set up with ${folders.suggestions.length} libraries`);

    type Job = { id: string; kind: string; state: string };
    const jobs = async () =>
      ((await fetchJson("anna", "GET", "/api/v1/jobs?limit=200")) as { items: Job[] }).items.filter((j) =>
        ["queued", "running"].includes(j.state),
      );
    // Scans, placing and the TMDB refresh; probes and the rest may go on while the pages are checked.
    for (const end = Date.now() + 900_000; ; await Bun.sleep(2000)) {
      const busy = (await jobs()).filter((j) => ["files.scan", "video.place", "catalog.refresh"].includes(j.kind));
      if (!busy.length) break;
      if (Date.now() > end) throw new Error(`the scans did not settle: ${busy.map((j) => j.kind).join(", ")}`);
    }
    // The ratings import ran at start on an empty catalogue: once more now, for Home's top 10.
    const ratings = (await fetchJson("anna", "GET", "/api/v1/jobs?limit=200")) as { items: Job[] };
    const queued = ratings.items.find((j) => j.kind === "ratings.import" && j.state === "queued");
    if (queued) await fetchJson("anna", "POST", `/api/v1/jobs/${queued.id}/run-now`, {});
    for (const end = Date.now() + 300_000; Date.now() < end; await Bun.sleep(2000))
      if (!(await jobs()).some((j) => j.kind === "ratings.import" && j.state === "running")) break;
    step("scanned, matched and rated");

    type Card = { id: string; name: string };
    const cards = async (kind: string) =>
      ((await fetchJson("anna", "GET", `/api/v1/screens/browse?kind=${kind}&lang=de,it,en`)) as { items: Card[] })
        .items;
    const [films, series] = [await cards("movie"), await cards("series")];
    const full = new Set([...pickFull(films, 3), ...pickFull(series, 3)].map((c) => c.id));
    const routes: [string, string, boolean][] = [
      ...ROUTES.map(([n, p]): [string, string, boolean] => [n, p, true]),
      ...[...films, ...series].map((c): [string, string, boolean] => [c.name, `/title/${c.id}`, full.has(c.id)]),
    ];
    step(`${films.length} films and ${series.length} series`);

    for (const [name, path, all] of routes)
      for (const [w, h] of all ? CHECK_SIZES : CHECK_SIZES.filter(([w]) => w === 1440)) {
        const route = `${name} @${w}`;
        await visit("anna", route, BASE + path, undefined, w, h, 1, false).catch((e) => {
          failed.push(`${route}: ${(e as Error).message}`);
          console.error(`✗ ${route}: ${(e as Error).message}`);
        });
      }
    step(`checked ${routes.length} routes`);

    // tv-web from the server, signed in by code, its home and the first titles of its first row.
    await ab("tv", "open", `${BASE}/tv/`);
    await ab("tv", "set", "viewport", "1920", "1080");
    let tvCode = "";
    for (const end = Date.now() + 15_000; !/^\d{8}$/.test(tvCode); await Bun.sleep(250)) {
      if (Date.now() > end) throw new Error("the TV shows no code");
      tvCode = String(await js("tv", `(document.querySelector("[data-code]") || {}).textContent || ""`)).replace(
        /\D/g,
        "",
      );
    }
    await fetchJson("anna", "POST", `/api/v1/device-codes/${tvCode}/approve`, {});
    for (const end = Date.now() + 15_000; !(await js("tv", `!!document.querySelector("[data-key*='/ti_']")`)); ) {
      if (Date.now() > end) throw new Error("the TV's home shows no card");
      await Bun.sleep(250);
    }
    await settle("tv");
    await audit("tv", "TV home @1920", 1920, 1080, 1, false);
    const keys = (await js(
      "tv",
      `[...new Set([...document.querySelectorAll("[data-key*='/ti_']")].map((e) => e.dataset.key))].slice(0, 4)`,
    )) as string[];
    for (const key of keys) {
      try {
        await js("tv", `(document.querySelector('[data-key="${key}"]').focus(), true)`);
        await ab("tv", "press", "Enter");
        for (const end = Date.now() + 15_000; !(await js("tv", `!!document.querySelector(".title h1")`)); ) {
          if (Date.now() > end) throw new Error("no title screen");
          await Bun.sleep(250);
        }
        await settle("tv");
        const name = String(await js("tv", `document.querySelector(".title h1").textContent`));
        await audit("tv", `TV ${name} @1920`, 1920, 1080, 1, false);
      } catch (e) {
        failed.push(`TV ${key}: ${(e as Error).message}`);
      }
      await ab("tv", "press", "Escape");
      await ab("tv", "wait", "800");
    }
    step("TV checked");
  } catch (e) {
    for (const who of ["anna", "tv"]) await ab(who, "screenshot", join(out, `failed-${who}.png`)).catch(() => "");
    failed.push((e as Error).message);
    console.error(`✗ ${(e as Error).message}`);
  } finally {
    serverLog = logs();
    for (const who of ["anna", "tv"]) await ab(who, "close").catch(() => "");
    if (process.env.CATODI_SMOKE_KEEP === "1") console.log(`· kept: containers ${tag}-*, database ${dbName}`);
    else {
      for (const c of ["worker", "server"]) Bun.spawnSync(["docker", "rm", "-f", "-v", `${tag}-${c}`]);
      Bun.spawnSync(["docker", "volume", "rm", `${tag}-data`, `${tag}-cache`]);
      await pg.unsafe(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    }
    await pg.close();
    rmSync(work, { recursive: true, force: true });
  }
  if (serverLog.includes(token)) failed.push("the TMDB token is in the server log");
  // The server prints its setup link on start; without it the log was not read and the check above saw nothing.
  else if (!serverLog.includes("#code=")) failed.push("the server log was not read, so the token check did not run");
  writeFileSync(join(out, "findings.json"), `${JSON.stringify(findings, null, 2)}\n`);
  writeFileSync(join(out, "findings.md"), findingsReport(findings, ffmpeg, out, "m5b-design/real", shots));
  const counts = Object.entries(countByCheck(findings)).filter(([, n]) => n);
  console.log(
    `design checks (real): ${findings.length} findings (${counts.map(([c, n]) => `${c} ${n}`).join(", ") || "none"})`,
  );
  if (failed.length) console.error(`✗ ${failed.length} failed\n${failed.join("\n")}`);
  process.exit(failed.length || (strict && findings.length) ? 1 : 0);
}
