// `bun run e2e`: tv-web's sign-in driven end to end in Chromium against a real dev server (roadmap W1.9).
// Starts `servers/catodi/main.ts` on :7787 with a throwaway Postgres schema, makes the admin through the setup link
// from the log, serves dist/web from another origin (so CORS is exercised like file:// on the TV), and drives the
// page with agent-browser: the code screen shows a code and a QR → the admin approves it via the API → the profile
// picker → a PIN profile by remote keys → home; a reload goes straight back in with the stored token; sign-out from
// the avatar's panel ends the session and shows a new code.
//
//   TEST_DATABASE_URL=postgres://…   (default: the shared test Postgres)
//   SHOTS=<dir>                      also save screenshots there
//
// Needs agent-browser and Chromium on PATH and port 7787 free. Not part of `bun test`: W1.10 folds it into tools/e2e.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const API = "http://127.0.0.1:7787";
const DB = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
const SESSION = "catodi-w1-9-tvweb-e2e";
const dir = import.meta.dir;
const shots = process.env.SHOTS;

const schema = `w1_9_tvweb_e2e_${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
const sql = new Bun.SQL(DB);
const data = mkdtempSync(join(tmpdir(), "catodi-tv-e2e-"));
mkdirSync(join(data, "media"));
let server: ReturnType<typeof Bun.spawn> | undefined;
let web: ReturnType<typeof Bun.serve> | undefined;

async function ab(...cmd: string[]): Promise<string> {
  const p = Bun.spawn(["agent-browser", "--session", SESSION, ...cmd], { stdout: "pipe", stderr: "pipe" });
  const [out, err] = [await new Response(p.stdout).text(), await new Response(p.stderr).text()];
  if ((await p.exited) !== 0) throw new Error(`agent-browser ${cmd.join(" ")}: ${err || out}`);
  return out.trim();
}
/** Evaluates `js` in the page until it returns something truthy (as text). */
async function until(what: string, js: string, timeoutMs = 20_000): Promise<string> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = (await ab("eval", js)).replace(/^"|"$/g, "");
    if (v && v !== "null" && v !== "false" && v !== "undefined") return v;
    if (Date.now() > end)
      throw new Error(`timed out waiting for ${what}; page says: ${await ab("get", "text", "main")}`);
    await Bun.sleep(250);
  }
}
const text = (s: string) => `document.querySelector("main").textContent.includes(${JSON.stringify(s)})`;
const shot = (name: string) => (shots ? ab("screenshot", join(shots, `${name}.png`)) : Promise.resolve(""));

async function api<T>(path: string, token: string, body?: unknown): Promise<T> {
  const r = await fetch(API + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`${path}: ${r.status} ${await r.text()}`);
  return (r.status === 204 ? undefined : await r.json()) as T;
}

async function main() {
  await sql.unsafe(`CREATE SCHEMA "${schema}"`);
  if (shots) mkdirSync(shots, { recursive: true });

  // 1. The dev server, and the setup code from its log.
  server = Bun.spawn(["bun", "main.ts"], {
    cwd: join(dir, "../../servers/catodi"),
    env: {
      ...process.env,
      CATODI_DATA: data,
      CATODI_MEDIA: join(data, "media"),
      DATABASE_URL: `${DB}?search_path=${schema}`,
    },
    stdout: "pipe",
    stderr: "inherit",
  });
  let log = "";
  const reader = (server.stdout as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  let code = "";
  for (const end = Date.now() + 30_000; !(code && log.includes('"listening"')) && Date.now() < end; ) {
    const { value, done } = await reader.read();
    if (done) break;
    log += decoder.decode(value);
    code = (/\/setup#code=([0-9a-z]{8})/.exec(log) || [])[1] || "";
  }
  if (!code) throw new Error(`no setup code in the server log:\n${log}`);
  void (async () => {
    while (!(await reader.read()).done) {} // keep draining so the server never blocks on stdout
  })();

  // 2. The admin, and a second profile with a PIN so the picker shows.
  const setup = await fetch(`${API}/api/v1/setup`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      code,
      name: "Anna",
      password: "a good password",
      language: "en",
      libraries: [],
      device: { name: "Anna's phone", platform: "ios", appVersion: "0.1.0" },
    }),
  });
  const admin = ((await setup.json()) as { token: string }).token;
  if (!admin) throw new Error(`setup failed: ${setup.status}`);
  await api("/api/v1/profiles", admin, { name: "Guest", pin: "1234" });

  // 3. tv-web, built and served from its own origin.
  const build = Bun.spawnSync(["bun", "build.ts"], { cwd: dir, stdout: "inherit", stderr: "inherit" });
  if (build.exitCode !== 0) throw new Error("tv-web build failed");
  web = Bun.serve({
    port: 0,
    fetch: (req) => {
      const path = new URL(req.url).pathname;
      const file = Bun.file(join(dir, "dist/web", path === "/" ? "index.html" : path));
      return file.exists().then((ok) => (ok ? new Response(file) : new Response("", { status: 404 })));
    },
  });
  const page = `http://127.0.0.1:${web.port}/`;

  // 4. Chromium: remember the server (as a TV does after its first sweep), then load.
  await ab("open", page);
  await ab("set", "viewport", "1920", "1080");
  await ab("eval", `localStorage.clear(); localStorage.setItem("catodi.server", ${JSON.stringify(API)})`);
  await ab("reload");
  const shown = await until("the code", `(document.querySelector("[data-code]") || {}).textContent`);
  const tvCode = shown.replace(/\D/g, "");
  if (!/^\d{8}$/.test(tvCode)) throw new Error(`bad code on screen: ${shown}`);
  await until("the QR", `document.querySelector("svg[role=img] path").getAttribute("d").length > 100`);
  await shot("1-code");
  console.log(`✓ code screen shows ${shown} with a QR`);

  // 5. The admin approves it as a signed-in phone would.
  const pending = await api<{ name: string; platform: string }>(`/api/v1/device-codes/${tvCode}`, admin);
  if (pending.name !== "TV browser") throw new Error(`unexpected device: ${JSON.stringify(pending)}`);
  await api(`/api/v1/device-codes/${tvCode}/approve`, admin, {});
  await until("the profile picker", text("Who is watching?"), 15_000);
  await shot("2-profiles");
  console.log("✓ approved; the profile picker shows");

  // 6. Remote keys: right to Guest, OK, the PIN on the keypad's number keys (sent after a short rest), wrong first.
  await until("focus on a profile", `document.activeElement.classList.contains("face")`);
  await ab("press", "ArrowRight");
  const focused = await ab("eval", "document.activeElement.textContent");
  if (!focused.includes("Guest")) throw new Error(`focus is on ${focused}, not Guest`);
  await ab("press", "Enter");
  // The pad listens for the number keys from the effect that also focuses its 5: digits sent before that are lost.
  await until("the PIN pad", `document.activeElement.getAttribute("data-key") === "pin/5"`);
  await shot("3-pin");
  for (const d of "9999") await ab("press", d);
  await until("the wrong-PIN message", text("The PIN is wrong."));
  if ((await ab("eval", `document.querySelectorAll(".pinpad .dots .on").length`)) !== "0")
    throw new Error("a wrong PIN left its dots");
  for (const d of "1234") await ab("press", d);
  await until("home under the menu", `document.querySelector(".tvmenu [data-key='menu/avatar']")`);
  // The home screen route answered across origins (CORS), with the empty library's message.
  await until("the empty home", text("Nothing to watch here yet."));
  await shot("4-home");
  console.log("✓ PIN profile picked by remote keys (a wrong PIN first)");

  // 7. The TV is one of Anna's devices, and a restart signs straight back in.
  const devices = await api<{ items: { name: string }[] }>("/api/v1/me/devices", admin);
  if (!devices.items.some((d) => d.name === "TV browser")) throw new Error("the TV is not in Anna's devices");
  await ab("reload");
  await until("the picker after a reload", text("Who is watching?"));
  console.log("✓ listed in Anna's devices; a reload goes straight to the picker");

  // 8. Sign-out from the avatar's panel (TvSignOut): "Abbrechen" first, then "Abmelden" ends the session on the
  // server and the TV shows a new code.
  await ab("press", "Enter");
  await until("home", `document.querySelector(".tvmenu [data-key='menu/avatar']")`);
  const token = await ab(
    "eval",
    `Object.keys(localStorage).filter(function(k){return k.indexOf("catodi.token.")===0}).map(function(k){return localStorage.getItem(k)})[0]`,
  );
  await ab("focus", "[data-key='menu/avatar']");
  await ab("press", "Enter");
  await until("the profile panel", `document.activeElement.getAttribute("data-key") === "me/switch"`);
  await shot("5-profile-panel");
  await ab("focus", "[data-key='me/signout']");
  await ab("press", "Enter");
  await until("sign-out with Cancel focused", `document.activeElement.getAttribute("data-key") === "signout/cancel"`);
  await shot("6-sign-out");
  await ab("press", "ArrowRight");
  await ab("press", "Enter");
  await until("a new code", `document.querySelector("[data-code]")`);
  const me = await fetch(`${API}/api/v1/me`, { headers: { authorization: `Bearer ${token.replace(/^"|"$/g, "")}` } });
  if (me.status !== 401) throw new Error(`the old session still works after sign-out: ${me.status}`);
  console.log("✓ signed out from the avatar's panel: the session ended on the server, a new code shows");
}

let failed = false;
try {
  await main();
  console.log("tv-web e2e: passed");
} catch (e) {
  failed = true;
  console.error(`✗ tv-web e2e: ${(e as Error).message}`);
} finally {
  await ab("close").catch(() => "");
  web?.stop(true);
  server?.kill();
  await server?.exited;
  await sql.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  await sql.close();
  rmSync(data, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
