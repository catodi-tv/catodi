// The timed M1 onboarding: a fresh install → the admin opens the setup link from the log → a second
// person joins by invite → a TV signs in by code, all in Chromium (agent-browser) against the real server
// (servers/catodi/main.ts on :7787, which serves the web app at / and tv-web at /tv/), under 5 minutes and without a
// typed server address: every page is opened from a link the server printed or handed out, and the TV finds the
// server on its own origin.
//
//   bun tools/e2e/onboarding.ts [shots dir]     (bun run e2e in tools/e2e)
//   TEST_DATABASE_URL=…                          another Postgres (default: the shared test one)
//   E2E_NO_BUILD=1                               reuse apps/app/dist and apps/tv-web/dist/web as they are
//
// Needs agent-browser with Chromium on PATH and port 7787 free. Exit 0 = passed. The clock starts when the server is
// started (the client builds are part of the image, not of the household's five minutes).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { strings } from "@catodi/i18n";

export const BUDGET_MS = 5 * 60_000;
const root = resolve(import.meta.dir, "../..");
const en = strings.en;
const DB = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
const shots = process.argv[2] ? resolve(process.argv[2]) : undefined;
const tag = `w1-10-e2e-${process.pid}`;

/** agent-browser in this run's session `who`; resolves with stdout, rejects on a failed command. */
async function ab(who: string, ...cmd: string[]): Promise<string> {
  const p = Bun.spawn(["agent-browser", "--session", `${tag}-${who}`, ...cmd], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  if (code !== 0) throw new Error(`${who}: agent-browser ${cmd.join(" ")}: ${err.trim() || out.trim()}`);
  return out.trim();
}
const see = (who: string, text: string) => ab(who, "wait", "--text", text, "--timeout", "20000");
/**
 * `find` that waits up to 10 s for its element. Text alone is no sign the element is usable: on a full page load the
 * screens render behind the inert loading cover (apps/app/app/_layout.tsx) and remount when the person's language
 * arrives, so `see` can match text whose field is not reachable yet (slow CI runners hit that gap). A button is also
 * disabled while the action before it still runs.
 */
async function find(who: string, ...args: string[]) {
  for (let i = 0; ; i++) {
    try {
      return await ab(who, "find", ...args);
    } catch (e) {
      if (i === 20 || !/No element found|none match name|is covered by|is disabled/.test(String(e))) throw e;
      await Bun.sleep(500);
    }
  }
}
const press = (who: string, name: string) => find(who, "role", "button", "click", "--name", name);
const type = (who: string, label: string, value: string) =>
  find(who, "role", "textbox", "fill", value, "--name", label);
/** An entry of the avatar's menu (W6.0: Admin and "Sign in a TV" live there). */
async function menu(who: string, person: string, item: string) {
  // The remount (see `find`) closes a menu opened just before it: then it is opened again.
  for (let i = 0; ; i++) {
    await press(who, en.profileMenu.replace("{{name}}", person));
    try {
      await ab(who, "wait", "[role=menuitem]", "--timeout", "3000");
      return await ab(who, "find", "role", "menuitem", "click", "--name", item);
    } catch (e) {
      if (i === 4) throw e;
    }
  }
}
const shot = (who: string, name: string) => (shots ? ab(who, "screenshot", join(shots, `${name}.png`)) : undefined);

let started = Date.now();
const steps: string[] = [];
const step = (what: string) => {
  const line = `${((Date.now() - started) / 1000).toFixed(1).padStart(6)} s  ${what}`;
  steps.push(line);
  console.log(`✓ ${line}`);
};

function build(cmd: string[], cwd: string) {
  const r = Bun.spawnSync(cmd, { cwd, stdout: "inherit", stderr: "inherit" });
  if (r.exitCode !== 0) throw new Error(`${cmd.join(" ")} failed`);
}

async function main() {
  if (
    await fetch("http://127.0.0.1:7787/api/v1/health").then(
      () => true,
      () => false,
    )
  )
    throw new Error("port 7787 is in use: stop the other server first");
  if (shots) mkdirSync(shots, { recursive: true });
  if (!process.env.E2E_NO_BUILD) {
    build(["bun", "run", "export:web"], join(root, "apps/app"));
    build(["bun", "build.ts"], join(root, "apps/tv-web"));
  }

  // 1. A fresh install: an empty schema, an empty data folder with one media folder. The clock starts here.
  started = Date.now();
  await sql.unsafe(`CREATE SCHEMA "${schema}"`);
  // The household's real layout (staging mounts the same four roots): de/en/it in each, plus folders that are no
  // library (media-mcp's trash, scripts). Every folder holds a file, so setup offers it.
  for (const r of ["movies-nas", "tv-nas", "movies-one18T", "tv-one18T"])
    for (const d of ["de", "en", "it", "trash", ...(r === "movies-nas" ? ["scripts"] : [])]) {
      mkdirSync(join(data, "media", r, d), { recursive: true });
      writeFileSync(join(data, "media", r, d, "x.mkv"), "x");
    }
  server = Bun.spawn(["bun", "main.ts"], {
    cwd: join(root, "servers/catodi"),
    env: {
      ...process.env,
      CATODI_DATA: data,
      CATODI_MEDIA: join(data, "media"),
      DATABASE_URL: `${DB}?search_path=${schema}`,
      // As staging does: the log then prints the full setup link (W5.0c).
      CATODI_PUBLIC_URL: "http://127.0.0.1:7787",
    },
    stdout: "pipe",
    stderr: "inherit",
  });
  const reader = (server.stdout as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  let log = "";
  let link = "";
  for (const end = Date.now() + 60_000; !(link && log.includes('"listening"')) && Date.now() < end; ) {
    const { value, done } = await reader.read();
    if (done) break;
    log += decoder.decode(value);
    link = /"msg":"Set up Catodi: (http[^"]+\/setup#code=[0-9a-z]{8})"/.exec(log)?.[1] ?? "";
  }
  if (!link) throw new Error(`no setup link in the server log:\n${log}`);
  void (async () => {
    // Keep draining so the server never blocks on stdout; no line may hold a token.
    for (let r = await reader.read(); !r.done; r = await reader.read()) leaks(decoder.decode(r.value));
  })();
  leaks(log.replace(link, ""));
  step(`server up; the log printed ${link.replace(/#.*/, "#code=…")}`);

  // 2. The admin opens the link from the log and answers the three questions.
  await ab("anna", "open", link);
  await see("anna", en.setupCode);
  await press("anna", en.continue);
  await see("anna", en.yourName);
  await type("anna", en.yourName, "Anna");
  await type("anna", en.password, "a good password");
  await press("anna", `${en.language}:`);
  await ab("anna", "wait", "[role=menuitemradio]");
  await ab("anna", "find", "role", "menuitemradio", "click", "--name", "English");
  // Nothing to untick: six suggested libraries are ticked (each language of a kind across both disks), never the
  // parents, trash or scripts.
  const ticked = await ab(
    "anna",
    "eval",
    `[...document.querySelectorAll('[role="checkbox"][aria-checked="true"]')].map((e) => e.getAttribute("aria-label") || e.textContent).join("|")`,
  );
  const n = ticked.replace(/^"|"$/g, "").split("|").filter(Boolean).length;
  if (n !== 6) throw new Error(`setup ticked ${n} libraries, expected the 6 suggested ones: ${ticked}`);
  await shot("anna", "1-setup");
  await press("anna", en.setupFinish);
  // Home, signed in. Not the empty "Welcome" state: the libraries hold files, so home shows them.
  await see("anna", en.navHome);
  if ((await ab("anna", "get", "url")).includes("#")) throw new Error("the setup code stayed in the address bar");
  const libs = await until(
    "anna",
    "the libraries",
    `(() => { const x = new XMLHttpRequest(); x.open("GET", "/api/v1/libraries", false); x.send(); return x.status === 200 ? JSON.parse(x.responseText).items.map((l) => l.name).sort().join(",") : ""; })()`,
  );
  if (
    libs !==
    "Movies · Deutsch,Movies · English,Movies · Italiano,TV shows · Deutsch,TV shows · English,TV shows · Italiano"
  )
    throw new Error(`setup made the wrong libraries: ${libs}`);
  step("Anna is the admin");

  // 2b. Admin → Libraries (W5.0a): remove a library (after the confirmation), add it back with the same picker,
  // rename it. The first row is "Movies · Deutsch" (libraries come by name).
  const names = (js = "") =>
    until(
      "anna",
      "the library names",
      `(() => { const x = new XMLHttpRequest(); x.open("GET", "/api/v1/libraries", false); x.send(); const n = JSON.parse(x.responseText).items.map((l) => l.name).sort().join(","); return ${js || "n"}; })()`,
    );
  await ab("anna", "open", `${new URL(link).origin}/admin/libraries`);
  await see("anna", "TV shows · Italiano");
  await press("anna", en.remove);
  await press("anna", en.confirmYes);
  await names(`!n.includes("Movies · Deutsch") && n`);
  await press("anna", en.libraryAdd);
  await see("anna", en.pickerSuggested);
  await press("anna", en.libraryAddPicked);
  await names(`n.split(",").length === 6 && n`);
  await press("anna", en.libraryChange);
  await see("anna", en.libraryFolders);
  await type("anna", en.pickerName, "Filme");
  await press("anna", en.save);
  const renamed = await names(`n.includes("Filme") && n`);
  if (renamed.split(",").length !== 6) throw new Error(`the admin page left the wrong libraries: ${renamed}`);
  await shot("anna", "1b-libraries");
  step("Anna removed, added back and renamed a library");
  await ab("anna", "open", `${new URL(link).origin}/`);
  await see("anna", en.navHome);

  // 3. She makes an invite; Bruno opens it in his own browser and joins.
  await menu("anna", "Anna", en.adminTitle);
  await see("anna", en.inviteSomeone);
  await press("anna", en.inviteSomeone);
  await press("anna", en.inviteMake);
  await see("anna", en.linkOnce);
  const invite = await ab("anna", "get", "text", '[data-testid="once-link"]');
  if (!new URL(invite).hash.startsWith("#t=")) throw new Error(`the invite link holds no fragment token: ${invite}`);
  await shot("anna", "2-invite");
  await ab("bruno", "open", invite);
  await see("bruno", "Anna");
  await type("bruno", en.yourName, "Bruno");
  await press("bruno", en.joinButton);
  await see("bruno", en.navHome);
  step("Bruno joined by invite");

  // 4. The TV app (tv-web as the server serves it) offers its own origin's server quietly, and shows a code.
  await ab("tv", "open", `${new URL(link).origin}/tv/`);
  await ab("tv", "set", "viewport", "1920", "1080");
  await ab("tv", "eval", "localStorage.clear()");
  await ab("tv", "reload");
  // The start screen (D23, D28) shows the server found as one option above the address field: one press picks it.
  await until(
    "tv",
    "the found server",
    `(document.querySelector(".suggest") || {}).click && (document.querySelector(".suggest").click(), true)`,
  );
  const code = await until("tv", "the TV code", `(document.querySelector("[data-code]") || {}).textContent`);
  await shot("tv", "3-tv-code");
  step(`the TV found the server and shows ${code}`);

  // 5. Bruno approves it on his phone; the TV signs in as Bruno.
  await menu("bruno", "Bruno", en.approveTvTitle);
  await see("bruno", en.approveTvCodeLabel);
  await type("bruno", en.approveTvCodeLabel, code);
  await press("bruno", en.continue);
  await see("bruno", "TV browser");
  await press("bruno", en.approve);
  await see("bruno", en.approveTvDone);
  // The TV's home: the code screen is gone and the library's rows show (not the empty "Hello" state: there are files).
  await until(
    "tv",
    "the TV's home",
    `!document.querySelector("[data-code]") && !!document.querySelector("[data-card], .card, [class*=card]")`,
  );
  await shot("tv", "4-tv-home");
  step("the TV is signed in as Bruno");

  const took = Date.now() - started;
  if (took > BUDGET_MS) throw new Error(`took ${(took / 1000).toFixed(0)} s, over the 5-minute budget`);
}

/** Evaluates `js` in `who`'s page until it returns something truthy, as text. */
async function until(who: string, what: string, js: string, timeoutMs = 30_000): Promise<string> {
  for (const end = Date.now() + timeoutMs; ; await Bun.sleep(250)) {
    const v = (await ab(who, "eval", js)).replace(/^"|"$/g, "");
    if (v && v !== "null" && v !== "false" && v !== "undefined") return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
  }
}

/** The request log may name paths, never a Catodi token or an invite or recovery fragment. */
function leaks(text: string) {
  const hit = /ctk_[a-z]_[A-Za-z0-9_-]{20,}|#t=|#code=/.exec(text);
  if (hit) problems.push(`the server log holds a secret: …${text.slice(Math.max(0, hit.index - 40), hit.index + 20)}…`);
}

const schema = `w1_10_e2e_${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
const sql = new Bun.SQL(DB, { max: 1 });
const data = mkdtempSync(join(tmpdir(), "catodi-e2e-"));
const problems: string[] = [];
let server: ReturnType<typeof Bun.spawn> | undefined;
let failed: unknown = null;
try {
  await main();
} catch (e) {
  failed = e;
} finally {
  // On a failure every browser leaves a screenshot of what it showed, so the cause is visible, not guessed.
  if (failed && shots)
    for (const who of ["anna", "bruno", "tv"]) await Promise.resolve(shot(who, "failed")).catch(() => "");
  if (failed)
    for (const who of ["anna", "bruno", "tv"]) {
      const errs = await ab(who, "errors").catch(() => "");
      if (errs.trim()) console.error(`${who} page errors:\n${errs}`);
    }
  for (const who of ["anna", "bruno", "tv"]) await ab(who, "close").catch(() => "");
  server?.kill();
  await server?.exited;
  await sql.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  await sql.close();
  rmSync(data, { recursive: true, force: true });
}
if (failed) console.error(`✗ onboarding e2e: ${failed instanceof Error ? failed.message : failed}`);
for (const p of problems) console.error(`✗ ${p}`);
if (!failed && !problems.length)
  console.log(`onboarding e2e: passed in ${((Date.now() - started) / 1000).toFixed(1)} s`);
process.exit(failed || problems.length ? 1 : 0);
