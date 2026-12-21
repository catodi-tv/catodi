// The onboarding smoke on the built image (roadmap W5.0d): deploy/compose.yaml as a household runs it, with the images
// built from this checkout and the household layout bind-mounted read-only, driven in Chromium: a wrong setup code
// is refused with its translated reason → setup from the log's code (one suggestion left out) → Admin → Libraries
// adds it → the first scan and the worker's probes → a fixture plays → the old setup link is refused as "already set
// up". Then the database is reset (a fresh Postgres volume, the data volume kept) and the same journey runs again,
// with the first run's code as the wrong one. Everything is removed at the end (containers, volumes, the tree).
//
//   bun tools/e2e/image.ts [shots dir]        (bun run e2e:image in tools/e2e)
//   E2E_NO_BUILD=1                             use the images already tagged catodi-smoke/*:local
//   CATODI_SMOKE_PROJECT=<name>                the compose project (default catodi-smoke-<pid>)
//   CATODI_SMOKE_KEEP=1                        leave the stack running for a look
//   CATODI_SMOKE_TMDB=1                        add tools/fake-tmdb to the stack; the server reaches it through
//                                              CATODI_TMDB_BASE (tests only), so titles match as with a real token
//
// Needs Docker with compose and buildx, and agent-browser with Chromium. The server is published on a random port of
// loopback, or inside a container of its default gateway (the host side of its bridge), never on the LAN.
// Runnable by hand and before a wave is reported done; not a CI matrix. Exit 0 = passed.
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { FAKE_TMDB_TOKEN } from "@catodi/fake-tmdb";
import { strings } from "@catodi/i18n";
import { browser } from "../../apps/app/e2e/browser.ts";

const root = resolve(import.meta.dir, "../..");
const en = strings.en;
export const SERVER = "catodi-smoke/catodi:local";
export const WORKER = "catodi-smoke/catodi-worker:local";
const ROOTS = ["movies-nas", "tv-nas", "movies-one18T", "tv-one18T"] as const;
const LANGS = ["de", "en", "it"] as const;
/** One film or series per root, the same in each language folder (copies of one title, as the household has). */
const TITLES: Record<(typeof ROOTS)[number], string> = {
  "movies-nas": "Small Hours (2020)",
  "movies-one18T": "Paper Lanterns (2019)",
  "tv-nas": "Harbour Lights",
  "tv-one18T": "Night Ferry",
};
/** Left empty on purpose: an empty language folder must not break the suggestions or the scan. */
const EMPTY = "tv-one18T/it";
/** Setup leaves this suggestion unticked, so Admin → Libraries has one to add. */
const ADDED_LATER = "TV shows · Italiano";

/**
 * The household tree below `dir`: four roots × de/en/it holding the fixture `clip` (an MP4) under film and episode
 * names, a trash in each root (a film that must never be scanned), scripts in one, a hidden folder and one empty
 * language folder. Returns the relative paths of the media files a library may hold.
 */
export function household(dir: string, clip: string): string[] {
  const media: string[] = [];
  const put = (rel: string) => {
    mkdirSync(join(dir, rel, ".."), { recursive: true });
    copyFileSync(clip, join(dir, rel));
  };
  for (const r of ROOTS) {
    const name = TITLES[r];
    for (const l of LANGS) {
      const at = `${r}/${l}`;
      mkdirSync(join(dir, at), { recursive: true });
      if (at === EMPTY) continue;
      const rel = r.startsWith("movies") ? `${at}/${name}/${name}.mp4` : `${at}/${name}/Season 01/${name} - S01E01.mp4`;
      put(rel);
      media.push(rel);
    }
    put(`${r}/trash/Old Film (1999)/Old Film (1999).mp4`);
  }
  mkdirSync(join(dir, "movies-nas/scripts"), { recursive: true });
  writeFileSync(join(dir, "movies-nas/scripts/tidy.sh"), "#!/bin/sh\n");
  mkdirSync(join(dir, "movies-nas/.stfolder"), { recursive: true });
  return media;
}

/**
 * The address this machine reaches a published port on: loopback, or inside a container its default gateway (the
 * host's side of the container's bridge), read from /proc/net/route (little-endian hex).
 */
export function bindAddress(route: string, inContainer: boolean): string {
  if (!inContainer) return "127.0.0.1";
  const hex = route
    .split("\n")
    .find((l) => l.split(/\s+/)[1] === "00000000")
    ?.split(/\s+/)[2];
  if (!hex || !/^[0-9A-F]{8}$/i.test(hex)) throw new Error("no default gateway in /proc/net/route");
  return (hex.match(/../g) as string[])
    .map((b) => Number.parseInt(b, 16))
    .reverse()
    .join(".");
}

/**
 * Adds tools/fake-tmdb (`fakeDir`) to the stack's override: `env` goes under the server's service and points it at
 * the fake through `CATODI_TMDB_BASE` (tests only); `service` runs the fake on the server image's Bun, on the stack's
 * network only.
 */
export const fakeTmdbOverride = (fakeDir: string, image: string, token: string) => ({
  env: `    environment:
      CATODI_TMDB_TOKEN: ${token}
      CATODI_TMDB_BASE: http://fake-tmdb:7357
`,
  service: `  fake-tmdb:
    image: ${image}
    command: ["bun", "/fake/serve.ts", "7357", "0.0.0.0"]
    healthcheck: { disable: true }
    volumes:
      - ${fakeDir}:/fake:ro
`,
});

export function sh(cmd: string[], input?: string): string {
  const r = Bun.spawnSync(cmd, { cwd: root, stdin: input === undefined ? "ignore" : Buffer.from(input) });
  if (r.exitCode !== 0) throw new Error(`${cmd.join(" ")} failed:\n${r.stderr.toString().slice(-2000)}`);
  return r.stdout.toString();
}

/** Builds both images from this checkout unless E2E_NO_BUILD is set; true when it built. */
export function buildImages(): boolean {
  if (process.env.E2E_NO_BUILD) return false;
  // ponytail: taskset pins the client only; BuildKit runs on the daemon, the Dockerfiles cap their own workers.
  for (const [file, tag] of [
    ["servers/catodi/Dockerfile", SERVER],
    ["workers/transcode/Dockerfile", WORKER],
  ] as const)
    sh(["taskset", "-c", "0-7", "docker", "buildx", "build", "--load", "-q", "-f", file, "-t", tag, "."]);
  return true;
}

/** The fixture in `work`: two seconds of H.264 and AAC in MP4 (direct play in Chromium), by the worker image's ffmpeg. */
export function clip(work: string, project: string): string {
  mkdirSync(work, { recursive: true });
  const uid = `${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`;
  sh(
    ["docker", "run", "--rm", "--name", `${project}-fixture`, "--user", uid, "-v", `${work}:/out`, WORKER]
      .concat(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=d=2:s=320x180:r=25"])
      .concat(["-f", "lavfi", "-i", "sine=d=2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac"])
      .concat(["-metadata:s:a:0", "language=eng", "-movflags", "+faststart", "/out/clip.mp4"]),
  );
  return join(work, "clip.mp4");
}

async function main(shots: string) {
  const project = process.env.CATODI_SMOKE_PROJECT || `catodi-smoke-${process.pid}`;
  const work = join(root, ".smoke", project);
  const tree = join(work, "media");
  const bind = bindAddress(
    existsSync("/proc/net/route") ? readFileSync("/proc/net/route", "utf8") : "",
    existsSync("/.dockerenv"),
  );
  // deploy/compose.yaml unchanged; the override picks the local images, publishes on `bind` only, and mounts the
  // four roots read-only into the server and the worker at the same paths (as staging does).
  const mounts = ROOTS.map((r) => `      - ${join(tree, r)}:/media/${r}:ro`).join("\n");
  const tmdb =
    process.env.CATODI_SMOKE_TMDB === "1"
      ? fakeTmdbOverride(join(root, "tools/fake-tmdb"), SERVER, FAKE_TMDB_TOKEN)
      : { env: "", service: "" };
  const override = `services:
  catodi:
    image: ${SERVER}
    ports: !override ["${bind}::7787"]
${tmdb.env}    volumes:
${mounts}
  catodi-worker:
    image: ${WORKER}
    volumes:
${mounts}
${tmdb.service}`;
  const dc = (...args: string[]) =>
    sh(["docker", "compose", "-p", project, "-f", join(root, "deploy/compose.yaml"), "-f", "-", ...args], override);
  const { ab, see, press, type, js, fetchJson } = browser(`w5-0d-${process.pid}`, shots);
  const people: string[] = [];
  const t0 = Date.now();
  const step = (what: string) => console.log(`✓ ${((Date.now() - t0) / 1000).toFixed(1).padStart(6)} s  ${what}`);

  const teardown = async () => {
    for (const who of people) await ab(who, "close").catch(() => "");
    if (process.env.CATODI_SMOKE_KEEP === "1") return console.log(`· kept: docker compose -p ${project} … down -v`);
    try {
      dc("down", "-v", "--remove-orphans");
    } catch (e) {
      console.error(`✗ teardown: ${e instanceof Error ? e.message : e}`);
    }
    rmSync(work, { recursive: true, force: true });
  };

  try {
    if (buildImages()) step("images built");
    mkdirSync(tree, { recursive: true });
    household(tree, clip(work, project));
    step("household tree generated");

    let oldCode = "a0a0a0a0";
    for (const run of ["fresh", "reset"] as const) {
      if (run === "reset") {
        // A reset database: Postgres starts on a new, empty volume; the data volume (join token, keys) stays.
        dc("down");
        sh(["docker", "volume", "rm", `${project}_pg`]);
      }
      try {
        dc("up", "-d", "--wait", "--wait-timeout", "180");
      } catch (e) {
        throw new Error(`the stack did not become healthy (${run}):\n${dc("logs", "--tail", "40")}\n${e}`);
      }
      const base = `http://${dc("port", "catodi", "7787").trim()}`;
      const code = /Set up Catodi: [^"]*#code=([0-9a-z]{8})/.exec(dc("logs", "--no-log-prefix", "catodi"))?.[1];
      if (!code) throw new Error(`no setup link in the log (${run})`);
      step(`${run}: stack up at ${base}, the log printed a setup code`);
      const who = `anna-${run}`;
      // A second browser: a wrong code first, the used setup link at the end. (Its own session, because the setup
      // page does not re-read a #code that changes while it is open.)
      const other = `other-${run}`;
      people.push(who, other);
      const url = (p: string) => base + p;

      // A refused step names its reason: a wrong code (on the reset run, the first run's) is not "Something went wrong".
      await ab(other, "open", url("/setup"));
      await see(other, en.setupCode); // the field renders after the bundle loads; typing sooner finds nothing
      await type(other, en.setupCode, oldCode);
      await press(other, en.continue);
      await see(other, en["setup.code-invalid"]);
      step(`${run}: a wrong setup code shows "${en["setup.code-invalid"]}"`);

      // Setup from the link: six libraries suggested and ticked; one is left for the admin page.
      await ab(who, "open", url(`/setup#code=${code}`));
      await see(who, en.setupCode);
      await press(who, en.continue);
      await see(who, en.yourName);
      await type(who, en.yourName, "Anna");
      await type(who, en.password, "a good password");
      await press(who, `${en.language}:`);
      await ab(who, "wait", "[role=menuitemradio]");
      await ab(who, "find", "role", "menuitemradio", "click", "--name", "English");
      const ticked = () =>
        js(who, `[...document.querySelectorAll('[role="checkbox"][aria-checked="true"]')].length`) as Promise<number>;
      if ((await ticked()) !== 6) throw new Error(`${run}: setup ticked ${await ticked()} libraries, expected 6`);
      await ab(who, "find", "role", "checkbox", "click", "--name", ADDED_LATER);
      await ab(who, "screenshot", join(shots, `${run}-1-setup.png`));
      await press(who, en.setupFinish);
      await see(who, en.navHome, 20000);
      step(`${run}: setup done with five libraries`);

      // Admin → Libraries: the left-out suggestion is offered again and added.
      await ab(who, "open", url("/admin/libraries"));
      await see(who, "Movies · Deutsch");
      await press(who, en.libraryAdd);
      await see(who, en.pickerSuggested);
      await see(who, ADDED_LATER);
      await press(who, en.libraryAddPicked);
      const names = async () =>
        ((await fetchJson(who, "GET", "/api/v1/libraries")) as { items: { name: string }[] }).items
          .map((l) => l.name)
          .sort()
          .join(",");
      for (const end = Date.now() + 20000; !(await names()).includes(ADDED_LATER); await Bun.sleep(300))
        if (Date.now() > end) throw new Error(`${run}: the admin page did not add ${ADDED_LATER}`);
      const libs = await names();
      const want =
        "Movies · Deutsch,Movies · English,Movies · Italiano,TV shows · Deutsch,TV shows · English,TV shows · Italiano";
      if (libs !== want) throw new Error(`${run}: wrong libraries: ${libs}`);
      await ab(who, "screenshot", join(shots, `${run}-2-libraries.png`));
      step(`${run}: Admin → Libraries added "${ADDED_LATER}"`);

      // The first scan: every library scanned, the files placed, the worker joined and its probes done.
      const scanned = Date.now();
      for (;;) {
        const ls = (await fetchJson(who, "GET", "/api/v1/libraries")) as { items: { id: string }[] };
        const scans = (await Promise.all(
          ls.items.map((l) => fetchJson(who, "GET", `/api/v1/libraries/${l.id}/scan`)),
        )) as { state: string }[];
        const jobs = (await fetchJson(who, "GET", "/api/v1/jobs?limit=200")) as {
          items: { kind: string; state: string }[];
        };
        const busy = jobs.items.some(
          (j) =>
            ["files.scan", "video.place", "catalog.refresh", "transcode.probe"].includes(j.kind) &&
            ["queued", "running"].includes(j.state),
        );
        const failed = scans.filter((s) => s.state === "failed").length;
        if (failed) throw new Error(`${run}: ${failed} scans failed`);
        const workers = (await fetchJson(who, "GET", "/api/v1/workers")) as { workers: unknown[] };
        if (scans.every((s) => s.state === "done") && !busy && workers.workers.length) break;
        if (Date.now() - scanned > 180_000) throw new Error(`${run}: scans, probes and the worker did not settle`);
        await Bun.sleep(1000);
      }
      const titles = JSON.stringify(await fetchJson(who, "GET", "/api/v1/titles?limit=100"));
      for (const t of ["Small Hours", "Paper Lanterns", "Harbour Lights", "Night Ferry"])
        if (!titles.includes(t)) throw new Error(`${run}: "${t}" is missing after the scan: ${titles.slice(0, 500)}`);
      if (titles.includes("Old Film")) throw new Error(`${run}: the trash was scanned`);
      step(`${run}: first scan and probes done in ${Math.round((Date.now() - scanned) / 1000)} s; no trash`);

      // A fixture plays: the MP4 is direct play in Chromium.
      await ab(who, "open", url("/browse/movie"));
      await see(who, "Small Hours", 20000);
      await ab(who, "find", "text", "Small Hours", "click");
      await ab(who, "wait", `[aria-label="${en.titleLanguages}"]`); // the language table (W6.2)
      await press(who, en.play);
      const video = "document.querySelector('video')";
      for (
        const end = Date.now() + 30000;
        !(await js(who, `!!${video} && ${video}.readyState >= 2`));
        await Bun.sleep(300)
      )
        if (Date.now() > end) throw new Error(`${run}: the fixture shows no picture`);
      const np = (await fetchJson(who, "GET", "/api/v1/playback-sessions")) as { items: { mode: string }[] };
      if (np.items[0]?.mode !== "direct-play") throw new Error(`${run}: expected direct play: ${JSON.stringify(np)}`);
      await ab(who, "screenshot", join(shots, `${run}-3-playing.png`));
      await js(who, `(${video}.pause(), true)`);
      step(`${run}: the fixture plays (direct play)`);

      // The setup link once more, in the other browser: refused with its reason, not a bare error. The page already
      // shows /setup, so only the fragment changes and setup.tsx takes the code on `hashchange` (W6.4); a reload
      // would find the fragment already cleared.
      await ab(other, "open", url(`/setup#code=${code}`));
      await see(other, en.setupCode);
      await press(other, en.continue);
      await see(other, en["setup.done"]);
      step(`${run}: the used setup link shows "${en["setup.done"]}"`);
      oldCode = code;
    }
  } catch (e) {
    for (const who of people) await ab(who, "screenshot", join(shots, `failed-${who}.png`)).catch(() => "");
    throw e;
  } finally {
    await teardown();
  }
  console.log(`image onboarding smoke: passed in ${((Date.now() - t0) / 1000).toFixed(0)} s (fresh and reset)`);
}

if (import.meta.main) {
  const shots = resolve(process.argv[2] ?? join(root, ".smoke", "shots"));
  try {
    await main(shots);
  } catch (e) {
    console.error(`✗ image onboarding smoke: ${e instanceof Error ? e.message : e}`);
    console.error(`  screenshots: ${shots}`);
    process.exit(1);
  }
}
