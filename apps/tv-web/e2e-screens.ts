// `bun run e2e:screens`: the library screens in Chromium against a fake server that answers the screen routes with
// generated cards. Measures the first card (navigation start → first card rendered, read from
// `window.catodiFirstCard`) cold and with the CPU slowed 4× over CDP (a rough stand-in for the C1, not a substitute:
// the real number comes from the TV, spec.md "Timing"), then drives the remote: rows, remembered focus per row,
// OK into a title, seasons, Back onto the same card, browse with paging and a genre, chips, Back at the root asking
// before leaving; and checks that revisits revalidate with the ETag (304). Then the player (W3.8): Play on a movie
// with a resume point, a 30 s HLS stream ffmpeg makes up front, heartbeats, the subtitle menu, "Report a problem",
// Back ending the session; and the same stream again through hls.js with native HLS hidden from the probe.
//
//   SHOTS=<dir>   also save screenshots there
//
// Needs agent-browser, Chromium and ffmpeg on PATH. Not part of `bun test`.
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { id, LONG, makeStream, media, page, seen, server } from "./e2e-fake.ts";

// One browser session per run: builders in parallel worktrees share this container and its agent-browser daemon.
const SESSION = `catodi-tv-screens-${process.pid}`;
const dir = import.meta.dir;
const shots = process.env.SHOTS;

// --- driving Chromium -------------------------------------------------------------------------------------------
async function ab(...cmd: string[]): Promise<string> {
  const p = Bun.spawn(["agent-browser", "--session", SESSION, ...cmd], { stdout: "pipe", stderr: "pipe" });
  const [out, err] = [await new Response(p.stdout).text(), await new Response(p.stderr).text()];
  if ((await p.exited) !== 0) throw new Error(`agent-browser ${cmd.join(" ")}: ${err || out}`);
  return out.trim();
}
async function until(what: string, js: string, timeoutMs = 10_000): Promise<string> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = (await ab("eval", js)).replace(/^"|"$/g, "");
    if (v && v !== "null" && v !== "false" && v !== "undefined") return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}; focus on ${await focused()}`);
    await Bun.sleep(100);
  }
}
const focused = () =>
  ab("eval", `document.activeElement.getAttribute("data-key") || document.activeElement.textContent`);
/**
 * Waits for the frame after now (rAF, then a task), as a remote's key repeat does (tools/e2e/tv-budget.ts): the
 * render a focus or a landing starts (browse's window and next page, home's full rows) lands before the next key.
 */
async function frame() {
  await ab(
    "eval",
    "window.catodiFrame=0;requestAnimationFrame(function(){setTimeout(function(){window.catodiFrame=1},0)})",
  );
  await until("the next frame", "window.catodiFrame === 1");
}
async function press(key: string, expectKey: string) {
  await ab("press", key);
  await until(
    `focus on ${expectKey}`,
    `document.activeElement.getAttribute("data-key") === ${JSON.stringify(expectKey)}`,
  );
  await frame();
}
const shot = (name: string) => (shots ? ab("screenshot", join(shots, `${name}.png`)) : Promise.resolve(""));

/** Slows the page's CPU over CDP (Emulation.setCPUThrottlingRate on the page target). */
async function throttle(rate: number) {
  const url = (await ab("get", "cdp-url")).replace(/^"|"$/g, "");
  const ws = new WebSocket(url);
  await new Promise((ok, fail) => {
    ws.onopen = ok;
    ws.onerror = fail;
  });
  let n = 0;
  const send = (method: string, params: object, sessionId?: string) =>
    new Promise<Record<string, unknown>>((ok, fail) => {
      const mid = ++n;
      const on = (e: MessageEvent) => {
        const m = JSON.parse(String(e.data));
        if (m.id !== mid) return;
        ws.removeEventListener("message", on);
        if (m.error) fail(new Error(JSON.stringify(m.error)));
        else ok(m.result);
      };
      ws.addEventListener("message", on);
      ws.send(JSON.stringify({ id: mid, method, params, sessionId }));
    });
  const { targetInfos } = (await send("Target.getTargets", {})) as {
    targetInfos: { targetId: string; type: string; url: string }[];
  };
  const target = targetInfos.filter((t) => t.type === "page" && t.url.startsWith(page))[0];
  if (!target) throw new Error("no page target to throttle");
  const { sessionId } = (await send("Target.attachToTarget", { targetId: target.targetId, flatten: true })) as {
    sessionId: string;
  };
  await send("Emulation.setCPUThrottlingRate", { rate }, sessionId);
  return () => ws.close(); // the throttle lasts as long as this session
}

async function firstCard(): Promise<number> {
  await ab(
    "eval",
    `localStorage.setItem("catodi.server", ${JSON.stringify(page.slice(0, -1))}); localStorage.setItem("catodi.token.sv_fake", "t")`,
  );
  await ab("reload");
  return Number(await until("the first card", "window.catodiFirstCard && Math.round(window.catodiFirstCard)"));
}

async function main() {
  if (shots) mkdirSync(shots, { recursive: true });
  makeStream();
  const build = Bun.spawnSync(["bun", "build.ts"], { cwd: dir, stdout: "inherit", stderr: "inherit" });
  if (build.exitCode !== 0) throw new Error("tv-web build failed");

  await ab("open", page);
  await ab("set", "viewport", "1920", "1080");
  const cold = await firstCard();
  const close = await throttle(4);
  const slow = await firstCard();
  close();
  console.log(`✓ first card: ${cold} ms, ${slow} ms with the CPU slowed 4× (budget on the C1: 2000 ms)`);
  await firstCard(); // back to full speed (a reload keeps no throttle once the CDP session is gone)

  // Home lands on its primary action, the first Continue watching card; the stage shows that title (no carousel).
  await until("focus on the first continue card", `document.activeElement.getAttribute("data-key") === "up/it_up2"`);
  await until("the stage follows it", `document.querySelector(".hero h2").textContent === "Title 2"`);
  await shot("1-home");
  await press("ArrowRight", "up/it_up21");
  await until(
    "the next episode on stage",
    `document.querySelector(".hero .over").textContent.includes("The Lighthouse")`,
  );
  await press("ArrowLeft", "up/it_up2");
  await press("ArrowDown", `arrived/${id(71)}`);
  await press("ArrowDown", `pick/${id(1)}`);
  await press("ArrowDown", `recent/${id(1)}`);
  console.log("✓ Continue watching first, the arrivals panel, the day's picks; the stage follows the focused card");
  await press("ArrowRight", `recent/${id(2)}`);
  await press("ArrowRight", `recent/${id(3)}`);
  const hero = await ab("eval", `document.querySelector(".hero h2").textContent`);
  if (!hero.includes("Title 3")) throw new Error(`the hero does not follow focus: ${hero}`);
  // The profile's rows in its order (home.rows): the box sets sit between Neu and the genres. Down always lands in
  // the next row (owner, 5 Dec 2026), on the card nearest across: the one box set far left too.
  await press("ArrowDown", "box/co_0000000000000001");
  await shot("1e-home-box-sets");
  await press("ArrowDown", "tile/18");
  await until("a genre tile on stage", `document.querySelector(".hero h2").textContent === "Drama"`);
  await press("ArrowRight", "tile/28");
  await until("the next tile on stage", `document.querySelector(".hero h2").textContent === "Action"`);
  await press("ArrowLeft", "tile/18");
  await press("ArrowUp", "box/co_0000000000000001");
  await press("ArrowUp", `recent/${id(1)}`); // the card across, not the one the row had last (3)
  await press("ArrowDown", "box/co_0000000000000001");
  await press("ArrowDown", "tile/18");
  await shot("1c-home-genres");
  await press("ArrowDown", `top/${id(61)}`);
  await press("ArrowDown", "panel/1");
  await press("ArrowRight", `genre:1/${id(21)}`);
  await press("ArrowLeft", "panel/1");
  await shot("1d-home-panel");
  await until("a genre panel on stage", `document.querySelector(".hero h2").textContent === "Genre 1"`);
  await press("ArrowDown", "panel/2");
  for (const k of ["panel/1", `top/${id(61)}`, "tile/18", "box/co_0000000000000001"]) await press("ArrowUp", k);
  await press("ArrowUp", `recent/${id(1)}`);
  await press("ArrowRight", `recent/${id(2)}`);
  await press("ArrowRight", `recent/${id(3)}`);
  console.log("✓ D-pad through every section, Up and Down always the adjacent row; tiles and box sets on stage");

  // W8b.3 (C1 tour #5, #6): the chips sit whole in the header; the focused card shows whole inside the rows box and
  // the row's head either whole or not at all, never cut half way under the stage.
  const placed = `(function(){var box=document.querySelector(".tvhome .rows");var b=box.getBoundingClientRect();var f=document.activeElement.getBoundingClientRect();var c=document.querySelector(".tvmenu .langs").getBoundingClientRect();var heads=[].every.call(box.querySelectorAll(".secthead,.row h3"),function(e){var r=e.getBoundingClientRect();return r.bottom<=b.top+1||r.top>=b.top-1});return c.top>=0&&c.bottom<=b.top&&f.top>=b.top&&f.bottom<=b.bottom&&heads})()`;
  await Bun.sleep(300); // the rail moves in 180 ms
  if ((await ab("eval", placed)) !== "true") {
    await shot("debug-placed");
    throw new Error(
      `the focused row is cut by the rows box, or the chips are: ${await ab("eval", `(function(){var box=document.querySelector(".tvhome .rows");var b=box.getBoundingClientRect();return JSON.stringify({st:box.scrollTop,b:[b.top,b.bottom],f:document.activeElement.getBoundingClientRect(),c:document.querySelector(".tvmenu .langs").getBoundingClientRect(),h:[].map.call(box.querySelectorAll(".secthead,.row h3"),function(e){var r=e.getBoundingClientRect();return [e.textContent,r.top,r.bottom]})})})()`)}`,
    );
  }
  await press("ArrowLeft", `recent/${id(2)}`);
  await press("ArrowLeft", `recent/${id(1)}`);
  await press("ArrowUp", `pick/${id(1)}`); // the row above, though placeRows had scrolled it out of the box
  await Bun.sleep(300); // the rail moves in 180 ms
  if ((await ab("eval", placed)) !== "true") throw new Error("the picks row is cut by the rows box");
  await press("ArrowDown", `recent/${id(1)}`);
  await press("ArrowRight", `recent/${id(2)}`);
  await press("ArrowRight", `recent/${id(3)}`);
  console.log("✓ the chips sit whole in the header; a focused card shows whole, its row's head whole or not at all");

  // A long German name wraps on the stage to two lines at most (TV rules), and the stage text grows upward, never
  // under the rows.
  await press("ArrowRight", `recent/${id(LONG)}`);
  await until("the long name on stage", `document.querySelector(".hero h2").textContent.startsWith("Der Herr")`);
  const clear = await ab(
    "eval",
    `(function(h,s,r){return h.offsetHeight === 152 && s.getBoundingClientRect().bottom <= r.getBoundingClientRect().top})(document.querySelector(".hero h2"),document.querySelector(".scrim > :last-child"),document.querySelector(".tvhome .rows"))`,
  );
  if (clear !== "true") throw new Error("a long title on the stage runs under the rows");
  await shot("1b-home-long");
  console.log("✓ a long German title wraps and stays above the rows");

  // A card that is no hero gets its backdrop from its title screen once focus rests on it.
  await press("ArrowRight", `recent/${id(LONG + 1)}`);
  await until("a backdrop for a card that is no hero", `!!document.querySelector(".hero .backdrop")`);
  await shot("1f-home-filled");
  console.log("✓ a card that is no hero fills the stage with its title's backdrop");

  // A far card in a long row scrolls into view.
  for (let i = LONG + 2; i <= 12; i++) await press("ArrowRight", `recent/${id(i)}`);
  const visible = await ab(
    "eval",
    `(function(r){return r.right <= 1920 && r.left >= 0})(document.activeElement.getBoundingClientRect())`,
  );
  if (visible !== "true") throw new Error("the focused card is off screen");
  console.log("✓ the twelfth card scrolls into view");

  // OK on the series → title screen; seasons; Back onto the same card.
  await ab("eval", `document.querySelector("[data-key='genre:1/${id(21)}']").focus()`);
  await ab("press", "Enter");
  await until(
    "the title screen",
    `!!document.querySelector(".title") && document.querySelector(".title h1").textContent === "A Series"`,
  );
  // Next-up: episode 4 of season 2, started (W6.2: the one play button continues it).
  await until("focus on Continue", `document.activeElement.textContent === "Continue S2 · E4"`);
  await shot("2-title");
  await press("ArrowDown", "lang/de");
  await press("ArrowDown", "season/1");
  await press("ArrowRight", "season/2");
  await ab("press", "Enter");
  await until("season 2's episodes", `document.querySelector(".episodes .name").textContent.includes("season 2")`);
  await press("ArrowDown", "episode/it_s2e1");
  // Walked to the last tab and left without OK: the row slides back to the season shown.
  await press("ArrowUp", "season/2");
  for (let s = 3; s <= 20; s++) await press("ArrowRight", `season/${s}`);
  await press("ArrowDown", "episode/it_s2e1");
  await until(
    "the shown season's tab back on screen",
    `document.querySelector(".tseasons [aria-pressed=true]").getBoundingClientRect().left >= 0`,
  );
  await ab("press", "Escape");
  await until(
    "home with focus on the series card",
    `document.activeElement.getAttribute("data-key") === "genre:1/${id(21)}"`,
  );
  console.log("✓ title screen with seasons; Back lands on the card it came from");

  // Revisits revalidate: the home came from the cache and the server answered 304.
  if (seen.notModified < 1) throw new Error(`no 304 among ${seen.screens} screen calls`);
  console.log(`✓ ${seen.notModified} of ${seen.screens} screen calls answered 304 (ETag)`);

  // Browse movies: paging when focus nears the end, a genre filter.
  await ab("eval", `document.querySelector("[data-key='menu/movies']").focus()`);
  await ab("press", "Enter");
  // The grid mounts a window of rows around focus (src/grid.ts): four rows of five beside the genre rail at the top,
  // spacers for the rest.
  await until("browse", `document.querySelectorAll(".lgrid .card").length === 20`);
  await shot("3-browse");
  await ab("eval", `document.querySelector("[data-key='browse/${id(1000)}']").focus()`);
  for (let row = 1; row <= 12; row++) await press("ArrowDown", `browse/${id(1000 + row * 5)}`); // row 12: page two
  await until("the window's spacers", `document.querySelectorAll(".lgrid .spacer").length === 2`);
  const mounted = Number(await ab("eval", `document.querySelectorAll(".lgrid .card").length`));
  if (mounted > 42) throw new Error(`the browse window mounts ${mounted} cards`);
  for (let row = 11; row >= 0; row--) await press("ArrowUp", `browse/${id(1000 + row * 5)}`);
  console.log(`✓ browse pages on when focus nears the end, ${mounted} cards mounted, and back up to the first`);
  await ab("eval", `document.querySelector("[data-key='genre/18']").focus()`);
  await ab("press", "Enter");
  await until("the genre's titles", `document.querySelectorAll(".lgrid .card").length === 5`);
  console.log("✓ a genre filters browse");
  await ab("press", "Escape");

  // Chips: turning one off sends ?lang=.
  await until("home", `!!document.querySelector(".hero")`);
  // Home lands focus and draws its full rows a frame after its first one; focusing a chip before that loses it.
  await frame();
  await frame();
  await ab("eval", `document.querySelector("[data-key='chip/it']").focus()`);
  await ab("press", "Enter");
  // Home mounts a window of rows (W7.6), so the row count alone is no sign the filtered home came: wait for its call.
  for (const end = Date.now() + 10_000; !seen.paths.includes("/api/v1/screens/home?lang=de%2Cen"); await Bun.sleep(100))
    if (Date.now() > end) throw new Error("no ?lang=de,en call");
  // Continue watching, arrivals, the picks, new, box sets, genres and top 10; the fake drops the genre panels.
  await until("the filtered home", `document.querySelectorAll(".row").length === 7`);
  console.log("✓ chips refilter the home");

  // Back in the menu at Start asks before leaving, "Stay" focused first; Stay goes back to where focus was.
  await ab("press", "Escape");
  await until("the exit question", `document.activeElement.textContent === "Stay"`);
  await shot("4-exit");
  await ab("press", "Enter");
  await until("focus back on the chip", `document.activeElement.getAttribute("data-key") === "chip/it"`);
  // Back on a card at Start first moves to the menu's Start, then asks.
  await ab("eval", `document.querySelector("[data-key^='recent/']").focus()`);
  await ab("press", "Escape");
  await until("Start in the menu", `document.activeElement.getAttribute("data-key") === "menu/home"`);
  await ab("press", "Escape");
  await until("the exit question", `document.activeElement.textContent === "Stay"`);
  await ab("press", "Escape");
  await until("Back stays", `document.activeElement.getAttribute("data-key") === "menu/home"`);
  console.log("✓ Back at Start: a card goes to the menu, the menu asks before leaving; Stay and Back stay");

  await player();
  await household();
  await titleUnder();
}

/** Play past the title page (Home's Continue): Back from the player lands on the show on its season, then Home. */
async function titleUnder() {
  for (let i = 0; i < 6 && (await ab("eval", `!!document.querySelector(".hero")`)) !== "true"; i++) {
    await ab("press", "Escape");
    await Bun.sleep(300);
  }
  await ab("eval", `document.querySelector("[data-key='up/it_up21']").focus()`);
  await ab("press", "Enter");
  await until("the player", `!!document.querySelector(".player video")`);
  await ab("press", "Escape");
  await until(
    "the show's title page on season 2 (not the default 1)",
    `!!document.querySelector(".title") && document.querySelector(".title h1").textContent === "A Series" && document.querySelector(".tseasons [aria-pressed=true]").textContent.indexOf("Season 2") >= 0`,
  );
  await shot("9-title-under");
  await ab("press", "Escape");
  await until("Home, on the card", `document.activeElement.getAttribute("data-key") === "up/it_up21"`);
  console.log("✓ Continue → player → Back: the show's title page on its season → Back: Home on the card");
}

/** My list and collections from the top bar, and the title page's My list toggle (W4.9). */
async function household() {
  const nav = (label: string) =>
    ab(
      "eval",
      `[].filter.call(document.querySelectorAll(".tvmenu button"), function(b){return b.textContent === ${JSON.stringify(label)}})[0].focus()`,
    );
  for (let i = 0; i < 4 && (await ab("eval", `!!document.querySelector(".hero")`)) !== "true"; i++) {
    await ab("press", "Escape");
    await Bun.sleep(300);
  }
  await until("home", `!!document.querySelector(".hero")`);
  // A started continue card's options offer "Start over": OK plays from its point without asking.
  await ab("eval", `document.querySelector("[data-it='it_up21']").focus()`);
  await ab("keydown", "Enter");
  await Bun.sleep(800);
  await ab("keyup", "Enter");
  await until("Start over in the options", `!!document.querySelector(".tvpanel [data-key='opt/over']")`);
  await ab("press", "Escape");
  await until("the options closed", `!document.querySelector(".tvpanel")`);
  await nav("My list");
  await ab("press", "Enter");
  await until("My list", `document.querySelectorAll(".lgrid .card").length === 3`);
  await until("focus on the first entry", `document.activeElement.getAttribute("data-key") === "mylist/${id(1)}"`);
  await until("the wanted title", `document.querySelector(".wanted").textContent.includes("A Wanted Film")`);
  await shot("7-mylist");
  await press("ArrowRight", `mylist/${id(2)}`);
  await ab("press", "Enter");
  await until("the title's My list toggle", `!!document.querySelector("[data-key='mylist']")`);
  await ab("eval", `document.querySelector("[data-key='mylist']").focus()`);
  await until("on My list", `document.activeElement.textContent === "On My list"`);
  await ab("press", "Enter");
  await until("off My list", `document.activeElement.textContent === "Add to My list"`);
  if (seen.watchlist.has(id(2))) throw new Error("the toggle did not take the title off My list");
  await shot("8-title-mylist");
  await ab("press", "Escape");
  await until(
    "focus back on My list's first card",
    `document.activeElement.getAttribute("data-key") === "mylist/${id(1)}"`,
  );
  console.log("✓ My list: cards, a wanted title, the title page's toggle");

  // A held OK opens the card's options (TvMyList): play, the title page, My list. The list row toggles; Back closes
  // the panel and focus is back on the card. A tapped OK still opens the title.
  await ab("keydown", "Enter");
  await Bun.sleep(800);
  await ab("keyup", "Enter");
  await until("the options panel", `document.activeElement.closest(".tvpanel")`);
  await until("all three options", `document.querySelectorAll(".tvpanel .pr").length === 3`);
  await shot("8b-options");
  await ab("eval", `document.querySelector("[data-key='opt/list']").focus()`);
  await ab("press", "ArrowDown"); // the trap: nothing below the last row, focus stays in the panel
  await until("focus kept in the panel", `document.activeElement.closest(".tvpanel")`);
  await ab("eval", `document.querySelector("[data-key='opt/list']").focus()`);
  await ab("press", "Enter");
  for (const end = Date.now() + 5000; seen.watchlist.has(id(1)); await Bun.sleep(100))
    if (Date.now() > end) throw new Error("the options did not take the title off My list");
  await until("the row says add", `document.activeElement.textContent === "Add to My list"`);
  await ab("press", "Enter");
  for (const end = Date.now() + 5000; !seen.watchlist.has(id(1)); await Bun.sleep(100))
    if (Date.now() > end) throw new Error("the options did not put the title back on My list");
  await ab("press", "Escape");
  await until(
    "the panel closed, focus on the card",
    `!document.querySelector(".tvpanel") && document.activeElement.getAttribute("data-key") === "mylist/${id(1)}"`,
  );
  console.log("✓ a held OK opens the options; My list toggles there; Back closes it onto the card");
  await ab("press", "Escape");

  await until("home", `!!document.querySelector(".hero")`);
  await nav("Collections");
  await ab("press", "Enter");
  await until("collections", `document.querySelectorAll(".lgrid .boxset").length === 2`);
  await until(
    "focus on the first collection",
    `document.activeElement.getAttribute("data-key") === "collection/co_0000000000000001"`,
  );
  await shot("9-collections");
  await ab("press", "Enter");
  await until("the collection's titles", `document.querySelectorAll(".ctrack .card").length === 3`);
  // Part 1 is watched: focus starts on "Continue with part 2", "Play from part 1" beside it; Down reaches the titles.
  await until("focus on the next part", `document.activeElement.getAttribute("data-key") === "co/next"`);
  await until("part 1 marked", `document.querySelectorAll(".ctrack .card.seen").length === 1`);
  await press("ArrowDown", `co/${id(31)}`);
  await shot("10-collection");
  await ab("press", "Escape");
  await until(
    "back on the collection",
    `document.activeElement.getAttribute("data-key") === "collection/co_0000000000000001"`,
  );
  console.log("✓ collections: the grid, one collection's titles, Back lands on it");

  // APP-4: "Play from part 1" plays the titles in order: at the end of the first, the next one's card comes up.
  await ab("press", "Enter");
  await until("focus on the next part", `document.activeElement.getAttribute("data-key") === "co/next"`);
  await press("ArrowRight", "co/play");
  await ab("press", "Enter");
  await until(
    "playing",
    `(function(v){return v && !v.paused && v.currentTime > 12.5})(document.querySelector(".player video"))`,
    20_000,
  );
  await ab("eval", `document.querySelector(".player video").currentTime = 28`);
  await until("the next title's card", `!!document.querySelector(".next")`, 20_000);
  const label = await ab("eval", `document.querySelector(".next .tv-label").textContent`);
  if (!label.includes("Up next")) throw new Error(`the queue card says ${label}`);
  await shot("11-collection-next");
  await ab(
    "eval",
    `[].filter.call(document.querySelectorAll(".next button"), function(b){return b.textContent === "Cancel"})[0].click()`,
  );
  await until("back on the collection", `!!document.querySelector(".lcollection")`);
  console.log("✓ a collection plays in order: the next title's card follows the first");
  await ab("press", "Escape");
}

/** Plays the movie: resume, native HLS, heartbeats, subtitles, report, Back; then again through hls.js. */
async function player() {
  const play = async () => {
    await ab("eval", `document.querySelector("[data-key='recent/${id(1)}']").focus()`);
    await ab("press", "Enter");
    await until("focus on Play", `document.activeElement.getAttribute("data-key") === "play"`);
    await ab("press", "Enter");
  };
  const playing = (afterS: number) =>
    until(
      `the video past ${afterS} s`,
      `(function(v){return v && !v.paused && v.currentTime > ${afterS}})(document.querySelector(".player video"))`,
      20_000,
    );

  // Like the C1 (W8b.1, tour finding 2): the first seek made before the media can play is dropped.
  await ab(
    "eval",
    `(function(d){var dropped=false;Object.defineProperty(HTMLMediaElement.prototype,"currentTime",{configurable:true,get:function(){return d.get.call(this)},set:function(v){if(!dropped&&v>0){dropped=true;window.catodiDropped=v;return}d.set.call(this,v)}})})(Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype,"currentTime"))`,
  );
  await play();
  await until("the OSD at the start", `!!document.querySelector(".osd:not(.pload)")`);
  // At the resume point, not 6 s into the film from 0:00.
  await until(
    "playing at the resume point",
    `(function(v){return v && !v.paused && v.currentTime >= 11.5 && v.currentTime < 18})(document.querySelector(".player video"))`,
    10_000,
  );
  const dropped = await ab("eval", "window.catodiDropped");
  if (dropped !== "12") throw new Error(`the first seek was not dropped: ${dropped}`);
  await until("the OSD to hide 5 s after playback starts, no key pressed", `!document.querySelector(".osd")`, 8_000);
  if (seen.starts[0]?.startMs !== 12_000) throw new Error(`the session did not start at the resume point`);
  await Bun.sleep(1500); // heartbeats every second

  const beat = seen.beats[seen.beats.length - 1];
  if (!beat || beat.positionMs < 12_000 || !seen.beats.some((b) => b.events.some((e) => e.kind === "play")))
    throw new Error(`no heartbeat with the position and a play event: ${JSON.stringify(seen.beats)}`);
  // No heartbeat ever reported a position before the resume point (it would overwrite the saved one).
  const early = seen.beats.filter((b) => b.positionMs < 11_000);
  if (early.length) throw new Error(`heartbeats before the resume point: ${early.map((b) => b.positionMs)}`);
  await shot("5-player");
  // OK alone toggles, again and again (owner, 5 Dec): from the hidden bar it pauses with Play focused, then OK resumes,
  // OK pauses, OK resumes, and the bar hides again once it plays.
  const isPaused = `document.querySelector(".player video").paused`;
  // The plays come as a keydown that makes no click of its own, like a Magic Remote press whose pointer click is
  // swallowed as the same press: the player must act on the keydown itself.
  const bareOk = `(function(){["keydown","keyup"].forEach(function(t){var e=new KeyboardEvent(t,{bubbles:true,cancelable:true});Object.defineProperty(e,"keyCode",{get:function(){return 13}});document.activeElement.dispatchEvent(e)})})()`;
  for (const [i, want] of ["paused", "playing", "paused", "playing"].entries()) {
    await (want === "playing" ? ab("eval", bareOk) : ab("press", "Enter"));
    await until(`OK ${i + 1}: ${want}`, want === "paused" ? isPaused : `!${isPaused}`);
    await until(`OK ${i + 1}: Play focused`, `document.activeElement.classList.contains("round")`);
    await frame();
  }
  await until("the bar hidden again after the resume", `!document.querySelector(".osd")`, 8_000);
  await ab("eval", `document.querySelector(".player video").currentTime = 12`); // the 30 s film must not end under the rest
  console.log("✓ OK pauses, OK plays, OK pauses, OK plays; the bar hides again");
  console.log(
    `✓ Play resumes at 0:12 over native HLS (${seen.starts[0]?.deviceProfile.hls.native}) though the first seek was dropped; ${seen.beats.length} heartbeats, none before 0:12`,
  );

  // W12.1, the bar: Down focuses the scrubber (amber, visible from across the room), OK pauses and plays, Left and Right
  // seek 10 s, the ±10 s buttons seek, Quality reopens the stream at the position, Up gives the picture back.
  const cur = async () => Number(await ab("eval", `document.querySelector(".player video").currentTime`));
  await ab("press", "ArrowDown");
  await until("the scrubber focused", `document.activeElement.getAttribute("data-key") === "scrub"`);
  await shot("5b-bar-focused");
  await ab("press", "Enter");
  await until("paused", `document.querySelector(".player video").paused`);
  const t0 = await cur();
  // TvSeek: Left and Right move a preview only (the film stays), OK jumps there, Back lets the preview go.
  await ab("press", "ArrowRight");
  await until("the preview", `!!document.querySelector(".preview .pframe")`);
  if (Math.abs((await cur()) - t0) > 0.5) throw new Error("a preview moved the film");
  await shot("5b-seek-preview");
  await ab("press", "Enter");
  await until("10 s on", `Math.abs(document.querySelector(".player video").currentTime - ${t0 + 10}) < 1.5`);
  await until("the preview gone", `!document.querySelector(".preview")`);
  await ab("press", "ArrowLeft");
  await until("the preview back", `!!document.querySelector(".preview")`);
  await ab("press", "Escape");
  await until(
    "the preview let go, the player still here",
    `!document.querySelector(".preview") && !!document.querySelector(".osd")`,
  );
  if (Math.abs((await cur()) - (t0 + 10)) > 1.5) throw new Error("Back on a preview moved the film");
  await ab("press", "ArrowLeft");
  await ab("press", "Enter");
  await until("10 s back", `Math.abs(document.querySelector(".player video").currentTime - ${t0}) < 1.5`);
  await ab("press", "ArrowDown");
  await until("the controls", `document.activeElement.classList.contains("round")`);
  await ab("eval", `document.querySelector("[data-key=quality]").focus()`);
  await ab("press", "Enter");
  await until("the quality panel on Auto", `document.activeElement.getAttribute("data-key") === "quality/auto"`);
  await shot("5c-quality");
  // Auto, 4K (the converted film's own class, a step: no Original), FHD, then HD.
  const rows = await ab(
    "eval",
    `[].map.call(document.querySelectorAll("[data-key^='quality/']"), (e) => e.getAttribute("data-key")).join()`,
  );
  const texts = await ab(
    "eval",
    `[].map.call(document.querySelectorAll("[data-key^='quality/']"), (e) => e.textContent).join("|")`,
  );
  if (!rows.includes("quality/auto,quality/2160,quality/1080,quality/720") || texts.includes("Original"))
    throw new Error(`the quality rows: ${rows} (${texts})`);
  await ab("press", "ArrowDown");
  await ab("press", "ArrowDown");
  await ab("press", "ArrowDown");
  await until("720p", `document.activeElement.getAttribute("data-key") === "quality/720"`);
  await ab("press", "Enter");
  await until("the stream reopened at 720p", `document.querySelector(".player video").src.indexOf("cap=720") > 0`);
  if ((seen.tracks[seen.tracks.length - 1] as { maxHeight?: number }).maxHeight !== 720)
    throw new Error("the cap was not sent");
  // The closed panel gives focus back to its button (TV-N17), and the new stream plays.
  await until("the Quality button focused again", `document.activeElement.getAttribute("data-key") === "quality"`);
  await until("back at the position", `Math.abs(document.querySelector(".player video").currentTime - ${t0}) < 2.5`);
  await ab("eval", `document.querySelector(".player video").currentTime = 3`); // the 30 s film must not end under the rest
  await press("ArrowUp", "scrub");
  await ab("press", "ArrowUp");
  await until("the picture back", `!document.querySelector(".osd")`);
  // TvSeekHint: Left on the hidden bar jumps 10 s at once and says so; the last picture stays (no "Loading…").
  await ab("eval", `document.querySelector(".player video").currentTime = 15`);
  await Bun.sleep(300); // the key handler follows the bar's state after the next render
  await ab("press", "ArrowLeft");
  await until("the hint", `(document.querySelector(".seekhint") || {}).textContent === "−10 s→ 0:05"`);
  if ((await ab("eval", `!!document.querySelector(".player .center")`)) === "true")
    throw new Error('"Loading…" over a seek');
  await shot("5b-seek-hint");
  console.log(
    "✓ the bar: Down focuses the scrubber, OK, Left/Right and ±10 s seek, Quality reopens at the position, Up hides",
  );

  // The OSD: Subtitles → the English track shows.
  await ab("press", "ArrowUp");
  await until("the bar focused", `document.activeElement.getAttribute("data-key") === "scrub"`);
  await Bun.sleep(300); // the bar's own focus effect settles before the test moves focus
  // T3: Back in the Audio panel closes the panel, not the player.
  await ab(
    "eval",
    `[].filter.call(document.querySelectorAll(".osd button"), function(b){return b.textContent === "Audio"})[0].focus()`,
  );
  await ab("press", "Enter");
  await until("the audio panel", `!!document.querySelector(".tvpanel")`);
  await shot("5d-audio-panel");
  await ab("press", "Escape");
  await until("the panel closed", `!document.querySelector(".tvpanel") && !!document.querySelector(".player video")`);
  if ((seen.ends as number) !== 0) throw new Error("Back in the audio panel ended the session");
  console.log("✓ Back in the Audio panel closes the panel only");
  await ab(
    "eval",
    `[].filter.call(document.querySelectorAll(".osd button"), function(b){return b.textContent === "Subtitles"})[0].focus()`,
  );
  await ab("press", "Enter");
  await until("the subtitle menu", `document.activeElement.textContent === "Off"`);
  await ab("press", "ArrowDown"); // the menu is a right-side panel since W6.3
  await until("the English track", `document.activeElement.textContent === "English"`);
  await ab("press", "Enter");
  await until(
    "the subtitle showing",
    `(document.querySelector(".player .cues") || {textContent: ""}).textContent.includes("A long subtitle line")`,
  );
  // T8: while the bar is up the cue box is lifted above it (play.ts `subLift`, a transform through --sub-lift).
  await until(
    "the cues above the bar",
    `parseFloat(document.querySelector(".player video").parentElement.style.getPropertyValue("--sub-lift")) > 0`,
  );
  console.log("✓ the subtitle menu switches a text track on without a new stream, and its cues sit above the bar");

  // Report a problem (the bar is still up after the subtitle pick).
  await until("the OSD", `!!document.querySelector(".osd .controls")`);
  await Bun.sleep(300);
  await ab(
    "eval",
    `[].filter.call(document.querySelectorAll(".osd button"), function(b){return b.textContent === "Report a problem"})[0].focus()`,
  );
  await ab("press", "Enter");
  await until("sent", `(document.querySelector(".player [role=status]") || {}).textContent === "Sent to Max"`);
  await shot("6-reported");
  console.log("✓ Report a problem sends the session's report and names the admin");

  // Back closes the player, ends the session and lands on Play.
  await ab("press", "Escape");
  await until("back on Play", `document.activeElement.getAttribute("data-key") === "play"`);
  await Bun.sleep(300);
  if (seen.ends !== 1) throw new Error(`expected one DELETE, saw ${seen.ends}`);
  console.log("✓ Back ends the session and lands on Play");

  // The loading bar (owner, 7 Dec): no button in the middle; the bar's Quality badge, focused, says the kept choice;
  // a pick there restarts this playback at that quality and leaves the kept choice alone.
  await ab("eval", `localStorage.setItem("catodi.quality", "1080")`);
  let release: () => void = () => {};
  seen.startGate = new Promise<void>((r) => {
    release = r;
  });
  const startsAt = seen.starts.length;
  await ab("press", "Enter");
  await until(
    "the loading bar's Quality badge focused",
    `document.activeElement.getAttribute("data-key") === "quality" && !!document.activeElement.closest(".pload")`,
  );
  const asked = await ab("eval", `document.activeElement.getAttribute("aria-label")`);
  if (!asked.includes("Quality: FHD")) throw new Error(`the loading badge says ${asked}`);
  if ((await ab("eval", `!!document.querySelector("[data-key=prequality]")`)) !== "false")
    throw new Error("a Quality button still sits in the middle");
  await shot("5d-loading-bar");
  await ab("press", "Enter");
  await until("the Quality panel on FHD", `document.activeElement.getAttribute("data-key") === "prequality/1080"`);
  await shot("5e-loading-quality");
  await ab("press", "ArrowDown");
  await until("HD", `document.activeElement.getAttribute("data-key") === "prequality/720"`);
  await ab("press", "Enter");
  for (const end = Date.now() + 5000; seen.starts.length < startsAt + 2; await Bun.sleep(100))
    if (Date.now() > end) throw new Error("the pick made no new start");
  release();
  seen.startGate = null;
  const restart = seen.starts[startsAt + 1] as { deviceProfile: { maxHeight?: number } };
  if (restart.deviceProfile.maxHeight !== 720) throw new Error(`the restart asked ${restart.deviceProfile.maxHeight}`);
  await playing(12.5);
  const kept = await ab("eval", `localStorage.getItem("catodi.quality")`);
  if (kept !== '"1080"' && kept !== "1080") throw new Error(`the loading pick changed the kept choice: ${kept}`);
  await ab("press", "Escape");
  await until("back on Play", `document.activeElement.getAttribute("data-key") === "play"`);
  await ab("eval", `localStorage.removeItem("catodi.quality")`);
  console.log("✓ loading: the bar's badge says FHD, HD restarts this playback at 720, the kept choice stays 1080");

  // Without native HLS the player loads hls.js on demand.
  await ab("press", "Escape");
  await ab(
    "eval",
    `(function(o){HTMLMediaElement.prototype.canPlayType = function(t){return t.indexOf("mpegurl") >= 0 ? "" : o.call(this, t)}})(HTMLMediaElement.prototype.canPlayType)`,
  );
  const scripts = await ab("eval", `document.querySelectorAll("script[src='hls.js']").length`);
  if (scripts !== "0") throw new Error("hls.js was loaded before it was needed");
  await play();
  await playing(12);
  if (seen.starts[seen.starts.length - 1]?.deviceProfile.hls.native !== false)
    throw new Error("the probe still claims native HLS");
  await until("hls.js", `!!window.Hls && document.querySelectorAll("script[src='hls.js']").length === 1`);
  console.log("✓ without native HLS the stream plays through hls.js, loaded only then");

  // W10b.1: the server forgot the session (its heartbeat answers 404 session-not-found): a new session at the
  // position, same copy, and the picture plays on, within ~10 s and with no error screen.
  const startsBefore = seen.starts.length;
  const at = Number(await ab("eval", `document.querySelector(".player video").currentTime`));
  seen.forget = true;
  for (const end = Date.now() + 12_000; seen.starts.length === startsBefore; await Bun.sleep(200))
    if (Date.now() > end) throw new Error("the player did not open a new session after a 404 heartbeat");
  const again = seen.starts[seen.starts.length - 1]?.startMs ?? 0;
  if (again < at * 1000 - 2000) throw new Error(`the new session started at ${again} ms, not near ${at * 1000}`);
  await playing(at + 3);
  if (await ab("eval", `!!document.querySelector(".pscreen.perror")`).then((v) => v === "true"))
    throw new Error("the error screen showed after a forgotten session");
  console.log(`✓ a forgotten session (404): a new one at ${(again / 1000).toFixed(1)} s, playing on, no error screen`);
  await ab("press", "Escape");

  // W14.2 on the TV: after the setting's number of episodes without a key, "Schaust du noch?" asks before the next one
  // starts; before that the next-episode card counts down from the setting.
  for (let i = 0; i < 4 && (await ab("eval", `!!document.querySelector(".hero")`)) !== "true"; i++) {
    await ab("press", "Escape");
    await Bun.sleep(400);
  }
  await until("Home", `!!document.querySelector(".hero")`);
  await ab(
    "eval",
    `fetch("/api/v1/me/playback-settings",{method:"PUT",headers:{authorization:"Bearer t","content-type":"application/json"},body:JSON.stringify({stillWatchingAfter:2,autoplayNextSeconds:5})})`,
  );
  await ab(
    "eval",
    `[].filter.call(document.querySelectorAll(".tvmenu button"), function(b){return b.textContent === "Series"})[0].focus()`,
  );
  await ab("press", "Enter");
  await until("the series grid", `!!document.querySelector(".lgrid [data-ti='${id(21)}']")`);
  await ab("eval", `document.querySelector(".lgrid [data-ti='${id(21)}']").focus()`);
  await ab("press", "Enter");
  await until("the title screen", `!!document.querySelector(".title h1")`);
  await Bun.sleep(800);
  await press("ArrowDown", "lang/de");
  await press("ArrowDown", "season/1");
  await press("ArrowRight", "season/2");
  await ab("press", "Enter");
  await until("season 2's episodes", `document.querySelector(".episodes .name").textContent.includes("season 2")`);
  await press("ArrowDown", "episode/it_s2e1");
  await press("ArrowRight", "episode/it_s2e2");
  await ab("press", "Enter");
  await playing(0.5);
  await ab("eval", `document.querySelector(".player video").currentTime = 28`);
  await until("the next-episode card", `!!document.querySelector(".next")`, 20_000);
  if ((await ab("eval", `document.querySelector(".next .tv-label").textContent`)).indexOf("5 s") < 0)
    throw new Error("the countdown does not start at the setting");
  await shot("5d-next-card");
  await until(
    "episode 3 on its own",
    `document.querySelector(".player video") && !document.querySelector(".next")`,
    12_000,
  );
  await playing(0.5);
  await ab("eval", `document.querySelector(".player video").currentTime = 28`);
  await until("Schaust du noch?", `!!document.querySelector(".pscreen.still")`, 20_000);
  await until("focus on keep watching", `document.activeElement.textContent === "Keep watching"`);
  await shot("5e-still");
  await ab("press", "Enter");
  await playing(0.5);
  console.log("✓ the next card counts down from the setting; two episodes without a key ask Still watching?");

  // TV-2: Down from the controls shows the season's episodes as a row on the one playing now; Up gives the bar back
  // with Play focused; OK on another episode plays it.
  // After "Keep watching" the bar is up on the scrubber; a hidden one comes up there with the first Down.
  for (let i = 0; i < 2 && (await ab("eval", `document.activeElement.classList.contains("round")`)) !== "true"; i++) {
    await ab("press", "ArrowDown");
    await frame();
  }
  await until("Play", `document.activeElement.classList.contains("round")`);
  await ab("press", "ArrowDown");
  await until(
    "the episode row on the one playing",
    `!!document.querySelector(".osd .prow") && document.activeElement.hasAttribute("data-current")`,
  );
  const current = await ab("eval", `document.activeElement.getAttribute("data-key")`);
  await ab("press", "ArrowRight");
  await until(
    "the next card in the row",
    `document.activeElement.getAttribute("data-key") !== ${JSON.stringify(current)}`,
  );
  await Bun.sleep(300);
  await shot("5f-episode-row");
  await ab("press", "ArrowUp");
  await until(
    "Play focused, no row",
    `!document.querySelector(".osd .prow") && document.activeElement.classList.contains("round")`,
  );
  await ab("press", "ArrowDown");
  await until("the row again", `document.activeElement.hasAttribute("data-current")`);
  await ab("press", "ArrowRight");
  const picked = (await ab("eval", `document.activeElement.getAttribute("data-key")`)).replace(/^"|"$/g, "");
  await ab("press", "Enter");
  await until("the picked episode playing", `!document.querySelector(".osd .prow")`);
  await playing(0.2);
  console.log(`✓ the episode row: Down opens it on the one playing, Up closes it, OK plays ${picked}`);

  // The card takes OK at once, whatever had the focus when the episode ended; "Skip credits" (episode 7) needs no card.
  const now = async () => seen.starts[seen.starts.length - 1]?.itemId;
  const plays = async (it: string) => {
    for (const end = Date.now() + 10_000; (await now()) !== it; await Bun.sleep(100))
      if (Date.now() > end) throw new Error(`${await now()} plays, not ${it}`);
    await playing(0.5);
  };
  for (let n = Number(picked.slice(-1)); n < 7; n++) {
    await ab("eval", `document.querySelector(".player video").currentTime = 28`);
    await until(
      "the next card with its button focused",
      `!!document.activeElement.closest(".next button[data-primary]")`,
      20_000,
    );
    await ab("press", "Enter");
    await plays(`it_s2e${n + 1}`);
  }
  await until("the bar hidden", `!document.querySelector(".osd")`, 8_000);
  await ab("eval", `document.querySelector(".player video").currentTime = 17`);
  await until("Skip credits", `!!document.querySelector(".skip button")`);
  await ab("press", "Enter");
  await plays("it_s2e8");
  console.log("✓ the next card takes OK at once; Skip credits starts the next episode");
  await ab("press", "Escape");
}

let failed = false;
try {
  await main();
  console.log("tv-web screens e2e: passed");
} catch (e) {
  failed = true;
  console.error(`✗ tv-web screens e2e: ${(e as Error).message}`);
} finally {
  await ab("close").catch(() => "");
  server.stop(true);
  rmSync(media, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
