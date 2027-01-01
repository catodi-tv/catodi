// Android TV and phone emulator tour (W11.7). Boots the `catodi-emu` image, one emulator at a time (tv, then phone),
// installs the x86_64 APK from build-apks.sh, drives the app with adb (keys, taps, text) and writes one screenshot per
// step plus report.md into .artifacts/emu-tour/<device>/ (EMU_OUT).
//   bun tools/emu-tour/tour.ts [tv] [phone] [--nav gesture|3button|both]     (default: tv and phone, both nav modes)
//   bun tools/emu-tour/tour.ts music [--nav …]                                (alone: its own server)
// A failing check, a crash or a broken-off tour fails the run (exit 1, FAILED at the top of report.md); a step that
// cannot run here for a stated reason is a `skip`, never a silent note.
// The phone checks (geometry, scrubber hold, jank) run in each navigation mode on one boot, the overlay switched.
//
// Rendering is on the host GPU, never the CPU: `emulator -gpu host` with the NVIDIA runtime and /dev/dri, as a window
// on the desktop through XWayland (the socket and the login's cookie; the owner watches it), or headless with
// `EMU_HEADLESS=1` (`-no-window`; GLX still needs the X connection for its context). The tour proves the GPU path (the emulator log names the vendor, nvidia-smi lists the qemu process)
// and aborts rather than fall back to swiftshader, lavapipe or any other CPU renderer.
//
// The server is local: server.ts (the e2e server, fake TMDB, generated fixtures, the account Anna) runs in this
// container and the emulator container shares its network, so the emulator reaches it as 10.0.2.2. No staging, no
// real media, no credentials.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Box,
  boxDiff,
  clearKeys,
  focusedOn,
  gfxinfo,
  gfxLine,
  insetFaults,
  JANK,
  JANK_TV,
  jankFault,
  type Media,
  mediaSession,
  mid,
  nodes,
  overlaps,
  PAUSED,
  PLAYING,
  positionAt,
  positionLabel,
  railSwipeXs,
  rowShare,
  scrubHoldFault,
  shownTimes,
  type UiNode,
} from "./parse.ts";

const root = join(import.meta.dir, "..", "..");
const out = process.env.EMU_OUT ?? join(root, ".artifacts/emu-tour");
const CTR = process.env.EMU_NAME ?? "catodi-w12-5-emu";
let SERVER = ""; // what the emulator types: http://10.0.2.2:<port>
let API = ""; // what this process calls: http://127.0.0.1:<port>
let SPEAKER = ""; // music: what the lab speaker was asked (music-server.ts)
let PKG = "tv.catodi.app";
// Cores 0-15 are the full check's slots (tools/check/full-check.sh); the emulator and its server share 16-19.
const CORES = process.env.EMU_CORES ?? "16-19";
// Two emulators can share this network namespace (dev.sh's defaults to 5554): this one has its own console port and
// every adb call names it, so the tour never drives the wrong device.
const EMU_PORT = process.env.EMU_PORT ?? "5584";
const SERIAL = `emulator-${EMU_PORT}`;
type Nav = "gesture" | "3button";
const args = process.argv.slice(2);
const navArg =
  args.find((a) => a.startsWith("--nav="))?.slice(6) ??
  (args.includes("--nav") ? args[args.indexOf("--nav") + 1] : "both");
if (!["gesture", "3button", "both"].includes(navArg ?? "")) throw new Error("--nav gesture|3button|both");
const NAVS: Nav[] = navArg === "both" ? ["gesture", "3button"] : [navArg as Nav];

const run = (args: string[]) => {
  const p = Bun.spawnSync(args, { stdout: "pipe", stderr: "pipe", timeout: 60000 });
  return { ok: p.exitCode === 0, out: p.stdout.toString(), err: p.stderr.toString(), raw: p.stdout };
};
const docker = (...a: string[]) => run(["docker", ...a]);
const adb = (...a: string[]) => run(["docker", "exec", CTR, "adb", "-s", SERIAL, ...a]);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// --- the local server -----------------------------------------------------------------------------------------
type Account = { user: string; password: string };
const local: { proc?: { kill(): void } } = {};
async function startServer(script = "server.ts"): Promise<Account> {
  const dir = mkdtempSync(join(tmpdir(), "catodi-emu-state-"));
  const file = join(dir, "state.json");
  local.proc = Bun.spawn(["taskset", "-c", CORES, "bun", join(import.meta.dir, script), file], {
    stdout: "inherit",
    stderr: "inherit",
  });
  for (let i = 0; !existsSync(file); i++) {
    if (i === 100) throw new Error("the local server did not come up in 5 minutes");
    await sleep(3000);
  }
  const st = JSON.parse(readFileSync(file, "utf8")) as {
    url: string;
    port: string;
    name: string;
    password: string;
    speaker?: string;
  };
  rmSync(dir, { recursive: true, force: true });
  API = st.url;
  SPEAKER = st.speaker ?? "";
  SERVER = `http://10.0.2.2:${st.port}`;
  return { user: st.name, password: st.password };
}

async function signInToken(c: Account): Promise<string> {
  const r = await fetch(`${API}/api/v1/auth/password`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      name: c.user,
      password: c.password,
      device: { name: "emu-tour", platform: "other", appVersion: "0.0.1" },
    }),
  });
  if (!r.ok) throw new Error(`sign-in ${r.status}: ${await r.text()}`);
  return ((await r.json()) as { token: string }).token;
}

// --- emulator container ----------------------------------------------------------------------------------------
function xMounts(): string[] {
  // The cookie's name changes per login; a throwaway container lists it.
  const ls = docker("run", "--rm", "-v", "/run/user/1000:/r:ro", "--entrypoint", "ls", "catodi-emu:latest", "/r").out;
  const cookie = ls.split("\n").find((n) => n.startsWith("xauth_"));
  if (!cookie) throw new Error("no X cookie in /run/user/1000: the GPU path needs the desktop's XWayland");
  return [
    "-e",
    "DISPLAY=:0",
    "-e",
    "XAUTHORITY=/xa",
    "-v",
    "/tmp/.X11-unix:/tmp/.X11-unix:ro",
    "-v",
    `/run/user/1000/${cookie}:/xa:ro`,
  ];
}

const removeContainer = () => void docker("rm", "-f", CTR);

async function boot(avd: "tv" | "phone"): Promise<string> {
  removeContainer();
  const start = docker(
    "run",
    "-d",
    "--name",
    CTR,
    "--gpus",
    "all",
    "-e",
    "NVIDIA_DRIVER_CAPABILITIES=all",
    "--device",
    "/dev/kvm",
    "--device",
    "/dev/dri",
    // Its own adb server: the network namespace is shared with dev.sh's emulators, and a server started in another
    // container holds another key ("unauthorized").
    "-e",
    `ANDROID_ADB_SERVER_PORT=${Number(EMU_PORT) + 30000}`,
    "--network",
    `container:${process.env.HOSTNAME ?? run(["hostname"]).out.trim()}`,
    "--cpuset-cpus",
    CORES,
    "--memory",
    "10g",
    ...xMounts(),
    "-v",
    `${root}:/work:ro`,
    "--entrypoint",
    "sleep",
    "catodi-emu:latest",
    "infinity",
  );
  if (!start.ok) throw new Error(`container: ${start.err}`);
  // hw.keyboard=yes, or neither the keyboard nor the D-pad reach the device (W7.8 finding).
  const cfg = `~/.android/avd/${avd}.avd/config.ini`;
  docker("exec", CTR, "sh", "-c", `grep -q '^hw.keyboard=yes' ${cfg} || echo hw.keyboard=yes >> ${cfg}`);
  docker(
    "exec",
    "-d",
    CTR,
    "sh",
    "-c",
    // With audio: Music's engine and its media session run as on a phone.
    `emulator -avd ${avd} -port ${EMU_PORT} ${process.env.EMU_HEADLESS ? "-no-window" : ""} -no-snapshot -gpu host -no-boot-anim >/tmp/emu.log 2>&1`,
  );
  for (let i = 0; ; i++) {
    await sleep(3000);
    if (adb("shell", "getprop", "sys.boot_completed").out.trim() === "1") break;
    if (i === 119) throw new Error("emulator did not boot in 6 minutes");
  }
  const log = docker("exec", CTR, "cat", "/tmp/emu.log").out;
  const smi = docker("exec", CTR, "nvidia-smi", "--query-compute-apps=name", "--format=csv,noheader").out;
  const vendor = log.match(/Graphics Adapter Vendor (.*)/)?.[1] ?? "unknown";
  if (!/nvidia/i.test(vendor) || !/qemu/.test(smi))
    throw new Error(`not rendering on the GPU: vendor "${vendor}", nvidia-smi "${smi.trim()}"`);
  // Portrait, whatever the sensor says: the taps below are portrait coordinates (a screen can still ask for landscape).
  adb("shell", "settings", "put", "system", "accelerometer_rotation", "0");
  adb("shell", "settings", "put", "system", "user_rotation", "0");
  // Gboard's stylus handwriting took adb's taps for a pen (its tutorial over the sign-in, doubled text; dev.sh).
  adb("shell", "settings", "put", "secure", "stylus_handwriting_enabled", "0");
  // Android's one-time "Viewing full screen" hint covered the player on a fresh install and ate every tap and dump.
  adb("shell", "settings", "put", "secure", "immersive_mode_confirmations", "confirmed");
  return `host GPU, emulator vendor "${vendor}", nvidia-smi lists ${smi.trim().split("\n")[0]?.split("/").pop()}`;
}

// --- driving ---------------------------------------------------------------------------------------------------
/** ok; fail: a check failed (or a crash); stop: the tour could not go on; skip: cannot run here, the note says why. */
type Status = "ok" | "fail" | "stop" | "skip";
type Step = { n: number; name: string; status: Status; note: string; shot: string; texts: string[] };
let dir = out;
const steps: Step[] = [];
const bad = (s: Step) => s.status === "fail" || s.status === "stop";

/**
 * The screen from uiautomator, or null when it could not tell: it gives up ("could not get idle state") while
 * something animates, such as a playing scrubber. The old file goes first, so a failed dump never reads as the screen
 * before; null is "unknown", never an empty screen.
 */
function dumpOrNull(): string | null {
  for (let i = 0; i < 4; i++) {
    adb("shell", "rm", "-f", "/sdcard/ui.xml");
    adb("shell", "uiautomator", "dump", "/sdcard/ui.xml");
    const xml = adb("shell", "cat", "/sdcard/ui.xml").out;
    if (xml.includes("</hierarchy>")) return xml;
    Bun.sleepSync(700);
  }
  return null;
}
/** For lookups only (a failed dump finds nothing); checks that something is absent use dumpOrNull. */
const dump = () => dumpOrNull() ?? "";
const labels = (xml: string) => [...new Set(nodes(xml).map((n) => n.label))].filter(Boolean);
const texts = (): string[] => labels(dump());
const UNKNOWN = "uiautomator could not read the screen (unknown)";

/** A crash or ANR since the last look; the crash buffer is cleared so each one fails one step. */
function crashes(): string {
  const c = adb("logcat", "-d", "-b", "crash", "-t", "20")
    .out.split("\n")
    .filter((l) => /FATAL|ANR/.test(l))
    .join(" ")
    .slice(0, 200);
  if (c) adb("logcat", "-b", "crash", "-c");
  return c;
}

/**
 * A screenshot and the screen's labels as one report row. `test` checks the dumped screen and returns what is wrong
 * ("" when right); a failed dump fails it as unknown.
 */
function shot(name: string, note = "", status: Status = "ok", test?: (xml: string) => string): Step {
  // The emulator aborts now and then in the X connection (xcb assertion, seen in tests): the device is retried.
  if (!adb("get-state").out.includes("device"))
    throw new Error(`EMULATOR_DIED ${docker("exec", CTR, "tail", "-n", "2", "/tmp/emu.log").out.trim()}`);
  const n = steps.length + 1;
  const file = `${String(n).padStart(2, "0")}-${name}.png`;
  writeFileSync(
    join(dir, file),
    Bun.spawnSync(["docker", "exec", CTR, "adb", "-s", SERIAL, "exec-out", "screencap", "-p"], { stdout: "pipe" })
      .stdout,
  );
  const xml = dumpOrNull();
  const fault = test ? (xml === null ? UNKNOWN : test(xml)) : "";
  const crash = crashes();
  const s: Step = {
    n,
    name,
    status: crash || fault ? "fail" : status,
    note: [fault || note, crash && `CRASH ${crash}`].filter(Boolean).join(" "),
    shot: file,
    texts: xml === null ? ["(uiautomator could not dump)"] : labels(xml),
  };
  steps.push(s);
  console.log(`${n} ${name} ${s.status} ${s.note}`);
  return s;
}
/** A row for a check that is true or not, with what it saw. */
const check = (name: string, fault: string, info = "") => shot(name, fault || info, fault ? "fail" : "ok");

const key = (...k: string[]) => {
  for (const x of k) adb("shell", "input", "keyevent", x);
};
const KEY = {
  up: "KEYCODE_DPAD_UP",
  down: "KEYCODE_DPAD_DOWN",
  left: "KEYCODE_DPAD_LEFT",
  right: "KEYCODE_DPAD_RIGHT",
  ok: "KEYCODE_DPAD_CENTER",
  back: "KEYCODE_BACK",
  enter: "KEYCODE_ENTER",
};
const type = (t: string) => adb("shell", "input", "text", t.replace(/ /g, "%s"));
const has = (re: RegExp) => texts().some((t) => re.test(t));
const tap = (x: number, y: number) => adb("shell", "input", "tap", String(x | 0), String(y | 0));
const swipe = (x1: number, y1: number, x2: number, y2: number, ms = 300) =>
  adb("shell", "input", "swipe", ...[x1, y1, x2, y2, ms].map((v) => String(v | 0)));
/** One part of a held touch: DOWN, then MOVEs, then UP, across several adb calls (screenshots in between). */
const motion = (a: "DOWN" | "MOVE" | "UP", x: number, y: number) =>
  adb("shell", "input", "motionevent", a, String(x | 0), String(y | 0));

/** The node whose text or description matches: a touchable one first ("Sign in" is a heading and the button). */
function find(re: RegExp, xml = dump()): UiNode | undefined {
  const hit = nodes(xml).filter((n) => re.test(n.label) && !/EditText/.test(n.cls));
  return hit.find((n) => n.interactive) ?? hit[0];
}
/** Taps the node whose text or description matches; false when none does. */
function tapText(re: RegExp): boolean {
  const n = find(re);
  if (n) tap(...mid(n.box));
  return !!n;
}

/** Taps the n-th text field (React Native renders them as EditText). */
function tapField(n = 0): boolean {
  const f = nodes(dump()).filter((x) => /EditText/.test(x.cls))[n];
  if (f) tap(...mid(f.box));
  return !!f;
}

/**
 * Types into the n-th text field and reads it back: a first run's phone sign-in lost the typed name (the field still
 * empty, the password typed into the next one), so "home" was shot on the sign-in page. A secret field reads back
 * masked; it only has to be non-empty. One retry, on an emptied field (else it types after what the first try left),
 * then false.
 */
async function fillField(n: number, text: string, secret = false): Promise<boolean> {
  const shown = () => nodes(dump()).filter((x) => /EditText/.test(x.cls))[n]?.label ?? "";
  for (let i = 0; i < 2; i++) {
    tapField(n);
    await sleep(500);
    if (i > 0) {
      adb("shell", "input", "keyevent", ...clearKeys(shown()));
      await sleep(300);
    }
    const before = shown();
    type(text);
    await sleep(500);
    const now = shown();
    if (secret ? now !== before : now === text) return true;
  }
  // Which editor the keyboard writes to (INFRA-32; it has not reproduced by hand): the few lines that say so.
  const ime = adb("shell", "dumpsys", "input_method").out.split("\n");
  const keep = ime.filter((l) =>
    /mServedView|mNextServedView|mInputShown|mCurrentEditorInfo|packageName=tv\.catodi/.test(l),
  );
  writeFileSync(join(dir, "sign-in-ime.txt"), `${keep.join("\n")}\n`);
  return false;
}

/** Closes the keyboard only when it is up (Back with none open would leave the app). */
const hideKeyboard = () => {
  if (/mInputShown=true/.test(adb("shell", "dumpsys", "input_method").out)) key(KEY.back);
};

function install(apk: string, app = "app") {
  const r = adb("install", "-r", "-g", `/work/apps/${app}/dist/native/${apk}`);
  if (!r.ok || !/Success/.test(r.out)) throw new Error(`install ${apk}: ${r.out}${r.err}`);
  adb("logcat", "-c");
  adb("logcat", "-b", "crash", "-c");
  adb(
    "shell",
    "monkey",
    "-p",
    PKG,
    "-c",
    "android.intent.category.LAUNCHER",
    "-c",
    "android.intent.category.LEANBACK_LAUNCHER",
    "1",
  );
}

// --- phone geometry, navigation modes, jank ----------------------------------------------------------------------
const NAV_OVERLAY = { gesture: "gestural", "3button": "threebutton" } as const;

/** Switches the phone's navigation mode (the overlay) and waits for System UI and the app to lay out again. */
async function setNav(mode: Nav) {
  const pkg = `com.android.internal.systemui.navbar.${NAV_OVERLAY[mode]}`;
  adb("shell", "cmd", "overlay", "enable-exclusive", pkg);
  await sleep(4000);
  const on = adb("shell", "cmd", "overlay", "list").out.includes(`[x] ${pkg}`);
  if (!on) check(`nav-${mode}`, `the ${mode} navigation overlay did not turn on`);
}

/**
 * Geometry of the screen as it is now (the owner's phone findings: content under the status and navigation bars): no
 * interactive node overlaps a visible system bar frame (`dumpsys window`), and `need` is on screen.
 */
function insets(name: string, mode: Nav, need: RegExp) {
  const win = adb("shell", "dumpsys", "window").out;
  return shot(`${mode}-${name}`, "", "ok", (xml) => insetFaults(xml, win, need).join("; "));
}

/** Resets the app's frame stats, drives a fixed script, then gates the stats (parse.ts JANK). */
async function jankGate(name: string, drive: () => Promise<string>, limit = JANK) {
  adb("shell", "dumpsys", "gfxinfo", PKG, "reset");
  const driveFault = await drive();
  await sleep(500);
  const g = gfxinfo(adb("shell", "dumpsys", "gfxinfo", PKG).out);
  const fault = [driveFault, g ? jankFault(g, limit) : `no frame stats from dumpsys gfxinfo ${PKG}`]
    .filter(Boolean)
    .join("; ");
  // The stats go along with a failure too: a threshold is set from measured runs.
  return check(name, fault && g ? `${fault} (${gfxLine(g)})` : fault, g ? gfxLine(g) : "");
}

/** Phone Home: three swipes down the page and back, then two through the first rail and back. */
async function homeJank() {
  const rail = nodes(dump()).find((n) => /HorizontalScrollView/.test(n.cls));
  await jankGate("home-jank", async () => {
    for (const [a, b] of [
      [1800, 700],
      [1800, 700],
      [1800, 700],
      [700, 1800],
      [700, 1800],
      [700, 1800],
    ] as const) {
      swipe(540, a, 540, b);
      await sleep(700);
    }
    if (!rail) return "no horizontal rail on Home to swipe";
    const [r, l] = railSwipeXs(rail.box, 1080);
    const y = mid(rail.box)[1];
    for (const [a, b] of [
      [r, l],
      [r, l],
      [l, r],
      [l, r],
    ] as const) {
      swipe(a, y, b, y);
      await sleep(700);
    }
    return "";
  });
  await toFront("home-jank");
}

/**
 * Brings the app back to the front if a step left it (an edge swipe read as Back, a link that opened another app),
 * so the steps after it test the app and not the launcher; that it happened fails a step of its own.
 */
async function toFront(after: string) {
  if (focusedOn(adb("shell", "dumpsys", "window").out, PKG)) return;
  adb(
    "shell",
    "am",
    "start",
    "-a",
    "android.intent.action.MAIN",
    "-c",
    "android.intent.category.LAUNCHER",
    "-n",
    `${PKG}/.MainActivity`,
  );
  await sleep(3000);
  check("back-to-app", `the app was not in front after ${after}: started it again`);
}

// --- the two tours ---------------------------------------------------------------------------------------------
/** The connect screen: type the local server's address (LAN discovery cannot see through the emulator's NAT). */
async function connect(): Promise<boolean> {
  await sleep(8000);
  shot("connect");
  tapField();
  await sleep(1000);
  type(SERVER);
  hideKeyboard();
  await sleep(1000);
  tapText(/^continue$/i);
  await sleep(6000);
  const s = shot("connected", has(/cannot reach/i) ? "Cannot reach your server" : "");
  return !has(/cannot reach/i) && s.texts.length > 0;
}

/** Shows the controls (a tap on the picture), then taps the named control before they fade. */
async function control(re: RegExp): Promise<boolean> {
  if (!tapText(re)) {
    tap(...CENTER);
    await sleep(800);
    if (!tapText(re)) return false;
  }
  await sleep(2500);
  return true;
}
const CENTER: [number, number] = [540, 1200];

/**
 * The player's controls up and paused, returning its scrubber. Paused, because a playing video's clock changes the
 * accessibility tree every half second and uiautomator then never finds the screen idle (its dump waits until the
 * controls hide); paused, the controls stay. A failed dump is read again rather than tapped.
 */
async function showControls(): Promise<UiNode | undefined> {
  key("KEYCODE_MEDIA_PAUSE");
  await sleep(800);
  for (let i = 0; i < 4; i++) {
    const xml = dumpOrNull();
    const bar = xml ? nodes(xml).find((n) => n.label.startsWith("Position")) : undefined;
    if (bar) return bar;
    if (xml !== null) tap(...CENTER);
    await sleep(1200);
  }
}

/** The share of the scrubber's row drawn in amber (its played part), read from a raw screenshot, not the tree. */
const AMBER: [number, number, number] = [246, 182, 72];
/** A raw screencap (16-byte header, then RGBA), for what the tree cannot show. */
const screencap = () =>
  Bun.spawnSync(["docker", "exec", CTR, "adb", "-s", SERIAL, "exec-out", "screencap"], { stdout: "pipe" }).stdout;
const amberAt = (y: number) => rowShare(screencap(), y, AMBER);

/** The code the TV shows ("1234 5678"), approved from here as the signed-in account (what a phone does). */
async function approveCode(acct: Account, texts: string[]): Promise<string> {
  const code = texts.map((t) => t.match(/\b(\d{4}) (\d{4})\b/)).find(Boolean);
  if (!code) return "no code on screen";
  const token = await signInToken(acct);
  const r = await fetch(`${API}/api/v1/device-codes/${code[1]}${code[2]}/approve`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: "{}",
  });
  return r.ok ? "" : `approve ${r.status}`;
}

/** The focused node's label (its own text or description, else its first child's) and bounds; "" when none has it. */
function focused(): string {
  const xml = dump();
  const at = xml.search(/<node [^>]*focused="true"/);
  if (at < 0) return "";
  const own = xml.slice(at).match(/^<node [^>]*?bounds="([^"]+)"/)?.[1] ?? "";
  const label = xml.slice(at, at + 4000).match(/(?:text|content-desc)="([^"]+)"/)?.[1] ?? "?";
  return `${label} ${own}`;
}
/** Whether the player screen is up (its Back and the bar's buttons carry these names). */
const inPlayer = () => /SurfaceView|TextureView/.test(dump());
/** Moves the focus with `step` until its label matches (at most `n` steps); whether it got there. */
function focusTo(re: RegExp, step: string, n = 8): boolean {
  for (let i = 0; i <= n; i++) {
    if (re.test(focused())) return true;
    key(step);
  }
  return false;
}

/**
 * The tv-web Home frame-timing gate: a script whose non-zero exit fails the TV run (CATODI_URL is this tour's server;
 * tv-home-gate.sh brings its own, as tools/e2e/tv-budget.ts does). TV_HOME_GATE= (empty) skips it.
 */
const TV_HOME_GATE = process.env.TV_HOME_GATE ?? "tools/emu-tour/tv-home-gate.sh";
function tvHomeGate() {
  if (!TV_HOME_GATE)
    return void shot("tv-home-timing", "TV_HOME_GATE is empty: the tv-web frame gate is off for this run", "skip");
  const path = join(root, TV_HOME_GATE);
  const p = Bun.spawnSync(["taskset", "-c", CORES, path.endsWith(".sh") ? "sh" : "bun", path], {
    env: { ...process.env, CATODI_URL: API },
    stdout: "pipe",
    stderr: "pipe",
    timeout: 900_000,
  });
  const tail = `${p.stdout}${p.stderr}`.trim().split("\n").slice(-3).join(" / ");
  shot("tv-home-timing", `exit ${p.exitCode}: ${tail}`, p.exitCode === 0 ? "ok" : "fail");
}

async function tvTour(acct: Account) {
  install("catodi-tv.apk");
  // The real density of a 1080p Android TV (320 dpi, 960 dp): the app's TV stage (ui-core Stage) lays out at 1920.
  const density = adb("shell", "wm", "density").out.trim();
  if (!(await connect())) return void shot("stopped", "the app cannot reach the server", "stop");
  const code = shot(
    "sign-in-code",
    `${density}; QR ${has(/QR code/i) ? "shown" : "missing"}; address ${code_url(texts())}`,
  );
  const refused = await approveCode(acct, code.texts);
  if (refused) return void shot("stopped", refused, "stop");
  await sleep(9000);
  shot("home", `focus: ${focused() || "none"}`);
  key(KEY.up);
  await sleep(1500);
  shot("home-up", `focus: ${focused() || "none"}`);
  key(KEY.down);
  await sleep(1500);
  key(KEY.down);
  await sleep(2500);
  shot("rows", `focus: ${focused() || "none"}`);
  // D-pad down the Home rows and along one, the same gate as the phone's swipes.
  await jankGate(
    "home-dpad-jank",
    async () => {
      for (const k of [...Array(5).fill(KEY.down), ...Array(6).fill(KEY.right), ...Array(5).fill(KEY.up)]) {
        key(k);
        await sleep(400);
      }
      return "";
    },
    JANK_TV,
  );
  // Cold start with the saved session (APP-11): something has the focus, Up reaches the nav.
  // Started as the launcher does (`am start`): monkey's one random event can be a touch, and touch mode has no focus.
  adb("shell", "am", "force-stop", PKG);
  adb(
    "shell",
    "am",
    "start",
    "-a",
    "android.intent.action.MAIN",
    "-c",
    "android.intent.category.LEANBACK_LAUNCHER",
    "-n",
    `${PKG}/.MainActivity`,
  );
  await sleep(12000);
  const cold = focused();
  shot("cold-start", cold ? `focus: ${cold}` : "nothing has the focus after a cold start", cold ? "ok" : "fail");
  if (process.env.EMU_HOLD) await sleep(Number(process.env.EMU_HOLD) * 1000);
  if (process.env.EMU_DEBUG) {
    writeFileSync(join(dir, "cold-start.xml"), dump());
    writeFileSync(join(dir, "cold-start-window.txt"), adb("shell", "dumpsys", "window", "windows").out);
    writeFileSync(join(dir, "logcat.txt"), adb("logcat", "-d").out);
  }
  key(KEY.up);
  await sleep(1500);
  shot("cold-start-up", `focus: ${focused() || "none"}`);
  key(KEY.right);
  await sleep(1000);
  shot("cold-start-nav-right", `focus: ${focused() || "none"}`);
  key(KEY.down);
  await sleep(1500);
  shot("cold-start-down", `focus: ${focused() || "none"}`);
  for (let i = 0; i < 4 && !/^Play/.test(focused()); i++) key(KEY.left);
  key(KEY.ok);
  await sleep(12000);
  shot("player", inPlayer() ? "" : "not in the player", inPlayer() ? "ok" : "fail");
  // Back with the Sound and the Quality panel open closes the panel, the player stays (APP-12).
  // Both sit on the bar (TV bar: Sound, Next episode, the Quality badge, More; the badge since 7 Dec).
  for (const name of ["sound", "quality"]) {
    // Pause once: the bar comes up and stays while paused (a second press would play and hide it).
    if (name === "sound") key("KEYCODE_MEDIA_PLAY_PAUSE");
    await sleep(1500);
    const found = focusTo(new RegExp(`^${name}`, "i"), KEY.right);
    if (found) key(KEY.ok);
    await sleep(1500);
    shot(`${name}-panel`, found ? `focus: ${focused()}` : `no ${name} button`, found ? "ok" : "fail");
    key(KEY.back);
    await sleep(2500);
    const stayed = inPlayer();
    shot(`${name}-back`, stayed ? "still in the player" : "left the player", stayed ? "ok" : "fail");
  }
  key(KEY.back);
  await sleep(3000);
  shot("player-back", inPlayer() ? "still in the player" : "left the player");
  tvHomeGate();
}
const code_url = (t: string[]) => t.find((x) => /https?:\/\//.test(x))?.match(/https?:\/\/[^\s]+/)?.[0] ?? "none";

/** server.ts's The Matrix: long enough for the inset passes, the scrubber hold and the seeks before its end. */
const MATRIX_MS = 300_000;
/** Longer than HUD_HIDE_MS (4 s, apps/app/src/player.ts): the controls must outlast it while the finger is down. */
const HOLD_MS = 6500;
const hasLabel = (xml: string, re: RegExp) => nodes(xml).some((n) => re.test(n.label));

/** The player's controls and its More sheet in one navigation mode; the bar's Quality badge must open its panel. */
async function playerInsets(mode: Nav) {
  if (!(await showControls())) return void check(`${mode}-player`, "the player's controls did not come up");
  insets("player", mode, /^Position\b/);
  if (!tapText(/^More$/)) return void check(`${mode}-more-sheet`, "no More control on the player");
  await sleep(1500);
  // The sheet's last row sat under the navigation bar.
  insets("more-sheet", mode, /^Report a problem$/);
  key(KEY.back); // closes the sheet, the player stays (APP-12)
  await sleep(1500);
  // Quality is the bar's badge since 7 Dec ("Quality: Standard definition"), no longer a row of the sheet.
  if (!(await showControls()) || !tapText(/^Quality\b/))
    return void check(`${mode}-quality-panel`, "no Quality badge on the player's bar");
  await sleep(1500);
  shot(`${mode}-quality-panel`, "", "ok", (xml) =>
    hasLabel(xml, /^Auto/) && !hasLabel(xml, /^Why it plays this way$/)
      ? ""
      : "a tap on the Quality badge did not open the Quality panel",
  );
  key(KEY.back); // closes the panel, the player stays (APP-12)
  await sleep(1500);
}

/**
 * A finger held on the scrubber keeps the controls (hudHideIn) while the video plays; the seek lands on release;
 * then they hide again. Playing, the tree cannot be dumped (showControls), so the controls are seen in the pixels:
 * the scrubber's row is amber up to the thumb while they show and black under the letterboxed picture once hidden.
 */
async function videoScrubHold() {
  // The last touch (playerInsets' Quality badge) keeps the controls up for 4 s: within them the tap on the picture
  // below would hide the controls instead of bringing them back, and the finger would miss the scrubber.
  await sleep(HOLD_MS);
  const bar = await showControls();
  if (!bar) return void check("scrub-hold", "no Position scrubber on the player");
  const [l, , r] = bar.box;
  const y = mid(bar.box)[1];
  const at = (f: number) => l + (r - l) * f;
  // A media key is no touch: playing again, the controls hide at once (they showed only for the pause). A tap on the
  // picture brings them back as a person would, and the finger goes down within their 4 s.
  key("KEYCODE_MEDIA_PLAY");
  await sleep(300);
  tap(...CENTER);
  await sleep(300);
  motion("DOWN", at(0.2), y);
  for (const f of [0.3, 0.4, 0.5]) {
    motion("MOVE", at(f), y);
    await sleep(150);
  }
  await sleep(HOLD_MS);
  const held = amberAt(y);
  check(
    "scrub-held",
    held > 0.3 ? "" : `the controls hid while the scrubber was held ${HOLD_MS / 1000} s`,
    `amber ${held.toFixed(2)}`,
  );
  motion("UP", at(0.5), y);
  await sleep(6000);
  const after = amberAt(y);
  check(
    "scrub-released",
    after < 0.05 ? "" : "the controls still show 6 s after the release (they hide after 4 s)",
    `amber ${after.toFixed(2)}`,
  );
  if (!(await showControls())) return void check("scrub-landed", "the controls did not come back");
  const want = MATRIX_MS * 0.5;
  shot("scrub-landed", "", "ok", (xml) => {
    const t = shownTimes(labels(xml))[0];
    if (t === undefined) return "no position time on screen";
    // Released at 50 %, read about 7 s later.
    return t >= want - 3000 && t <= want + 20_000 ? "" : `at ${t / 1000} s after a release at ${want / 1000} s`;
  });
}

async function phoneTour(acct: Account) {
  install("catodi-phone.apk");
  if (!(await connect())) return void shot("stopped", "the app cannot reach the server", "stop");
  shot("sign-in");
  if (!(await fillField(0, acct.user)) || !(await fillField(1, acct.password, true)))
    return void shot("stopped", "the sign-in fields did not take the typed text", "stop");
  key(KEY.enter);
  await sleep(8000);
  if (!shot("home").texts.includes("Home")) return void shot("stopped", "no Home after sign-in", "stop");
  for (const mode of NAVS) {
    await setNav(mode);
    insets("home", mode, /^Home$/); // the tab bar above the navigation bar
  }
  await homeJank();
  tapText(/^movies$/i);
  await sleep(3000);
  shot("movies");
  tapText(/^the matrix/i);
  await sleep(4000);
  shot("title");
  tapText(/^play$/i);
  await sleep(10000);
  shot("player");
  // The current mode first: one switch fewer.
  for (const mode of [...NAVS].reverse()) {
    await setNav(mode);
    await playerInsets(mode);
  }
  await videoScrubHold();
  if (await control(/^forward 10/i)) shot("seek-forward");
  else check("seek-forward", "no Forward 10 control found");
  if (await control(/back 10/i)) shot("seek-back");
  else check("seek-back", "no Back 10 control found");
  if (await control(/^sound$/i)) {
    shot("sound-panel");
    key(KEY.back);
    await sleep(1000);
  }
  key(KEY.back);
  await sleep(3000);
  shot("after-player");
  // Home shows no "Continue watching" right after the player (an old finding, fixed by APP-2): leave and come back.
  tapText(/^shows$/i);
  await sleep(2000);
  tapText(/^home$/i);
  await sleep(3000);
  swipe(540, 1800, 540, 700);
  await sleep(1500);
  shot("home-continue");
  if (tapText(/just started|left/i)) {
    await sleep(10000);
    // It plays on at once: no question first.
    shot("resumed", inPlayer() ? "" : "not in the player", inPlayer() ? "ok" : "fail");
  }
}

/** What the lab speaker reports: transport, track, the UPnP calls it got. */
async function speaker(): Promise<{ state: { transport: string; track: { uri: string } | null }; calls: string[] }> {
  return (await fetch(SPEAKER)).json() as never;
}

/** music-server.ts's "Long Player" by "Emu Band": three four-minute tones, Long 1–3. */
const LONG_MS = 240_000;
/** Music's session as the system sees it, with the position computed for now (the device's elapsedRealtime). */
function media(): (Media & { at: number }) | null {
  const m = mediaSession(adb("shell", "dumpsys", "media_session").out, PKG);
  const now = Number(adb("shell", "cat", "/proc/uptime").out.split(" ")[0]) * 1000;
  return m && { ...m, at: positionAt(m, now) };
}
const mediaLine = (m: ReturnType<typeof media>) =>
  m
    ? `session ${m.state === PLAYING ? "PLAYING" : m.state === PAUSED ? "PAUSED" : m.state} at ${(m.at / 1000).toFixed(1)} s, "${m.description}"`
    : "no media session";
const near = (ms: number, want: number, slack: number) => Math.abs(ms - want) <= slack;

/** Opens the Long Player album from Home (scrolling) or, failing that, from Search. */
async function openLongPlayer(): Promise<boolean> {
  for (let i = 0; i < 4; i++) {
    if (tapText(/^Long Player$|Emu Band · 2026$/)) return true;
    swipe(540, 1800, 540, 900);
    await sleep(1200);
  }
  if (!tapText(/^search$/i)) return false;
  await sleep(2000);
  tapField();
  type("Long Player");
  hideKeyboard();
  await sleep(3000);
  return tapText(/^Long Player$|Emu Band · 2026$/);
}

/**
 * Real playback on the phone (the owner's phone: no sound, the button stayed Play): the engine plays, the media session
 * says PLAYING with the track and its position runs, Pause and Play flip both (a media key and the app's own buttons),
 * a tap on the scrubber seeks, a held drag shows its time and seeks only on release, Next changes the track.
 */
async function musicPlayback() {
  await playbackSteps();
  // Any step may stop early with Now playing open, a modal over the tabs: Back closes it, so the tour reaches Settings.
  // Read paused: playing, uiautomator cannot read the screen.
  key("KEYCODE_MEDIA_PAUSE");
  await sleep(1500);
  if (find(/^Close player$/)) {
    key(KEY.back);
    await sleep(2000);
  }
}

async function playbackSteps() {
  if (!(await openLongPlayer())) return void check("long-player", "the Long Player album was not found");
  await sleep(4000);
  shot("album");
  tapText(/^play$/i);
  await sleep(5000);
  const a = media();
  await sleep(4000);
  const b = media();
  check(
    "playing",
    !a || !b
      ? "no media session for tv.catodi.music"
      : [
          a.state !== PLAYING && `state ${a.state}, not PLAYING`,
          !a.description.startsWith("Long 1, Emu Band") && `description "${a.description}", not Long 1`,
          b.at - a.at < 2000 && `position ${a.at} → ${b.at} ms in 4 s: not running`,
        ]
          .filter(Boolean)
          .join("; "),
    mediaLine(b),
  );
  // Playing, the clock changes the accessibility tree twice a second and uiautomator never reads the screen (as in
  // the video player): the screen is read paused, the playback through the media session. The pause comes from a
  // media key, as from the lock screen or a headset.
  key("KEYCODE_MEDIA_PAUSE");
  await sleep(2000);
  if (!tapText(/^Now playing: Long 1/)) return void check("now-playing", "no mini player for Long 1");
  await sleep(3000);
  const p = media();
  shot("paused", mediaLine(p), "ok", (xml) =>
    [p?.state !== PAUSED && "the session is not PAUSED", !find(/^Play$/, xml) && "the control does not read Play"]
      .filter(Boolean)
      .join("; "),
  );
  const bar = find(/^Position\b/);
  if (!bar) return void check("seek-tap", "no Position scrubber on Now playing");
  const [l, , r] = bar.box;
  const y = mid(bar.box)[1];
  const at = (f: number) => l + (r - l) * f;
  // The app's own Play, and how it looks: the same control shows Pause while playing (pause-control).
  const playBtn = find(/^Play$/);
  if (!playBtn) return void check("resumed", "no Play control on Now playing");
  const playIcon = screencap();
  tap(...mid(playBtn.box));
  await sleep(2000);
  const q = media();
  check("resumed", q?.state === PLAYING ? "" : `the session is not PLAYING: ${mediaLine(q)}`, mediaLine(q));
  // A tap at three quarters of the scrubber: the position jumps there.
  tap(at(0.75), y);
  await sleep(2500);
  const s = media();
  check(
    "seek-tap",
    s && s.state === PLAYING && near(s.at, LONG_MS * 0.75, 12_000)
      ? ""
      : `not near ${(LONG_MS * 0.75) / 1000} s: ${mediaLine(s)}`,
    mediaLine(s),
  );
  // Held at half, paused (so the screen can be read): the drag's time shows at the finger and stays, and the position
  // label under the bar keeps the place until the finger lifts (scrubHoldFault). The media session cannot tell:
  // paused, it keeps its old position after a seek (MUSIC-34).
  key("KEYCODE_MEDIA_PAUSE");
  await sleep(1500);
  const was = positionLabel(dump(), bar.box);
  if (was === null) return void check("scrub-held", "no position time under the scrubber");
  const want = LONG_MS * 0.5;
  motion("DOWN", at(0.3), y);
  for (const f of [0.4, 0.5]) {
    motion("MOVE", at(f), y);
    await sleep(150);
  }
  await sleep(1500);
  const holding = (xml: string) => scrubHoldFault(xml, bar.box, was, want);
  shot("scrub-held", `position ${was / 1000} s`, "ok", holding);
  await sleep(HOLD_MS - 1500);
  shot("scrub-still-held", `position ${was / 1000} s, held ${HOLD_MS / 1000} s`, "ok", holding);
  motion("UP", at(0.5), y);
  await sleep(1500);
  // Paused, the media session keeps its old position until playback moves (expo-audio, MUSIC-34): read it playing.
  key("KEYCODE_MEDIA_PLAY");
  await sleep(2000);
  const landed = media();
  check(
    "scrub-landed",
    landed && near(landed.at, want + 2000, 6000) ? "" : `not at ${want / 1000} s: ${mediaLine(landed)}`,
    mediaLine(landed),
  );
  // The app's own Pause while playing (a tap, not a media key). Playing, uiautomator reads no page (Now playing's
  // clock and the mini player's bar move: tried), so the control is seen in pixels: it no longer shows the Play icon
  // it showed paused. A tap on it pauses the session, and the tree, readable again, says Play there.
  // The icon only: the middle of the round button (the cream around it is the same either way).
  const [bl, bt, br, bb] = playBtn.box;
  const icon: Box = [bl + (br - bl) * 0.3, bt + (bb - bt) * 0.3, br - (br - bl) * 0.3, bb - (bb - bt) * 0.3].map(
    Math.round,
  ) as Box;
  const changed = boxDiff(playIcon, screencap(), icon);
  check(
    "pause-control",
    changed > 0.1 ? "" : "the control still shows the Play icon while playing",
    `${(changed * 100).toFixed(0)} % of the control changed from the Play icon`,
  );
  tap(...mid(playBtn.box));
  await sleep(2000);
  const byApp = media();
  check(
    "paused-by-app",
    byApp?.state === PAUSED ? "" : `the app's Pause did not pause the session: ${mediaLine(byApp)}`,
    mediaLine(byApp),
  );
  shot("paused-control", "", "ok", (xml) => {
    const n = find(/^Play$/, xml);
    return n && overlaps(n.box, playBtn.box) ? "" : "the control does not read Play after the app's Pause";
  });
  tapText(/^Next$/);
  await sleep(4000);
  const n = media();
  check("next", n?.description.startsWith("Long 2, Emu Band") ? "" : `not Long 2: ${mediaLine(n)}`, mediaLine(n));
  // Paused for the geometry: a running scrubber keeps uiautomator from reading the screen. Next may have played on.
  key("KEYCODE_MEDIA_PAUSE");
  await sleep(1500);
  for (const mode of NAVS) {
    await setNav(mode);
    insets("now-playing", mode, /^Position\b/);
    if (!tapText(/^Plays on/)) {
      check(`${mode}-play-on`, "no Play on control on Now playing");
      continue;
    }
    await sleep(1500);
    insets("play-on", mode, /^Your phones and computers$/i); // the overline shows it in capitals
    key(KEY.back);
    await sleep(1500);
  }
}

/**
 * Catodi Music on the phone (MUSIC-7): it starts, connects to plain http, signs in, shows its pages, plays an album
 * for real (musicPlayback), and "Check again" runs the SSDP search (MUSIC-5). The emulator's user-mode NAT does not
 * carry multicast, so the lab speaker beside the server is not found from inside: the step checks that the search ran
 * (the module's multicast lock in logcat) and that nothing broke.
 */
async function musicTour(acct: Account) {
  PKG = "tv.catodi.music";
  install("catodi-music.apk", "music");
  // The same connect screen as the video app (packages/account-ui).
  if (!(await connect())) return void shot("stopped", "the app cannot reach the server", "stop");
  const signIn = shot("sign-in");
  if (!signIn.texts.includes("Password")) return void shot("stopped", "Connect did not lead to sign-in", "stop");
  if (!(await fillField(0, acct.user)) || !(await fillField(1, acct.password, true)))
    return void shot("stopped", "the sign-in fields did not take the typed text", "stop");
  hideKeyboard();
  tapText(/^sign in$/i);
  await sleep(8000);
  const home = shot("home");
  if (!home.texts.some((t) => /^Good (morning|afternoon|evening)/.test(t)))
    return void shot("stopped", "no Home after sign-in", "stop");
  for (const page of [/^library$/i, /^search$/i]) {
    if (tapText(page)) {
      await sleep(3000);
      shot(page.source.replace(/[^a-z]/gi, ""));
    }
  }
  tapText(/^home$/i);
  await sleep(2000);
  await musicPlayback();
  // Settings opens from the account picture's menu, which Home has too.
  tapText(/^home$/i);
  await sleep(2000);
  tapText(/^Account menu/);
  await sleep(1500);
  tapText(/^settings$/i);
  await sleep(2000);
  adb("logcat", "-c"); // before the tap: the module takes its multicast lock at once
  for (let i = 0; i < 6 && !tapText(/^check again$/i); i++) {
    swipe(540, 1900, 540, 1300);
    await sleep(800);
  }
  await sleep(6000);
  const lock = adb("logcat", "-d").out.match(/acquireMulticastLock[^\n]*catodi-ssdp/);
  const sp = await speaker();
  shot(
    "check-again",
    `SSDP search ${lock ? "ran (multicast lock taken)" : "did not run"}; lab speaker calls: ${sp.calls.length || "none (NAT carries no multicast)"}`,
    lock ? "ok" : "fail",
  );
}

// --- report ----------------------------------------------------------------------------------------------------
/** Writes report.md with the verdict on top; whether the device's tour failed. */
function report(device: string, gpu: string, error: string): boolean {
  const failing = steps.filter(bad);
  const skipped = steps.filter((s) => s.status === "skip").length;
  const verdict =
    error || failing.length
      ? `**FAILED**: ${[error && `the tour broke off: ${error}`, failing.length && `${failing.length} failing step(s): ${failing.map((s) => `${s.n} ${s.name}`).join(", ")}`].filter(Boolean).join("; ")}`
      : `**PASSED**: ${steps.length} steps${skipped ? `, ${skipped} skipped (see the note)` : ""}`;
  const rows = steps.map(
    (s) =>
      `| ${s.n} | ${s.name} | ${s.status} | ${s.note.replace(/\|/g, "/")} | [${s.shot}](${s.shot}) | ${s.texts.slice(0, 8).join(" / ").replace(/\|/g, "/")} |`,
  );
  writeFileSync(
    join(dir, "report.md"),
    `# ${device} emulator tour\n\n${verdict}\n\nServer ${SERVER}. Rendering: ${gpu}. Navigation: ${NAVS.join(", ")}.\n\n| # | Step | Status | Note | Shot | On screen |\n|---|---|---|---|---|---|\n${rows.join("\n")}\n`,
  );
  console.log(`${device}: ${verdict}`);
  return !!(error || failing.length);
}

const want = args.filter((a) => a === "tv" || a === "phone" || a === "music");
const devices = (want.length ? want : ["tv", "phone"]) as ("tv" | "phone" | "music")[];
let failed = false;
let acct: Account;
try {
  acct = await startServer(devices.includes("music") ? "music-server.ts" : "server.ts");
  if (devices.includes("music") && devices.length > 1) throw new Error("music tours alone (its own server)");
  for (const avd of devices) {
    dir = join(out, avd);
    mkdirSync(dir, { recursive: true });
    let gpu = "";
    let error = "";
    for (let attempt = 1; attempt <= 3; attempt++) {
      steps.length = 0;
      gpu = "";
      error = "";
      try {
        gpu = await boot(avd === "music" ? "phone" : avd);
        console.log(`${avd}: ${gpu}`);
        if (avd === "tv") await tvTour(acct);
        else if (avd === "music") await musicTour(acct);
        else await phoneTour(acct);
      } catch (e) {
        error = (e as Error).message;
        gpu ||= `failed: ${error}`;
        console.error(`${avd} (attempt ${attempt}): ${error}`);
      }
      removeContainer(); // one emulator at a time, nothing left running
      if (!error.includes("EMULATOR_DIED")) break; // retry only when the emulator itself died
    }
    if (report(avd, gpu, error)) failed = true;
  }
} finally {
  removeContainer();
  local.proc?.kill();
}
process.exit(failed ? 1 : 0);
