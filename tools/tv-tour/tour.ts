// The TV tour: walks tv-web through every screen with remote keys, saves one shot per screen and
// checks each one (checks.ts: focus visible and inside the safe area, no overlapping text, text ≥ 22 px).
//
//   bun tools/tv-tour/tour.ts --fullhd     the same in the 1280×720 window of LG's Full HD models
//   bun tools/tv-tour/tour.ts              local: Chromium at 1920×1080 against the fake server (apps/tv-web/e2e-fake.ts);
//                                          first proves the checks on a planted page, fails on any finding
//   bun tools/tv-tour/tour.ts --c1         the real C1 over the webOS inspector (CDP at $CDP, default
//                                          http://localhost:9334); reports findings, steps the server's data cannot
//                                          show are skipped. See README.md
//
//   SHOTS=<dir>   where the shots and report.md go (default: a fresh temp folder, printed at the end)
//   E2E_NO_BUILD=1   use the tv-web build already in apps/tv-web/dist (local)
//   TOUR_PROBE=<file>   a JS expression evaluated on every screen, its value printed
//   TOUR_CDP=http://host:port   drive a Chromium started elsewhere (local), e.g. a GPU container, not agent-browser's
//
// Both drivers speak CDP: Runtime.evaluate, Input.dispatchKeyEvent (the remote's key codes) and Page.captureScreenshot.
// Local needs agent-browser, Chromium and ffmpeg on PATH. Not part of `bun test`.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Key, strings } from "@catodi/i18n";
import type { seen as Seen } from "../../apps/tv-web/e2e-fake.ts";
import { COLLECT, findings, type Snapshot } from "./checks.ts";

const C1 = process.argv.includes("--c1");
const out = process.env.SHOTS || mkdtempSync(join(tmpdir(), "catodi-tv-tour-"));
// One browser per run: parallel worktrees share this container's agent-browser daemon. TOUR_SESSION names it.
const SESSION = process.env.TOUR_SESSION || `catodi-tv-tour-${process.pid}`;
/**
 * Fail fast (CI run 704 hung 30 min): the local tour takes under two minutes, so it gets one 3-minute budget; waits end
 * at it and the steps left are marked failed. A CDP call that does not answer in 20 s fails. The C1 waits on people.
 */
const DEADLINE = C1 ? Number.POSITIVE_INFINITY : Date.now() + 180_000;
const CALL_MS = 20_000;

// --- CDP ----------------------------------------------------------------------------------------------------------
type Send = (method: string, params?: object) => Promise<Record<string, unknown>>;

async function cdp(url: string): Promise<{ send: Send; ws: WebSocket; session?: string }> {
  const ws = new WebSocket(url);
  await new Promise((ok, fail) => {
    ws.onopen = ok;
    ws.onerror = fail;
  });
  let n = 0;
  const pending = new Map<number, (m: { result?: Record<string, unknown>; error?: unknown }) => void>();
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    const done = pending.get(m.id);
    if (done) {
      pending.delete(m.id);
      done(m);
    }
  };
  const c: { send: Send; ws: WebSocket; session?: string } = {
    ws,
    send: (method, params = {}) =>
      new Promise((ok, fail) => {
        const id = ++n;
        const timer = setTimeout(() => {
          pending.delete(id);
          fail(new Error(`${method}: no answer in ${CALL_MS / 1000} s`));
        }, CALL_MS);
        pending.set(id, (m) => {
          clearTimeout(timer);
          m.error ? fail(new Error(`${method}: ${JSON.stringify(m.error)}`)) : ok(m.result || {});
        });
        ws.send(JSON.stringify({ id, method, params, sessionId: c.session }));
      }),
  };
  return c;
}

/** The remote's keys: webOS Back is 461; Enter needs its char event, or a button does not click. */
const KEYS: Record<string, [number, string]> = {
  left: [37, "ArrowLeft"],
  up: [38, "ArrowUp"],
  right: [39, "ArrowRight"],
  down: [40, "ArrowDown"],
  ok: [13, "Enter"],
  back: [461, "GoBack"],
};

class Tv {
  constructor(
    readonly send: Send,
    /** Plays the phone that approves the sign-in code. */
    readonly approve: (tv: Tv) => Promise<void>,
  ) {}

  async eval<T = unknown>(js: string): Promise<T> {
    const r = (await this.send("Runtime.evaluate", { expression: js, returnByValue: true, awaitPromise: true })) as {
      result: { value: T };
      exceptionDetails?: { text: string };
    };
    if (r.exceptionDetails) throw new Error(`${js.slice(0, 80)}: ${JSON.stringify(r.exceptionDetails)}`);
    return r.result.value;
  }

  async until(js: string, ms = 10_000): Promise<boolean> {
    for (const end = Math.min(Date.now() + ms, DEADLINE); Date.now() < end; await Bun.sleep(150))
      if (await this.eval(`!!(${js})`).catch(() => false)) return true;
    return false;
  }

  async need(what: string, js: string, ms = 10_000) {
    if (!(await this.until(js, ms))) throw new Error(`timed out waiting for ${what}`);
  }

  async key(name: keyof typeof KEYS, times = 1) {
    for (let i = 0; i < times; i++) {
      const [code, key] = KEYS[name] as [number, string];
      const base = { windowsVirtualKeyCode: code, nativeVirtualKeyCode: code, key, code: key };
      const text = name === "ok" ? { text: "\r", unmodifiedText: "\r" } : {};
      await this.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...base, ...text });
      if (name === "ok") await this.send("Input.dispatchKeyEvent", { type: "char", ...base, ...text });
      await this.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
      await Bun.sleep(C1 ? 400 : 250); // a person's pace; the C1 renders a key in up to ~300 ms
    }
  }

  /** The Magic Remote's pointer: moved to, or clicked at, x and y (CSS pixels). */
  async mouse(at: { x: number; y: number }, click = false) {
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...at });
    if (click) {
      await this.send("Input.dispatchMouseEvent", { type: "mousePressed", ...at, button: "left", clickCount: 1 });
      await this.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...at, button: "left", clickCount: 1 });
    }
    await Bun.sleep(C1 ? 400 : 200);
  }

  /** OK held down for most of a second (long OK: a card's options); the remote repeats keydown meanwhile. */
  async hold() {
    const [code, key] = KEYS.ok as [number, string];
    const base = { windowsVirtualKeyCode: code, nativeVirtualKeyCode: code, key, code: key };
    await this.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...base });
    for (let i = 0; i < 4; i++) {
      await Bun.sleep(200);
      await this.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...base, autoRepeat: true });
    }
    await this.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
    await Bun.sleep(C1 ? 600 : 300);
  }

  /** Focuses the first element matching a selector (or a button showing a word in any app language); true if found. */
  focus(selector: string, word?: Key): Promise<boolean> {
    const words = word ? JSON.stringify(Object.values(strings).map((s) => s[word])) : "null";
    return this.eval<boolean>(
      `(function(w){var all=document.querySelectorAll(${JSON.stringify(selector)});for(var i=0;i<all.length;i++){var e=all[i];if(!w||w.indexOf(e.textContent.trim())>=0){e.focus();return document.activeElement===e}}return false})(${words})`,
    );
  }

  /** Back until Home shows; the exit question (Back at the root) is answered with Back, which cancels it. */
  async home() {
    for (let i = 0; i < 10; i++) {
      if (await this.eval(`!!document.querySelector(".tvhome") && !document.querySelector(".exit,.tvpanel")`)) return;
      await this.key("back");
      await Bun.sleep(300);
    }
    throw new Error("Back did not lead home");
  }

  /** An entry of the menu (menu.tsx) from Home: a tab, search or the avatar. */
  async menu(entry: "movies" | "series" | "mylist" | "collections" | "search" | "avatar") {
    await this.home();
    if (!(await this.focus(`.tvmenu [data-key="menu/${entry}"]`))) throw new Error(`no ${entry} in the menu`);
    await this.key("ok");
  }
}

// --- the tour -----------------------------------------------------------------------------------------------------
type Step = {
  name: string;
  /** Gets the screen ready; "skip" when the server's data cannot show it (C1 only; local fails instead). */
  go: (tv: Tv) => Promise<unknown>;
  /** false for screens that hold no focus. */
  focus?: boolean;
  /** Findings that are known and owned elsewhere, each with its reason. */
  allow?: RegExp[];
  /** Runs after the shot (closing what the step opened), so the next step starts from a known place. */
  after?: (tv: Tv) => Promise<unknown>;
};

/** The fake server's switches (local only): the tour turns the second profile on before "Wer schaut?". */
let fake: typeof Seen | undefined;
const focusIn = (sel: string) => `document.activeElement && document.activeElement.closest(${JSON.stringify(sel)})`;
const skipUnless = async (ok: boolean) => (ok ? undefined : C1 ? ("skip" as const) : fail());
const fail = (): never => {
  throw new Error("the fake server should show this screen");
};

/**
 * Geometry, not presence: on Home the focused row's cards start on one line (home.tsx LINE, 640 px)
 * whichever row it is, and nothing of a row above shows. Waits out the rail's 180 ms move first.
 */
async function onLine(tv: Tv) {
  await Bun.sleep(C1 ? 700 : 400);
  const got = await tv.eval<{ top: number; past: number } | null>(
    `(function(){var a=document.activeElement,r=a&&a.closest(".tvhome .row"),c=r&&r.querySelector(".cards");if(!c)return null;var past=0,all=document.querySelectorAll(".tvhome .row.past");for(var i=0;i<all.length;i++)if(Number(getComputedStyle(all[i]).opacity)>0.05)past++;return {top:c.pageBox().top+parseFloat(getComputedStyle(c).paddingTop),past:past}})()`,
  );
  if (!got) throw new Error("focus is not in a Home row");
  if (Math.abs(got.top - 640) > 2) throw new Error(`the focused row's cards start at ${Math.round(got.top)}, not 640`);
  if (got.past) throw new Error(`${got.past} rows above the focused one still show`);
}

/** What has the focus, by its `data-key`. */
const AT = `document.activeElement.getAttribute("data-key")`;
const PAUSED = `document.querySelector(".player video").paused`;
/** The player with its bar hidden and playing (Up from the focused scrubber); false without a player. */
async function hideBar(tv: Tv): Promise<boolean> {
  if (!(await tv.eval(`!!document.querySelector(".player video")`))) return false;
  await tv.eval(`document.querySelector(".player video").currentTime = 3`); // the fake's film is 30 s: it must not end
  if (await tv.eval(PAUSED)) await tv.eval(`document.querySelector(".player video").play()`);
  if (!(await tv.eval(`!!document.querySelector(".osd .scrub")`))) await tv.key("down");
  if (!(await tv.focus(".osd .scrub"))) return false;
  await tv.key("up");
  return tv.until(`!document.querySelector(".osd") && !${PAUSED}`);
}
/** Pointer moves in one go (a person's hand, not the tour's pace between them). */
async function move(tv: Tv, at: { x: number; y: number }[]) {
  for (const p of at) await tv.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...p });
}
/** Keys without the tour's pause between them (a quick thumb). */
async function sendKeys(tv: Tv, names: (keyof typeof KEYS)[]) {
  for (const name of names) {
    const [code, key] = KEYS[name] as [number, string];
    const base = { windowsVirtualKeyCode: code, nativeVirtualKeyCode: code, key, code: key };
    const text = name === "ok" ? { text: "\r", unmodifiedText: "\r" } : {};
    await tv.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...base, ...text });
    if (name === "ok") await tv.send("Input.dispatchKeyEvent", { type: "char", ...base, ...text });
    await tv.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
    await Bun.sleep(80);
  }
  await Bun.sleep(300);
}
/** An extra shot inside a step (a state the step's own shot at its end does not show). */
async function shot(tv: Tv, name: string) {
  const r = await tv.send("Page.captureScreenshot", { format: "jpeg", quality: 80 });
  writeFileSync(join(out, `x-${name}.jpg`), Buffer.from(String(r.data), "base64"));
}
/** "0:22" in seconds. */
const clockS = (c: string) => c.split(":").reduce((a, x) => a * 60 + Number(x), 0);

/** The player's two outcomes: the error screen, a picture that plays. */
const PLAYING = `(function(v){return !!v && !v.paused && v.currentTime > 0})(document.querySelector(".player video"))`;
const OUTCOME = `document.querySelector(".perror") || ${PLAYING}`;

/**
 * What the player steps try, best first: Continue watching then the
 * play button of the first Movies cards with a poster (matched titles, likelier to play). A title that cannot play (an unconverted file, the fake's refused items) is
 * passed over for the next one, so the player shows whatever this server can play.
 */
const tried: string[] = [];
/** Where the candidate's play button said it resumes, in seconds; 0 without a resume point (or from a card). */
let resumeS = 0;
async function candidates(tv: Tv): Promise<string[]> {
  await tv.home();
  const ups = await tv.eval<string[]>(
    `[].map.call(document.querySelectorAll('.tvhome [data-key^="up/"]'),function(e){return e.getAttribute("data-key")})`,
  );
  await tv.menu("movies");
  await tv.until(focusIn(".lgrid"));
  const films = await tv.eval<string[]>(
    `[].filter.call(document.querySelectorAll('.lgrid [data-key^="browse/"]'),function(e){return !!e.querySelector("img")}).slice(0,4).map(function(e){return e.getAttribute("data-key")})`,
  );
  return ups.concat(films).filter((k) => tried.indexOf(k) < 0);
}

/** Opens one candidate in the player and waits for its outcome; true when one came. */
async function openCandidate(tv: Tv, key: string): Promise<boolean> {
  tried.push(key);
  resumeS = 0;
  if (key.indexOf("browse/") === 0) {
    await tv.menu("movies");
    if (!(await tv.until(focusIn(".lgrid"))) || !(await tv.focus(`[data-key="${key}"]`))) return false;
    await tv.key("ok");
    if (!(await tv.until(`document.querySelector(".title h1")`))) return false;
    if (!(await tv.focus(`[data-key="play"]`))) return false;
    const label = await tv.eval<string>(`document.activeElement.textContent`);
    resumeS = clockS((label.match(/\d+(:\d\d)+/) || ["0"])[0]);
  } else {
    await tv.home();
    if (!(await tv.focus(`[data-key="${key}"]`))) return false;
  }
  await tv.key("ok");
  return tv.until(OUTCOME, 20_000);
}

/** Tries candidates until a picture plays, which must start at the resume point the title page named. */
async function playSomething(tv: Tv): Promise<boolean> {
  for (const key of await candidates(tv)) {
    // The error screen is an answer too: waiting 30 s more for a picture took a minute of the budget here.
    if (!(await openCandidate(tv, key)) || (await tv.eval(`!!document.querySelector(".perror")`))) continue;
    if (!(await tv.until(PLAYING, 30_000))) continue;
    const at = await tv.eval<number>(`document.querySelector(".player video").currentTime`);
    if (at < resumeS - 2) throw new Error(`plays at ${at} s, the resume point is ${resumeS} s`);
    return true;
  }
  return false;
}

/**
 * The start screen's network, fixed by the tour (LAN below): `catodi.tour.lan` names the base URLs whose hello may
 * answer, "*" all of them; set and the page reloaded, the start screen shows what that network gives.
 */
async function startWith(tv: Tv, lan: string, server?: string) {
  await tv.eval(
    `localStorage.setItem("catodi.tour.lan", ${JSON.stringify(lan)}); ${server ? `localStorage.setItem("catodi.server", ${JSON.stringify(server)})` : `localStorage.removeItem("catodi.server")`}; location.reload(); true`,
  );
  await Bun.sleep(500);
  await tv.need("the start screen", `document.querySelector(".start") && ${focusIn(".start form")}`, 15_000);
}
/** The address the C1's start screen is shown failing (nothing answers there on the test LAN). */
const GONE = "http://192.168.1.250:17787";

export const STEPS: Step[] = [
  {
    // D23, D28: a TV that knows no server opens on the empty address field; the quiet sweep finds nothing here and
    // says nothing.
    name: "start",
    go: async (tv) => {
      await startWith(tv, "");
      const v = await tv.eval<string>(`document.activeElement.value`);
      if (v !== "") throw new Error(`the field holds ${JSON.stringify(v)}, not nothing`);
      // Watched until the sweep is surely over: on the tour's empty LAN every hello is refused at once, so it ends
      // within webOS's 2 s wait for the TV's own address (discover.ts) plus a moment for the ~2,000 refused requests.
      if (await tv.until(`!!document.querySelector(".start .suggest")`, 3000))
        throw new Error("a server shows on an empty LAN");
    },
  },
  {
    // A remembered server that does not answer: its address in the field and "Server nicht erreichbar".
    name: "start-unreachable",
    go: async (tv) => {
      await startWith(tv, "", GONE);
      await tv.need("the unreachable note", `document.querySelector(".start .error")`);
      const v = await tv.eval<string>(`document.activeElement.value`);
      if (v !== GONE) throw new Error(`the field holds ${JSON.stringify(v)}, not the old address`);
    },
  },
  {
    // The sweep finds a server (local: the fake at the page's origin; C1: the test server on the LAN): it shows above
    // the field, and one OK on it leads on.
    name: "start-found",
    go: async (tv) => {
      await startWith(tv, C1 ? "*" : await tv.eval<string>("location.origin"));
      await tv.need("a found server", `document.querySelector(".start .suggest")`, 40_000);
    },
    after: async (tv) => {
      // Back on the first screen asks before leaving; "Stay" keeps what was typed.
      await tv.send("Input.insertText", { text: "tv.example" });
      await tv.key("back");
      await tv.need("the exit question", focusIn(".exit"));
      await tv.key("ok");
      await tv.need("the typed address", `document.activeElement.value === "tv.example"`);
      await tv.key("up");
      if (!(await tv.until(focusIn(".start .found"), 2000)))
        throw new Error("Up from the field does not reach the found server");
      await tv.key("ok");
      await tv.need("the code or home", `document.querySelector(".signin .code, .tvhome")`, 15_000);
    },
  },
  {
    name: "sign-in",
    focus: false,
    go: async (tv) => skipUnless(await tv.until(`document.querySelector(".signin .code")`, 15_000)),
  },
  {
    // Nothing lies before the code screen, so Back asks before leaving; Back again returns to the code.
    name: "sign-in-exit",
    go: async (tv) => {
      if (!(await tv.eval(`!!document.querySelector(".signin .code")`))) return skipUnless(false);
      await tv.key("back");
      await tv.need("the exit question", focusIn(".exit"));
    },
    after: async (tv) => {
      await tv.key("back");
      await tv.need("the code again", `document.querySelector(".signin .code")`);
    },
  },
  {
    // "Anderen Server wählen" opens the start screen; the server's address typed without a scheme connects (https
    // first, then plain http on the typed port).
    name: "other-server",
    go: async (tv) => {
      if (!(await tv.eval(`!!document.querySelector(".signin .code")`))) return skipUnless(false);
      if (!(await tv.focus(".signin .elsewhere button"))) return skipUnless(false);
      await tv.key("ok");
      await tv.need("the address field", `document.querySelector(".start input") === document.activeElement`);
      const address = await tv.eval<string>(`localStorage.getItem("catodi.server").split("://").pop()`);
      await tv.send("Input.insertText", { text: address });
      const v = await tv.eval<string>(`document.activeElement.value`);
      if (v !== address) throw new Error(`typing gave ${JSON.stringify(v)}`);
      await Bun.sleep(300);
    },
    after: async (tv) => {
      if (!(await tv.eval(`!!document.querySelector(".start")`))) return;
      await tv.key("ok");
      await tv.need("the code again", `document.querySelector(".signin .code")`, 15_000);
    },
  },
  {
    name: "home",
    go: async (tv) => {
      if (await tv.eval(`!!document.querySelector(".signin .code")`)) await tv.approve(tv);
      await tv.need("home with focus", `document.querySelector(".tvhome") && ${focusIn(".tvhome")}`, 30_000);
      if (fake) {
        // TV-6: a relaunch asks /me and /profiles with the stored token while hello is still on its way.
        fake.slowHello = true;
        fake.launch = [];
        await tv.send("Page.reload");
        await Bun.sleep(500);
        await tv.need("home again", `document.querySelector(".tvhome") && ${focusIn(".tvhome")}`, 30_000);
        fake.slowHello = false;
        const order = fake.launch.join(" ");
        if (order.indexOf("hello") < order.indexOf("profiles") || order.indexOf("hello") < order.indexOf("me"))
          throw new Error(`the relaunch waited for hello: ${order}`);
      }
      await Bun.sleep(800); // the stage's backdrop
      await onLine(tv);
    },
  },
  {
    name: "home-rows",
    go: async (tv) => {
      await tv.key("down", 2);
      await onLine(tv);
    },
  },
  {
    // T10: Up goes row by row (Recently added → the row above → Continue watching), never over the rows to the menu;
    // the stage follows the card it lands on.
    name: "home-up",
    go: async (tv) => {
      await tv.key("up");
      await tv.need("the row above, not the menu", focusIn(".tvhome .rows"));
      await tv.key("up");
      await tv.need("Continue watching", `document.activeElement.getAttribute("data-key").indexOf("up/") === 0`);
      await onLine(tv);
      const stage = await tv.eval<string>(`document.querySelector(".tvhome .hero h2").textContent`);
      const card = await tv.eval<string>(`document.activeElement.getAttribute("aria-label").split(",")[0]`);
      if (stage !== card) throw new Error(`the stage says "${stage}" while focus is on "${card}"`);
      await tv.key("down", 2);
    },
  },
  {
    // TvHomeGenre: a genre tile washes the stage in its colour and fans the genre's newest posters.
    name: "home-genre",
    go: async (tv) => {
      for (let i = 0; i < 10 && !(await tv.eval(`!!(${focusIn('[data-key^="tile/"]')})`)); i++) await tv.key("down");
      if (!(await tv.until(focusIn('[data-key^="tile/"]'), 1000))) return skipUnless(false);
      await tv.need("the genre stage", `document.querySelector(".tvhome .hero.genre")`);
      await onLine(tv);
      await Bun.sleep(C1 ? 1500 : 600); // the genre's browse page fills the fan
    },
  },
  {
    // TvHomeBox: a box set fans its posters, says how many are watched and what comes next. Home follows the
    // server's row order (home.rows), where the box sets come before the genre tiles: up from home-genre's tile.
    name: "home-box",
    go: async (tv) => {
      for (let i = 0; i < 12 && !(await tv.eval(`!!(${focusIn('[data-key^="box/"]')})`)); i++) await tv.key("up");
      if (!(await tv.until(focusIn('[data-key^="box/"]'), 1000))) return skipUnless(false);
      await tv.need("the box set stage", `document.querySelector(".tvhome .hero.box")`);
      await onLine(tv);
      await Bun.sleep(C1 ? 1500 : 600); // the collection fills "up next"
    },
  },
  {
    name: "home-menu",
    go: async (tv) => {
      let left: unknown;
      for (let i = 0; i < 10 && !(await tv.eval(`!!(${focusIn(".tvmenu")})`)); i++) {
        left = await tv.eval(AT);
        await tv.key("up");
      }
      await tv.need("the open tab", `${AT} === "menu/home"`);
      // Up in the menu does nothing, and Down goes back to the card it was left from, wherever the menu was walked to.
      await tv.key("right");
      await tv.key("up");
      await tv.need("the next tab still", `${AT} === "menu/movies"`);
      await tv.key("down");
      await tv.need("the card Up came from", `${AT} === ${JSON.stringify(left)}`);
      await tv.key("up");
      await tv.need("the open tab again", `${AT} === "menu/home"`);
    },
  },
  {
    name: "movies",
    go: async (tv) => {
      await tv.menu("movies");
      await tv.need("a movie card", focusIn(".lgrid"));
    },
    after: async (tv) => {
      if (!fake) return;
      // The grid's window moves after the key's frame (TV-5): ten Downs still land ten rows down, back up again.
      const row = `(function(){var c=document.querySelectorAll(".lgrid .card"),g=document.querySelector(".lgrid"),s=g.firstElementChild,per=0;while(per<c.length&&c[per].offsetTop===c[0].offsetTop)per++;var h=c[per]?c[per].offsetTop-c[0].offsetTop:1;var above=s.classList.contains("spacer")?Math.round(s.offsetHeight/h):0;return above+Math.floor(Array.prototype.indexOf.call(c,document.activeElement)/per)})()`;
      const from = await tv.eval<number>(row);
      await tv.key("down", 10);
      const to = await tv.eval<number>(row);
      if (to - from !== 10) throw new Error(`ten Downs moved ${to - from} rows`);
      await tv.key("up", 10);
      if ((await tv.eval<number>(row)) !== from) throw new Error("ten Ups did not come back");
    },
  },
  {
    name: "film",
    go: async (tv) => {
      await tv.key("ok");
      await tv.need("the film page", `document.querySelector(".title h1") && ${focusIn(".title")}`);
      await Bun.sleep(500);
    },
  },
  {
    name: "film-more",
    go: async (tv) => {
      for (let i = 0; i < 6 && !(await tv.eval(`!!(${focusIn(".tmore")})`)); i++) await tv.key("down");
      return skipUnless(await tv.until(focusIn(".tmore"), 2000));
    },
  },
  {
    name: "person",
    go: async (tv) => {
      if (!(await tv.focus(`[data-key^="cast/"]`))) return skipUnless(false);
      await tv.key("ok");
      await tv.need("the person", `document.querySelector(".person h1")`);
    },
  },
  {
    name: "player",
    go: async (tv) => {
      tried.length = 0;
      if (!(await playSomething(tv))) return skipUnless(false);
      await tv.key("down"); // W12.1: Up hides the bar; Down brings it up or moves from the scrubber to Play
      await tv.need("the player bar", `document.querySelector(".osd .controls")`);
    },
  },
  {
    // W12.1/W14.3: Right on the focused scrubber moves the preview ("+0:10 · OK" under the time above the knob, give or take the second the film moved on);
    // OK then jumps there and the preview goes. A preview jumps when the bar goes too (owner, 1 Jan 2027): only Back
    // lets it go.
    name: "player-seek",
    go: async (tv) => {
      if (!(await tv.eval(`!!document.querySelector(".osd .controls")`))) return skipUnless(false); // no player
      await tv.key("up"); // from Play to the scrubber
      await tv.need("the scrubber", `document.activeElement.getAttribute("data-key") === "scrub"`);
      await tv.key("right");
      await tv.need(
        "the preview's step",
        `/^\\+0:(0[89]|1[0-2])/.test((document.querySelector(".preview .tv-caption") || {}).textContent || "")`,
      );
      // T8 on the C1 (fa2ede4): the first preview shows the time alone and grows when its sheet loads; the cues stayed
      // level with the frame. They clear the frame's top once it is there.
      await tv.need("the frame in the preview", `document.querySelector(".preview .pframe")`);
      await tv.need(
        "the cues above the loaded frame",
        `parseFloat(getComputedStyle(document.querySelector(".player")).getPropertyValue("--sub-lift")) + parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--tv-safe-y")) >= document.querySelector(".player video").pageBox().bottom - document.querySelector(".osd .preview").pageBox().top + 13`,
      );
      await tv.key("ok");
      await tv.need("the jump and no preview", `!document.querySelector(".preview")`);
      const time = `document.querySelector(".player video").currentTime`;
      await tv.eval(`${time} = 3`);
      await tv.key("right");
      await tv.need("a preview", `document.querySelector(".preview")`);
      await tv.key("up");
      await tv.need("the jump as the bar hides", `!document.querySelector(".osd") && ${time} > 11`);
      await tv.key("down");
      await tv.need("the bar back", `document.querySelector(".osd .scrub")`);
    },
  },
  {
    // W14.9: the Magic Remote's pointer on the scrubber: the time (and the frame) at the pointer above the bar, a click
    // seeks there, leaving the bar or the cursor hiding takes the preview away.
    name: "player-pointer",
    go: async (tv) => {
      if (!(await tv.eval(`!!document.querySelector(".osd .scrub")`))) return skipUnless(false); // no player
      await Bun.sleep(500); // the last step's OK: a click right after it is the same press (`pressGuard`)
      // The track runs 24 px inside the bar on both sides; the film is 30 s on the fake server, so the middle is 0:15.
      const at = (f: number) =>
        tv.eval<{ x: number; y: number }>(
          `(function(){var r=document.querySelector(".osd .scrub").pageBox(),d=document.querySelector(".player video").duration;return {x:r.left+24+(r.width-48)*${f},y:r.top+r.height/2,d:d}})()`,
        );
      const dur = await tv.eval<number>(`document.querySelector(".player video").duration`);
      const label = (f: number) => {
        const s = Math.round(f * dur);
        return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
      };
      await tv.mouse(await at(0.5));
      await tv.need(
        "the time at the pointer",
        `(document.querySelector(".preview .ptime")||{}).textContent === "${label(0.5)}"`,
      );
      await tv.need("the frame at the pointer", `document.querySelector(".preview .pframe")`);
      await tv.mouse(await at(0.5), true);
      await tv.need(
        "the click's seek",
        `Math.abs(document.querySelector(".player video").currentTime - ${dur * 0.5}) < 2`,
      );
      await tv.mouse(await at(0.2));
      await tv.need(
        "the time at the pointer again",
        `(document.querySelector(".preview .ptime")||{}).textContent === "${label(0.2)}"`,
      );
      await tv.eval(`document.dispatchEvent(new CustomEvent("cursorStateChange",{detail:{visibility:false}}))`);
      await tv.need("no preview once the cursor hides", `!document.querySelector(".preview")`);
      await tv.mouse(await at(0.2));
      await tv.need("the preview back with the cursor", `document.querySelector(".preview .ptime")`);
    },
    after: async (tv) => {
      await tv.mouse({ x: 960, y: 200 }); // off the bar, onto the picture
      await tv.need("no preview once the pointer leaves", `!document.querySelector(".preview")`);
    },
  },
  {
    // The owner, 27 Nov: OK pauses a playing film at once, also with the bar hidden (it only showed the bar), and OK
    // again plays; the paused bar stays up.
    name: "player-ok-pauses",
    go: async (tv) => {
      if (!(await tv.eval(`!!document.querySelector(".osd .scrub")`))) return skipUnless(false); // no player
      const paused = `document.querySelector(".player video").paused`;
      if (!(await tv.focus(".osd .scrub"))) throw new Error("no scrubber to focus");
      await tv.key("up"); // from the scrubber: the picture back, the bar hidden
      await tv.need("a hidden bar", `!document.querySelector(".osd")`);
      await tv.need("playing", `!${paused}`);
      await tv.key("ok");
      await tv.need("paused by OK", paused);
      await tv.need("the paused bar", `document.querySelector(".osd .controls")`);
      // Play focused, no ring on the scrubber (on the C1 it read as "OK jumps there").
      await tv.need("Play focused", `document.activeElement === document.querySelector(".osd .controls .round")`);
      await tv.key("ok"); // Play is focused: it plays again
      await tv.need("playing again", `!${paused}`);
      // OK held on the scrubber: one pause, not one flip per key repeat.
      if (!(await tv.focus(".osd .scrub"))) throw new Error("no scrubber to focus");
      await tv.eval(
        `(function(){var v=document.querySelector(".player video");window.tourFlips=0;v.onplay=v.onpause=function(){window.tourFlips++}})()`,
      );
      await tv.hold();
      await tv.need("one pause for a held OK", `${paused} && window.tourFlips === 1`);
      await tv.key("ok");
      await tv.need("playing after the held OK", `!${paused}`);
    },
  },
  {
    // The owner, 27 Nov: a twitch of the Magic Remote (under 24 px within 300 ms) leaves the picture alone; a real move
    // brings the whole bar up with nothing focused, no preview and no pause, and it hides 3 s after the last move.
    name: "player-pointer-twitch",
    focus: false,
    go: async (tv) => {
      if (!(await hideBar(tv))) return skipUnless(false);
      await tv.mouse({ x: 900, y: 400 });
      await Bun.sleep(400);
      await move(tv, [{ x: 910, y: 404 }]); // 11 px
      await Bun.sleep(500);
      if (await tv.eval(`!!document.querySelector(".osd")`)) throw new Error("a twitch brought the bar up");
      await move(tv, [
        { x: 960, y: 400 },
        { x: 1040, y: 400 },
      ]);
      await tv.need("the pointer's bar", `document.querySelector(".osd:not(.peek) .controls")`);
      await tv.need("nothing focused in it", `!(${focusIn(".osd")})`);
      if (await tv.eval(`!!document.querySelector(".preview")`)) throw new Error("a preview off the scrubber");
      if (await tv.eval(PAUSED)) throw new Error("the pointer paused");
      await shot(tv, "pointer-bar");
      await tv.need("the bar gone 3 s after the last move", `!document.querySelector(".osd")`, 6000);
    },
  },
  {
    // Seen on the C1: the move that brings the pointer's bar up lands where the scrubber then appears, and its time
    // showed only on the next move. T8: the subtitles sit above the bar and the preview while they are up.
    name: "player-pointer-wake-on-scrub",
    focus: false,
    go: async (tv) => {
      if (!(await hideBar(tv))) return skipUnless(false);
      await tv.key("down");
      const r = await tv.eval<{ x: number; y: number }>(
        `(function(){var r=document.querySelector(".osd .scrub").pageBox();return {x:r.left+r.width/2,y:r.top+r.height/2}})()`,
      );
      if (!(await hideBar(tv))) throw new Error("the bar did not hide");
      const lift = `parseFloat(getComputedStyle(document.querySelector(".player")).getPropertyValue("--sub-lift"))`;
      await tv.need("the cues back down", `${lift} === 0`);
      await tv.mouse({ x: r.x - 200, y: r.y });
      await Bun.sleep(400);
      await move(tv, [{ x: r.x - 100, y: r.y }, r]); // the second move wakes the bar, on the scrubber; the hand rests
      await tv.need("the time at the pointer at once", `document.querySelector(".osd .preview .ptime")`);
      await tv.need(
        "the cues above the preview",
        `${lift} + parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--tv-safe-y")) >= document.querySelector(".player video").pageBox().bottom - document.querySelector(".osd .preview").pageBox().top + 13`,
      );
      await shot(tv, "pointer-wake-on-scrub");
    },
    after: (tv) => tv.mouse({ x: 960, y: 200 }),
  },
  {
    // A click on the bare picture pauses and plays like OK.
    name: "player-click-video",
    focus: false,
    go: async (tv) => {
      if (!(await hideBar(tv))) return skipUnless(false);
      await tv.mouse({ x: 960, y: 420 }, true);
      await tv.need("paused by the click", PAUSED);
      await tv.need("the bar up, nothing focused", `document.querySelector(".osd .controls") && !(${focusIn(".osd")})`);
      await shot(tv, "click-paused");
      await Bun.sleep(600); // a second click this soon would be a double click
      await tv.mouse({ x: 960, y: 420 }, true);
      await tv.need("playing after the second click", `!${PAUSED}`);
    },
    after: (tv) => tv.mouse({ x: 960, y: 1079 }),
  },
  {
    // One Magic Remote press with the pointer out comes as a click and an OK keydown, in either order (C1, fa2ede4):
    // it pauses or plays exactly once. Click first, then OK; then OK first, then the click.
    name: "player-press-once",
    focus: false,
    go: async (tv) => {
      if (!(await hideBar(tv))) return skipUnless(false);
      const at = { x: 960, y: 420 };
      const [code, key] = KEYS.ok as [number, string];
      const ok = {
        windowsVirtualKeyCode: code,
        nativeVirtualKeyCode: code,
        key,
        code: key,
        text: "\r",
        unmodifiedText: "\r",
      };
      const click = async () => {
        await tv.send("Input.dispatchMouseEvent", { type: "mousePressed", ...at, button: "left", clickCount: 1 });
        await tv.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...at, button: "left", clickCount: 1 });
      };
      const press = async () => {
        await tv.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...ok });
        await tv.send("Input.dispatchKeyEvent", { type: "char", ...ok });
        await tv.send("Input.dispatchKeyEvent", { type: "keyUp", ...ok });
      };
      await tv.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...at });
      await tv.eval(
        `(function(){var v=document.querySelector(".player video");window.tourFlips=0;v.onplay=v.onpause=function(){window.tourFlips++}})()`,
      );
      await click();
      await press();
      await Bun.sleep(800);
      await tv.need("click then OK: paused once", `${PAUSED} && window.tourFlips === 1`);
      await press();
      await click();
      await Bun.sleep(800);
      await tv.need("OK then click: playing again, once", `!${PAUSED} && window.tourFlips === 2`);
      // A pointer click may come with detail 0 (as a key's own click does): it is still the same press as its OK.
      const click0 = () =>
        tv.eval(
          `document.querySelector(".player video").dispatchEvent(new MouseEvent("click",{bubbles:true,cancelable:true,detail:0}))`,
        );
      await press();
      await click0();
      await Bun.sleep(800);
      await tv.need("OK then a detail-0 click: paused once", `${PAUSED} && window.tourFlips === 3`);
      await click0();
      await press();
      await Bun.sleep(800);
      await tv.need("a detail-0 click then OK: playing again, once", `!${PAUSED} && window.tourFlips === 4`);
    },
    after: (tv) => tv.mouse({ x: 960, y: 1079 }),
  },
  {
    // OK on a peek after a row of Lefts: the row's seek is made first (two Lefts = −20 s), then the film pauses and
    // the peek becomes the paused bar. The peek has no focus ring, no knob, no "OK jumps there".
    name: "player-peek-ok",
    go: async (tv) => {
      if (!(await hideBar(tv))) return skipUnless(false);
      await tv.eval(`document.querySelector(".player video").currentTime = 25`);
      await Bun.sleep(400); // the key handler follows the bar's state after the next render
      await tv.key("left");
      await tv.need("the peek", `document.querySelector(".osd.peek")`);
      await tv.need("no focus in the peek", `!(${focusIn(".osd")})`);
      const knob = await tv.eval<number>(`document.querySelector(".osd .knob").pageBox().width`);
      if (knob > 0) throw new Error(`the peek shows the knob (${knob} px)`);
      if (await tv.eval(`!!document.querySelector(".preview")`)) throw new Error("the peek shows a preview");
      await shot(tv, "peek");
      await sendKeys(tv, ["left", "ok"]); // the second Left and OK at once, before the row settles
      await tv.need("paused by OK", PAUSED);
      await tv.need("the row's seek made", `Math.abs(document.querySelector(".player video").currentTime - 5) < 1.5`);
      await tv.need("the paused bar", `document.querySelector(".osd:not(.peek) .controls")`);
      await tv.need("Play focused", `document.activeElement === document.querySelector(".osd .controls .round")`);
      await Bun.sleep(5500); // paused: the bar stays
      if (!(await tv.eval(`!!document.querySelector(".osd .controls")`))) throw new Error("the paused bar hid");
    },
    after: async (tv) => {
      await tv.key("ok"); // OK in the paused bar plays again
      await tv.need("playing", `!${PAUSED}`);
    },
  },
  {
    // Up from a peek puts focus on the scrubber; then Right moves the preview and OK jumps there, as before.
    name: "player-peek-up-ok",
    go: async (tv) => {
      if (!(await hideBar(tv))) return skipUnless(false);
      await tv.eval(`document.querySelector(".player video").currentTime = 2; window.t0 = performance.now()`);
      await Bun.sleep(400);
      await tv.key("right");
      await tv.need("the peek", `document.querySelector(".osd.peek")`);
      await tv.key("up");
      await tv.need("the scrubber focused", `document.activeElement.getAttribute("data-key") === "scrub"`);
      // The video keeps playing: ahead of plain playback from 2 by most of the peek's 10 s (2 without it), however slow the runner.
      await tv.need(
        "the peek's seek made",
        `document.querySelector(".player video").currentTime - (performance.now() - window.t0) / 1000 > 7`,
      );
      await tv.key("right");
      await tv.need(
        "the preview with its OK",
        `/OK/.test((document.querySelector(".preview .tv-caption") || {}).textContent || "")`,
      );
      const to = await tv.eval<string>(`document.querySelector(".preview .ptime").textContent`);
      await shot(tv, "peek-up-preview");
      await tv.key("ok");
      await tv.need(
        "the jump",
        `!document.querySelector(".preview") && Math.abs(document.querySelector(".player video").currentTime - ${clockS(to)}) < 1.5`,
      );
    },
    after: (tv) => tv.eval(`document.querySelector(".player video").currentTime = 3`),
  },
  {
    name: "audio-menu",
    go: async (tv) => {
      if (!(await tv.focus(".osd .controls button", "tvAudio"))) return skipUnless(false);
      await tv.key("ok");
      await tv.need("the audio menu", `document.querySelector(".player .tvpanel")`);
    },
  },
  {
    name: "subtitle-menu",
    go: async (tv) => {
      if (!(await tv.eval(`!!document.querySelector(".player .tvpanel")`))) return skipUnless(false); // no player
      await tv.key("back"); // closes the menu
      await tv.key("down"); // W12.1: Up hides the bar; Down brings it up or moves from the scrubber to Play
      await tv.need("the player bar", `document.querySelector(".osd .controls")`);
      if (!(await tv.focus(".osd .controls button", "tvSubtitles"))) return skipUnless(false);
      await tv.key("ok");
      await tv.need("the subtitle menu", `document.querySelector(".player .tvpanel")`);
    },
  },
  {
    // The owner, 27 Nov: the subtitles sit above the bar exactly while the bar's foot shows, an open panel has no say of
    // its own; a long centred line keeps to the picture left of the panel (the shot shows it).
    name: "player-subs-panel",
    go: async (tv) => {
      if (!(await tv.eval(`!!document.querySelector(".player .tvpanel")`))) return skipUnless(false); // no player
      await tv.eval(`document.querySelector(".player video").currentTime = 3`); // the cue runs 0:00–0:30
      if (!(await tv.focus('.tvpanel [data-key="subtitle/0"]'))) return skipUnless(false);
      await tv.key("ok"); // picks it; the panel closes
      const v = `document.querySelector(".player video")`;
      // The player draws the cues itself (C1-3): the track is read hidden, its lines are boxes in `.cues`.
      await tv.need("the cue showing", `${v}.textTracks.length && document.querySelector(".player .cues span")`);
      const lift = `parseFloat(getComputedStyle(document.querySelector(".player")).getPropertyValue("--sub-lift"))`;
      const follows = `(${lift} > 0) === !!document.querySelector(".osd .foot")`;
      await tv.need("the bar up, the cues above it", `document.querySelector(".osd .foot") && ${lift} > 0`);
      if (!(await tv.focus(".osd .controls button", "tvSubtitles"))) throw new Error("no Subtitles button");
      await tv.key("ok");
      await tv.need("the panel again", `document.querySelector(".player.side .tvpanel")`);
      await tv.need("the cues following the bar's foot under the panel", follows);
      await Bun.sleep(300); // the lift's transition
    },
  },
  {
    // T8 (C1, fa2ede4): a cue on screen and the pointer resting on the scrubber: the cue sits above the preview's
    // frame, not level with it (the shot shows it). The subtitle panel opens again for the next step.
    name: "player-subs-preview",
    focus: false,
    go: async (tv) => {
      if (!(await tv.eval(`!!document.querySelector(".player .tvpanel")`))) return skipUnless(false); // no player
      await tv.key("back"); // closes the panel; the subtitles stay on
      if (!(await hideBar(tv))) throw new Error("the bar did not hide");
      await tv.key("down");
      const r = await tv.eval<{ x: number; y: number }>(
        `(function(){var r=document.querySelector(".osd .scrub").pageBox();return {x:r.left+r.width*0.6,y:r.top+r.height/2}})()`,
      );
      await tv.mouse({ x: r.x - 120, y: r.y });
      await move(tv, [{ x: r.x - 60, y: r.y }, r]);
      await tv.need("the frame at the pointer", `document.querySelector(".osd .preview .pframe")`);
      await tv.need(
        "the cue 16 px above the frame",
        `parseFloat(getComputedStyle(document.querySelector(".player")).getPropertyValue("--sub-lift")) + parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--tv-safe-y")) >= document.querySelector(".player video").pageBox().bottom - document.querySelector(".osd .preview").pageBox().top + 13`,
      );
      await Bun.sleep(400); // the lift's transition
      await shot(tv, "subs-preview");
      await tv.mouse({ x: 960, y: 200 });
      if (!(await tv.focus(".osd .controls button", "tvSubtitles"))) throw new Error("no Subtitles button");
      await tv.key("ok");
      await tv.need("the panel again", `document.querySelector(".player.side .tvpanel")`);
    },
  },
  {
    // The owner, 27 Nov: Back while a row of seeks is pending closes the player; the row's target is the resume point
    // (the last heartbeat carries it before the session ends) and the picture is not sought there on the way out.
    name: "player-back-pending",
    focus: false,
    go: async (tv) => {
      if (!fake) return "skip"; // what the server heard only shows on the fake
      if (!(await tv.eval(`!!document.querySelector(".player .tvpanel")`))) return skipUnless(false);
      await tv.key("back"); // closes the panel
      if (!(await hideBar(tv))) throw new Error("the bar did not hide");
      // A Right before a Left's row settled adds to the row: −10 s then +10 s is one seek, back where the row began.
      const v = `document.querySelector(".player video")`;
      await tv.eval(`${v}.currentTime = 20`);
      await Bun.sleep(600);
      await tv.eval(`window.tourRow=0;${v}.addEventListener("seeking",function(){window.tourRow++})`);
      const left = { windowsVirtualKeyCode: 37, nativeVirtualKeyCode: 37, key: "ArrowLeft", code: "ArrowLeft" };
      await tv.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...left });
      await tv.send("Input.dispatchKeyEvent", { type: "keyUp", ...left });
      const right = { windowsVirtualKeyCode: 39, nativeVirtualKeyCode: 39, key: "ArrowRight", code: "ArrowRight" };
      await tv.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...right }); // well within the 400 ms
      await tv.send("Input.dispatchKeyEvent", { type: "keyUp", ...right });
      await Bun.sleep(700);
      const row = await tv.eval<{ seeks: number; at: number }>(`({seeks:window.tourRow,at:${v}.currentTime})`);
      if (row.seeks !== 1 || Math.abs(row.at - 20.5) > 1.5)
        throw new Error(`Left and Right: ${row.seeks} seeks to ${row.at} s, not one back to about 20 s`);
      if (!(await hideBar(tv))) throw new Error("the bar did not hide");
      await tv.eval(
        `(function(v){v.currentTime=25;window.tourSeeks=0;setTimeout(function(){v.addEventListener("seeking",function(){window.tourSeeks++})},300)})(document.querySelector(".player video"))`,
      );
      await Bun.sleep(600);
      const before = { beats: fake.beats.length, ends: fake.ends };
      await sendKeys(tv, ["left", "left", "back"]); // within the 400 ms the row needs to settle
      await tv.need("the player closed", `!document.querySelector(".player")`);
      for (let i = 0; i < 40 && fake.ends === before.ends; i++) await Bun.sleep(100);
      if (fake.ends === before.ends) throw new Error("the session did not end");
      const last = fake.beats[fake.beats.length - 1];
      if (fake.beats.length === before.beats || !last || Math.abs(last.positionMs - 5000) > 1500)
        throw new Error(`the resume point is ${last && last.positionMs} ms, not the row's target (about 5000)`);
      const seeks = await tv.eval<number>("window.tourSeeks");
      if (seeks) throw new Error(`the picture was sought ${seeks} times on the way out`);
    },
  },
  {
    name: "series",
    go: async (tv) => {
      await tv.key("back");
      await tv.key("back"); // the menu, then the player
      await tv.menu("series");
      await tv.need("a series card", focusIn(".lgrid"));
    },
  },
  {
    name: "series-page",
    go: async (tv) => {
      await tv.key("ok");
      await tv.need("the series page", `document.querySelector(".title.series h1") && ${focusIn(".title")}`);
      await Bun.sleep(500);
    },
  },
  {
    // Long OK on an episode: its whole description (Up reaches it, Down reads on), watched or not, the season up to it.
    name: "episode-options",
    allow: [/"Hold OK: more"/], // the page's hint is behind the opaque panel, level with the panel's own
    go: async (tv) => {
      if (!(await tv.focus('.episodes [data-key^="episode/"]:nth-of-type(3)'))) return skipUnless(false);
      await tv.hold();
      await tv.need("the options panel", focusIn(".tvpanel .plist"));
      if (!fake) return;
      await tv.key("up");
      await tv.key("down");
      await tv.need(
        "the description read on",
        `${AT} === "panel/text" && document.activeElement.firstElementChild.scrollTop > 0`,
      );
    },
    after: async (tv) => {
      if (!fake) return tv.key("back"); // the household's own marks stay as they are
      const line = await tv.eval(
        `document.querySelector('.episodes [data-key^="episode/"]:nth-of-type(3)').textContent`,
      );
      await tv.focus('[data-key="opt/upto"]');
      await tv.key("ok");
      await tv.need(
        "the episode marked, focus back on it",
        `${focusIn(".episodes")} && document.activeElement.textContent !== ${JSON.stringify(line)}`,
      );
    },
  },
  {
    // Local: the fake refuses every item but the film, so this is the playback error. On the C1 it is whatever
    // happens; a picture that plays is skipped. The copy that just failed is not offered (the fake has one).
    name: "play-error",
    go: async (tv) => {
      if (!(await tv.focus(".title .actions button"))) return skipUnless(false);
      await tv.key("ok");
      if (!(await tv.until(`document.querySelector(".perror")`, 30_000))) return skipUnless(false);
      const offers = await tv.eval<number>(`document.querySelectorAll(".perror .actions button").length`);
      if (fake && offers !== 2) throw new Error(`${offers} buttons, not "Try again" and "Details" alone`);
    },
  },
  {
    name: "my-list",
    go: async (tv) => {
      await tv.menu("mylist");
      await tv.need("My list", `document.querySelector(".lpage h1")`);
      await Bun.sleep(500);
    },
  },
  {
    // Long OK on a card opens its options panel (TvMyList); focus starts inside and stays there.
    name: "options",
    go: async (tv) => {
      if (!(await tv.focus(`.lgrid [data-ti]`))) return skipUnless(false);
      await tv.hold();
      await tv.need("the options panel", focusIn(".tvpanel"));
      await tv.key("down", 3);
      await tv.need("focus kept in the panel", focusIn(".tvpanel"));
    },
    after: async (tv) => {
      if (await tv.eval(`!!document.querySelector(".tvpanel")`)) await tv.key("back");
    },
  },
  {
    name: "collections",
    go: async (tv) => {
      await tv.menu("collections");
      return skipUnless(await tv.until(focusIn(".lgrid")));
    },
  },
  {
    // C1 tour #11: OK on a collection opens it (it once started playback).
    name: "collection",
    go: async (tv) => {
      await tv.key("ok");
      await tv.need("the collection's titles", `${AT} && ${AT}.indexOf("co/") === 0`);
      // One of three is watched there: the page goes on with the second part and marks the first.
      if (fake)
        await tv.need(
          "the next part first",
          `${AT} === "co/next" && document.querySelectorAll(".card.seen").length === 1`,
        );
    },
  },
  {
    // TvBrowse: OK on a genre in the rail narrows the grid and moves focus to its first poster; the genre stays
    // marked and Left goes back to it.
    name: "movies-genre",
    go: async (tv) => {
      await tv.menu("movies");
      await tv.need("a movie card", focusIn(".lgrid"));
      const genre = `.rail [data-key^="genre/"]:not([data-key="genre/"])`;
      if (!(await tv.focus(genre))) return skipUnless(false);
      const key = await tv.eval<string>(`document.activeElement.getAttribute("data-key")`);
      await tv.key("ok");
      await tv.need("the genre marked", `document.querySelector('.rail .on[data-key="${key}"]')`);
      await tv.need("focus on the genre's first poster", focusIn(".lgrid"), 15_000);
      await tv.key("left");
      await tv.need("Left back on the marked genre", `document.activeElement.getAttribute("data-key") === "${key}"`);
      await tv.key("right");
    },
  },
  {
    // "Sortieren" opens a panel with the three orders, the current one focused.
    name: "movies-sort",
    go: async (tv) => {
      if (!(await tv.focus(`[data-key="browse/sort"]`))) return skipUnless(false);
      await tv.key("ok");
      await tv.need("the order panel", focusIn(".tvpanel"));
    },
    after: async (tv) => {
      if (await tv.eval(`!!document.querySelector(".tvpanel")`)) await tv.key("back");
    },
  },
  {
    name: "search",
    go: async (tv) => {
      await tv.menu("search");
      await tv.need("the keyboard", focusIn(".tvsearch"));
      for (const k of ["a", "n"]) {
        await tv.focus(`[data-key="key/${k}"]`);
        await tv.key("ok");
      }
      return skipUnless(await tv.until(`document.querySelector(".hits .card")`, 10_000));
    },
  },
  {
    // The people row above the titles: OK opens the person page, Back returns to the hits with focus on that person.
    name: "search-person",
    go: async (tv) => {
      if (!(await tv.until(`document.querySelector('[data-key^="searchperson/"]')`, 2000))) return skipUnless(false);
      await tv.focus(`[data-key^="searchperson/"]`);
      const key = await tv.eval(`document.activeElement.getAttribute("data-key")`);
      await tv.key("ok");
      await tv.need("the person page", `!!document.querySelector(".person")`);
      await tv.key("back");
      await tv.need(
        "that person focused again",
        `document.activeElement.getAttribute("data-key") === ${JSON.stringify(key)}`,
      );
      await tv.need("the hits again", `!!document.querySelector(".hits .card")`);
    },
  },
  {
    // People and no titles: the people row alone (no "nothing found"), at most six, all inside the safe area.
    name: "search-people-only",
    go: async (tv) => {
      if (!fake) return "skip"; // the C1's server has no such query
      await tv.focus(`.tvsearch .kbrow button:last-child`); // Delete, twice: "an" goes
      await tv.key("ok", 2);
      await tv.focus(`[data-key="key/x"]`);
      await tv.key("ok");
      await tv.need(
        "people only",
        `document.querySelectorAll(".hits .people .cast").length > 2 && !document.querySelector(".hits .card")`,
      );
      const row = await tv.eval<{ n: number; right: number; none: boolean }>(
        `(function(){var c=document.querySelectorAll(".hits .people .cast");var r=c[c.length-1].pageBox();return {n:c.length,right:r.right,none:/Nothing|Nichts|No results/.test(document.querySelector(".hits").textContent)}})()`,
      );
      if (row.n !== 6) throw new Error(`${row.n} people in the row, not 6`);
      if (row.right > 1920 - 96) throw new Error(`the sixth person ends at ${row.right} px, past the safe area`);
      if (row.none) throw new Error("people alone said nothing found");
      await tv.focus(`[data-key^="searchperson/"]`);
    },
  },
  {
    // The avatar is always there (one profile too) and opens the profile panel.
    name: "profile-panel",
    allow: [/"DE" and "A"/], // --fullhd: the menu's chip is behind the opaque panel, right under the avatar's letter
    go: async (tv) => {
      await tv.menu("avatar");
      await tv.need("the profile panel", focusIn(".tvpanel"));
    },
  },
  {
    name: "settings",
    go: async (tv) => {
      if (!(await tv.focus(`[data-key="me/settings"]`))) throw new Error("no settings in the profile panel");
      await tv.key("ok");
      await tv.need("settings", `document.querySelector(".tvsettings") && ${focusIn(".tvsettings")}`);
      // T4: Right from the rail reaches the "Languages shown" chips, not the menu's "My list".
      await tv.key("right");
      await tv.need("the language chips", `document.activeElement.getAttribute("data-key").indexOf("setchip/") === 0`);
      await tv.key("left");
    },
  },
  {
    // TvSignOut: the question with "Abbrechen" focused; the tour never signs out (on the C1 that needs a phone).
    name: "sign-out",
    go: async (tv) => {
      await tv.home();
      await tv.menu("avatar");
      await tv.need("the profile panel", focusIn(".tvpanel"));
      await tv.focus(`[data-key="me/signout"]`);
      await tv.key("ok");
      await tv.need("Abbrechen focused", `document.activeElement.getAttribute("data-key") === "signout/cancel"`);
    },
  },
  {
    name: "profiles",
    go: async (tv) => {
      if (fake) fake.twoProfiles = true;
      await tv.menu("avatar");
      await tv.need("the profile panel", focusIn(".tvpanel"));
      await tv.focus(`[data-key="me/switch"]`);
      await tv.key("ok");
      await tv.need("Wer schaut?", `document.querySelector(".who") && ${focusIn(".faces")}`);
    },
  },
  {
    name: "pin",
    go: async (tv) => {
      const pinFace = `[].filter.call(document.querySelectorAll(".face"),function(f){return f.querySelector(".meta") && ${JSON.stringify(
        Object.values(strings).map((l) => l.profileHasPin),
      )}.some(function(w){return f.querySelector(".meta").textContent.indexOf(w)>=0})})[0]`;
      if (!(await tv.eval(`!!(${pinFace})`))) return skipUnless(false);
      await tv.eval(`(${pinFace}).focus()`);
      await tv.key("ok");
      await tv.need("the PIN pad", `document.querySelector(".pinpad") && ${focusIn(".pinpad")}`);
    },
    after: async (tv) => {
      if (await tv.eval(`!!document.querySelector(".pinpad")`)) await tv.key("back");
      if (await tv.eval(`!!document.querySelector(".who")`)) {
        await tv.focus(".face[data-primary]");
        await tv.key("ok");
        await tv.need("home again", `document.querySelector(".tvhome")`, 15_000);
      }
      if (fake) fake.twoProfiles = false;
    },
  },
  {
    // Back on a card at Start goes to the menu first, Back there asks; "Bleiben" is focused.
    name: "exit",
    go: async (tv) => {
      await tv.home();
      for (let i = 0; i < 3 && !(await tv.eval(`!!document.querySelector(".exit")`)); i++) await tv.key("back");
      await tv.need("the exit question", `document.querySelector(".exit") && ${focusIn(".exit")}`);
    },
  },
  {
    // The screensaver after 3 idle minutes: the page's clock is moved on (Date.now, patched before the app loaded). The
    // key that wakes the TV gives the focus back to the card that had it.
    name: "screensaver",
    focus: false,
    go: async (tv) => {
      await tv.key("back"); // cancels the exit question
      await tv.key("down");
      await tv.need("a card", focusIn(".tvhome .rows"));
      await tv.eval(`window.tourAt = ${AT}; window.catodiSkew = 4 * 60000`);
      await tv.need("the screensaver", `document.querySelector(".saver")`, 15_000);
    },
    after: async (tv) => {
      await tv.key("right");
      await tv.need("the same card again", `!document.querySelector(".saver") && ${AT} === window.tourAt`);
    },
  },
];

/** Moves Date.now on by window.catodiSkew; installed before the app's scripts so the screensaver's clock reads it. */
/** An element's box in the page's own 1920×1080 pixels, also when `--fullhd` zooms the page (current Chromium reports
 * window pixels then). */
const BOX =
  "Element.prototype.pageBox=function(){var r=this.getBoundingClientRect(),k=innerWidth===1280?1.5:1;return {left:r.left*k,top:r.top*k,right:r.right*k,bottom:r.bottom*k,width:r.width*k,height:r.height*k,x:r.left*k,y:r.top*k}}";
const SKEW = "(function(n){Date.now=function(){return n()+(window.catodiSkew||0)}})(Date.now)";
/**
 * The tour's LAN for the start screen (startWith): a hello answers only from the base URLs `catodi.tour.lan` names
 * ("*": all; unset: none), so the sweep finds what a step wants and never the network the tour runs on.
 */
const LAN =
  '(function(f){window.fetch=function(u){var s=String(u),k=localStorage.getItem("catodi.tour.lan")||"";if(s.indexOf("/api/v1/hello")>0&&k!=="*"&&!k.split(" ").some(function(b){return b&&s.indexOf(b+"/")===0}))return Promise.reject(new TypeError("tour: no answer"));return f.apply(this,arguments)}})(window.fetch)';

type Result = { step: string; status: "ok" | "skipped" | "failed"; findings: string[]; shot?: string };

async function tour(tv: Tv): Promise<Result[]> {
  const results: Result[] = [];
  for (const [i, step] of STEPS.entries()) {
    if (Date.now() > DEADLINE) {
      results.push({ step: step.name, status: "failed", findings: ["not reached: the 3-minute budget is spent"] });
      continue;
    }
    const shotName = `${String(i + 1).padStart(2, "0")}-${step.name}.jpg`;
    let status: Result["status"] = "ok";
    let found: string[] = [];
    try {
      if ((await step.go(tv)) === "skip") status = "skipped";
      else found = findings(await tv.eval<Snapshot>(COLLECT), { focus: step.focus });
    } catch (e) {
      status = "failed";
      found = [(e as Error).message];
    }
    const allow = step.allow || [];
    found = found.filter((f) => !allow.some((a) => a.test(f)));
    const shot = await tv.send("Page.captureScreenshot", { format: "jpeg", quality: 80 });
    writeFileSync(join(out, shotName), Buffer.from(String(shot.data), "base64"));
    // TOUR_PROBE=<file with a JS expression>: its value per screen, printed (a debugging aid for the layout).
    if (process.env.TOUR_PROBE)
      console.log(
        `  probe ${step.name}: ${JSON.stringify(await tv.eval(await Bun.file(process.env.TOUR_PROBE).text()).catch((e: Error) => e.message))}`,
      );
    if (step.after)
      await step.after(tv).catch((e: Error) => {
        status = "failed";
        found.push(`after the shot: ${e.message}`);
      });
    results.push({ step: step.name, status, findings: found, shot: shotName });
    const mark = status === "skipped" ? "–" : found.length ? "✗" : "✓";
    console.log(
      `${mark} ${step.name}${status === "skipped" ? " (skipped)" : ""}${found.map((f) => `\n    ${f}`).join("")}`,
    );
  }
  return results;
}

/** The checks catch what they are for: a page with focus in the overscan band, two texts on top of each other, 14 px text. */
async function selfCheck(tv: Tv) {
  const planted = `<body style="margin:0;background:#000;color:#fff"><button id="f" style="position:absolute;left:1860px;top:500px;font-size:24px">Off</button><p style="position:absolute;left:200px;top:200px;font-size:30px;margin:0">Overlap one</p><p style="position:absolute;left:210px;top:210px;font-size:30px;margin:0">Overlap two</p><p style="position:absolute;left:200px;top:400px;font-size:14px;margin:0">Tiny</p><script>document.getElementById("f").focus()</script></body>`;
  await tv.send("Page.navigate", { url: `data:text/html,${encodeURIComponent(planted)}` });
  await tv.need("the planted page", `document.activeElement && document.activeElement.id === "f"`);
  const got = findings(await tv.eval<Snapshot>(COLLECT)).join("\n");
  for (const want of ["focus outside the safe area", "text overlaps", "text under 22 px"])
    if (!got.includes(want)) throw new Error(`the checks missed "${want}" on the planted page:\n${got}`);
  console.log("✓ the checks catch planted cases (off-screen focus, overlap, small text)");
}

function report(results: Result[]) {
  const rows = results.map(
    (r) => `| ${r.step} | ${r.status} | ${r.findings.join("<br>") || "—"} | ${r.shot ? `![](${r.shot})` : "—"} |`,
  );
  const md = `# TV tour (${C1 ? "LG C1" : "local Chromium"}, ${new Date().toISOString()})\n\n| Screen | Status | Findings | Shot |\n|---|---|---|---|\n${rows.join("\n")}\n`;
  writeFileSync(join(out, "report.md"), md);
}

async function local(): Promise<Result[]> {
  const fakeServer = await import("../../apps/tv-web/e2e-fake.ts");
  fake = fakeServer.seen;
  const ab = async (...cmd: string[]) => {
    const p = Bun.spawn(["agent-browser", "--session", SESSION, ...cmd], { stdout: "pipe", stderr: "pipe" });
    const [o, e] = [await new Response(p.stdout).text(), await new Response(p.stderr).text()];
    if ((await p.exited) !== 0) throw new Error(`agent-browser ${cmd.join(" ")}: ${e || o}`);
    return o.trim().replace(/^"|"$/g, "");
  };
  fakeServer.makeStream();
  if (!process.env.E2E_NO_BUILD) {
    const tvWeb = join(import.meta.dir, "../../apps/tv-web");
    const b = Bun.spawnSync(["bun", "build.ts"], { cwd: tvWeb, stdout: "inherit", stderr: "inherit" });
    if (b.exitCode !== 0) throw new Error("tv-web build failed");
  }
  let c: Awaited<ReturnType<typeof cdp>> | undefined;
  try {
    // TOUR_CDP=http://host:port: a Chromium started elsewhere (a container with the GPU) instead of agent-browser's.
    const remote = process.env.TOUR_CDP;
    if (!remote) {
      await ab("open", "about:blank");
      await ab("set", "viewport", "1920", "1080");
    }
    c = await cdp(
      remote
        ? ((await (await fetch(`${remote}/json/version`)).json()) as { webSocketDebuggerUrl: string })
            .webSocketDebuggerUrl
        : await ab("get", "cdp-url"),
    );
    if (remote) await c.send("Target.createTarget", { url: "about:blank" });
    const { targetInfos } = (await c.send("Target.getTargets")) as {
      targetInfos: { targetId: string; type: string; url: string }[];
    };
    // agent-browser's own tab, not the first page: Playwright's Chromium also keeps a hidden New Tab, where no
    // frame is drawn, so every screenshot waited minutes and the app never got past the sign-in (CI run 704).
    const target = targetInfos.find((t) => t.type === "page" && t.url === "about:blank");
    if (!target) throw new Error("no about:blank page target");
    const { sessionId } = (await c.send("Target.attachToTarget", { targetId: target.targetId, flatten: true })) as {
      sessionId: string;
    };
    c.session = sessionId;
    // Our own CDP session's size (agent-browser's override lives on its session).
    // --fullhd: the 1280×720 window LG's Full HD models give the app; the page zooms itself to fit.
    const fullhd = process.argv.includes("--fullhd");
    await c.send("Emulation.setDeviceMetricsOverride", {
      width: fullhd ? 1280 : 1920,
      height: fullhd ? 720 : 1080,
      deviceScaleFactor: 1,
      mobile: false,
    });
    // The steps point in page pixels; a zoomed page's window is smaller.
    const raw = c.send;
    const scaled = (p: { x: number; y: number }) => ({ ...p, x: p.x / 1.5, y: p.y / 1.5 });
    const send: typeof raw = (method, params) =>
      raw(
        method,
        fullhd && method === "Input.dispatchMouseEvent" && params ? scaled(params as { x: number; y: number }) : params,
      );
    const tv = new Tv(send, async () => {
      fakeServer.seen.approved = true;
    });
    if (!fullhd) await selfCheck(tv); // the planted page is drawn for 1920×1080 and never zooms
    await c.send("Page.enable");
    await c.send("Page.bringToFront");
    await c.send("Page.addScriptToEvaluateOnNewDocument", { source: `${BOX};${SKEW}` });
    await c.send("Page.addScriptToEvaluateOnNewDocument", { source: LAN });
    await c.send("Page.navigate", { url: fakeServer.page });
    return await tour(tv);
  } finally {
    c?.ws.close();
    await ab("close").catch(() => "");
    fakeServer.server.stop(true);
  }
}

async function c1(): Promise<Result[]> {
  const base = process.env.CDP || "http://localhost:9334";
  const pages = (await (await fetch(`${base}/json`)).json()) as { type: string; webSocketDebuggerUrl: string }[];
  const page = pages.find((p) => p.type === "page");
  if (!page) throw new Error(`no page at ${base}/json: is the app open and the inspector forwarded?`);
  const c = await cdp(page.webSocketDebuggerUrl);
  try {
    const tv = new Tv(c.send, async (tv) => {
      console.log("  the TV shows a sign-in code: approve it on a phone (waiting up to 5 minutes)");
      await tv.need("the sign-in", `!document.querySelector(".signin")`, 300_000);
    });
    await c.send("Page.enable");
    await c.send("Page.addScriptToEvaluateOnNewDocument", { source: `${BOX};${SKEW}` });
    await c.send("Page.addScriptToEvaluateOnNewDocument", { source: LAN });
    await c.send("Page.reload"); // the clock patch must be in before the app's scripts; the sign-in is kept
    await Bun.sleep(1000);
    return await tour(tv);
  } finally {
    c.ws.close();
  }
}

if (import.meta.main) {
  mkdirSync(out, { recursive: true });
  // The last resort past the budget: a hang outside CDP (agent-browser, the build) still ends the run.
  if (!C1)
    setTimeout(
      () => {
        console.error("✗ tv tour: over its 3-minute budget");
        process.exit(1);
      },
      DEADLINE - Date.now() + 30_000,
    ).unref();
  let failed = false;
  try {
    const results = await (C1 ? c1() : local());
    report(results);
    const bad = results.filter((r) => r.status === "failed" || r.findings.length || (!C1 && r.status === "skipped"));
    console.log(`\n${results.length} screens, ${bad.length} with findings; shots and report.md in ${out}`);
    failed = !C1 && bad.length > 0;
  } catch (e) {
    failed = true;
    console.error(`✗ tv tour: ${(e as Error).message}`);
  }
  process.exit(failed ? 1 : 0);
}
