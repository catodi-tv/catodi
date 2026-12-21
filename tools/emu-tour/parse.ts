// What tour.ts reads off the device, as pure functions (tested in parse.test.ts without a device): uiautomator's
// screen dump, the system bar frames from `dumpsys window`, `dumpsys gfxinfo` frame stats and `dumpsys media_session`.

/** left, top, right, bottom in screen pixels (uiautomator's and dumpsys's `[l,t][r,b]`). */
export type Box = [number, number, number, number];
export type UiNode = { label: string; cls: string; box: Box; interactive: boolean };

const area = (b: Box) => Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
export const overlaps = (a: Box, b: Box) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
export const mid = (b: Box): [number, number] => [((b[0] + b[2]) / 2) | 0, ((b[1] + b[3]) / 2) | 0];
const box = (s: string): Box | null => {
  const m = s.match(/\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/);
  return m ? (m.slice(1, 5).map(Number) as Box) : null;
};

/** Every node of a uiautomator dump: its text (else content description), class, bounds, and whether it takes touch. */
export function nodes(xml: string): UiNode[] {
  const out: UiNode[] = [];
  for (const m of xml.matchAll(/<node ([^>]*?)\/?>/g)) {
    const a = Object.fromEntries([...(m[1] as string).matchAll(/([\w-]+)="([^"]*)"/g)].map((x) => [x[1], x[2]]));
    const b = box(a.bounds ?? "");
    if (!b) continue;
    const cls = a.class ?? "";
    out.push({
      label: a.text || a["content-desc"] || "",
      cls,
      box: b,
      interactive: a.clickable === "true" || a["long-clickable"] === "true" || /SeekBar/.test(cls),
    });
  }
  return out;
}

/**
 * The status and navigation bar frames from `dumpsys window` (Android 11–12 `ITYPE_STATUS_BAR`, 13+ `statusBars`):
 * the first source of each kind; null when it is hidden (immersive) or empty, undefined when the dump has none.
 * ponytail: the first source of a kind wins; if a release lists another window's stale state first, read the
 * "WindowInsetsStateController" section only.
 */
export function bars(window: string): { status?: Box | null; nav?: Box | null } {
  const out: { status?: Box | null; nav?: Box | null } = {};
  for (const m of window.matchAll(
    /InsetsSource [^\n]*?type=(statusBars|navigationBars|ITYPE_STATUS_BAR|ITYPE_NAVIGATION_BAR)[^\n]*?frame=(\[[^\n]*?\]\[[^\n]*?\])[^\n]*?visible=(true|false)/g,
  )) {
    const kind = /status/i.test(m[1] as string) ? "status" : "nav";
    if (kind in out) continue;
    const b = box(m[2] as string);
    out[kind] = m[3] === "true" && b && area(b) > 0 ? b : null;
  }
  return out;
}

/**
 * What is wrong with the screen's geometry: every interactive node overlapping a visible system bar, and `need`
 * missing. Nodes covering most of the window (the player's picture tap layer, a sheet's backdrop) sit under the bars
 * by design and are left out. Empty: all good.
 */
export function insetFaults(xml: string, window: string, need?: RegExp): string[] {
  const all = nodes(xml);
  const screen = Math.max(0, ...all.map((n) => area(n.box)));
  const sys = bars(window);
  const faults: string[] = [];
  if (sys.status === undefined || sys.nav === undefined)
    faults.push("dumpsys window lists no status or navigation bar");
  if (need && !all.some((n) => need.test(n.label))) faults.push(`no ${need.source} on screen`);
  for (const n of all) {
    if (!n.interactive || area(n.box) === 0 || area(n.box) >= 0.8 * screen) continue;
    for (const [name, b] of [
      ["status bar", sys.status],
      ["navigation bar", sys.nav],
    ] as const)
      if (b && overlaps(n.box, b))
        faults.push(`"${n.label || n.cls.split(".").pop()}" [${n.box}] overlaps the ${name} [${b}]`);
  }
  return faults;
}

/**
 * A swipe right to left through the rail `box` and back (from, to), kept a fifth of the screen `width` from either
 * edge: in gesture navigation a swipe from within about 24 dp of an edge is Back. Round 3's rail swipes, 60 px from the
 * edges, left the app from Home and the next ones opened Google's consent page on the launcher.
 */
export function railSwipeXs(box: Box, width: number): [number, number] {
  return [Math.min(box[2] - 60, (width * 4) / 5) | 0, Math.max(box[0] + 60, width / 5) | 0];
}

/** Whether `dumpsys window`'s focused window belongs to `pkg` (the tour's app is in front). */
export const focusedOn = (window: string, pkg: string) =>
  new RegExp(`mCurrentFocus=Window\\{[^}]* ${pkg.replace(/\./g, "\\.")}/`).test(window);

/** "2:24", "1:02:03" in ms; null for anything else. */
export function clockMs(s: string): number | null {
  if (!/^\d+(:\d{2}){1,2}$/.test(s)) return null;
  return s.split(":").reduce((t, p) => t * 60 + Number(p), 0) * 1000;
}

/** The times on screen ("0:12", "0:12 / 5:00" gives 0:12), remaining times ("−3:10") left out, in order. */
export const shownTimes = (texts: readonly string[]) =>
  texts.map((t) => clockMs(t.split(" / ")[0]?.trim() ?? "")).filter((ms): ms is number => ms !== null);

/**
 * The position time under the scrubber `bar`, at its left end (round 3's player: the times sit below the bar, the
 * remaining time right); not a drag's time above it. null if none.
 */
export function positionLabel(xml: string, bar: Box): number | null {
  const n = nodes(xml).find(
    (n) =>
      clockMs(n.label) !== null &&
      n.box[1] >= bar[3] - 4 &&
      n.box[1] < bar[3] + 120 &&
      n.box[0] < (bar[0] + bar[2]) / 2,
  );
  return n ? clockMs(n.label) : null;
}

/**
 * What is wrong with a paused screen while a finger holds the scrubber `bar` at `want` ms: the drag's time must show,
 * and the position label must still read `was` (an early seek moves it, the player sets its position at once). "" ok.
 */
export function scrubHoldFault(xml: string, bar: Box, was: number, want: number): string {
  const near = (ms: number, to: number, slack: number) => Math.abs(ms - to) <= slack;
  const label = positionLabel(xml, bar);
  return [
    !shownTimes(nodes(xml).map((n) => n.label)).some((t) => near(t, want, 3000)) && `no ${want / 1000} s drag time`,
    (label === null || !near(label, was, 1500)) &&
      `the position label moved: ${was / 1000} s → ${label === null ? "none" : `${label / 1000} s`}`,
  ]
    .filter(Boolean)
    .join("; ");
}

// --- dumpsys gfxinfo ----------------------------------------------------------------------------------------------
export type Gfx = { frames: number; jankyPct: number; p50: number; p90: number; p95: number; p99: number };

/** The first process's frame stats from `dumpsys gfxinfo <pkg>`; null without them. */
export function gfxinfo(text: string): Gfx | null {
  const num = (re: RegExp) => Number(text.match(re)?.[1] ?? Number.NaN);
  const g = {
    frames: num(/^\s*Total frames rendered: (\d+)/m),
    jankyPct: num(/^\s*Janky frames: \d+ \(([\d.]+)%\)/m),
    p50: num(/^\s*50th percentile: (\d+)ms/m),
    p90: num(/^\s*90th percentile: (\d+)ms/m),
    p95: num(/^\s*95th percentile: (\d+)ms/m),
    p99: num(/^\s*99th percentile: (\d+)ms/m),
  };
  return Object.values(g).some(Number.isNaN) ? null : g;
}

/**
 * The jank gate on the GPU emulator (a start, the coordinator calibrates on runs of a known-good build): at most 10 %
 * janky frames and a 90th percentile of 24 ms (1.5 frames at 60 Hz); fewer than 30 frames means the script did not
 * scroll anything and proves nothing.
 */
export const JANK = { maxJankyPct: 10, maxP90Ms: 24, minFrames: 30 };
/**
 * Android TV's D-pad walk over Home. Calibrated 29 Nov 2026 with the focus glow (three GPU runs: 113 frames, 12.4 %,
 * 14.2 %, 12.4 % janky, p90 17 ms), and again after DESIGN-8 removed the glow and APP-51 made TV Home a FlatList (TV-29:
 * three `tour.ts tv` runs, nothing else on cores 16-19: 13.3 %, 14.2 %, 12.4 %, p90 18-19 ms). The glow was not what
 * these frames cost, so 10 % is out of reach on this emulator. 15 % from those three runs failed one run in four: seven
 * runs of one build (the round-2 merge, 29 Nov) gave 12.4 to 16.8 %, mean about 14 %, p90 17-23 ms, so the gate is
 * 18 %, about the mean plus three spreads, still far under the 84-93 % before the TV Home work. The p90 bound stays.
 */
export const JANK_TV = { ...JANK, maxJankyPct: 18 };

/** Why the stats fail the gate; "" when they pass. */
export function jankFault(g: Gfx, limit = JANK): string {
  return [
    g.frames < limit.minFrames && `only ${g.frames} frames rendered (at least ${limit.minFrames})`,
    g.jankyPct > limit.maxJankyPct && `${g.jankyPct} % janky frames (at most ${limit.maxJankyPct} %)`,
    g.p90 > limit.maxP90Ms && `90th percentile ${g.p90} ms (at most ${limit.maxP90Ms} ms)`,
  ]
    .filter(Boolean)
    .join("; ");
}
export const gfxLine = (g: Gfx) =>
  `${g.frames} frames, ${g.jankyPct} % janky, 50/90/95/99th ${g.p50}/${g.p90}/${g.p95}/${g.p99} ms`;

// --- dumpsys media_session ----------------------------------------------------------------------------------------
export const PLAYING = 3;
export const PAUSED = 2;
/** `state` is PlaybackState's number; `position` was true at `updated` (elapsedRealtime ms) and runs on at `speed`. */
export type Media = { state: number; position: number; speed: number; updated: number; description: string };

/** The first session of `pkg`; null when it has none. */
export function mediaSession(text: string, pkg: string): Media | null {
  const at = text.search(new RegExp(`package=${pkg.replaceAll(".", "\\.")}\\s`));
  if (at < 0) return null;
  const next = text.indexOf("package=", at + 8);
  const block = text.slice(at, next < 0 ? undefined : next);
  const s = block.match(
    /state=PlaybackState \{state=(?:[A-Z_]+\()?(\d+)\)?, position=(-?\d+), buffered position=-?\d+, speed=(-?[\d.]+), updated=(\d+)/,
  );
  if (!s) return null;
  return {
    state: Number(s[1]),
    position: Number(s[2]),
    speed: Number(s[3]),
    updated: Number(s[4]),
    description: block.match(/description=([^\n]*)/)?.[1]?.trim() ?? "",
  };
}

/** Where playback is at `now` (elapsedRealtime ms), as the system computes it for the lock screen. */
export const positionAt = (m: Media, now: number) =>
  m.state === PLAYING ? m.position + m.speed * Math.max(0, now - m.updated) : m.position;

// --- raw screencap (`adb exec-out screencap`, no -p) ---------------------------------------------------------------
/**
 * The share of a row's pixels near `rgb` in a raw screencap: a 16-byte header (width, height, format, colour space as
 * little-endian u32), then RGBA rows. For what the accessibility dump cannot see: while a video plays its clock
 * changes the tree every half second, so uiautomator never finds the screen idle (the HUD's scrubber while held).
 */
export function rowShare(raw: Uint8Array, y: number, rgb: [number, number, number], tol = 40): number {
  if (raw.length < 16) return 0;
  const head = new DataView(raw.buffer, raw.byteOffset, 16);
  const w = head.getUint32(0, true);
  const h = head.getUint32(4, true);
  if (y < 0 || y >= h || raw.length < 16 + w * h * 4) return 0;
  let near = 0;
  for (let x = 0; x < w; x++) {
    const i = 16 + (y * w + x) * 4;
    if (rgb.every((c, k) => Math.abs((raw[i + k] as number) - c) <= tol)) near++;
  }
  return near / w;
}

/**
 * The share of the pixels inside `box` that differ (any channel by more than `tol`) between two raw screencaps of
 * the same size; 0 when either cannot be read. Tells a control's icon apart while the tree cannot be dumped.
 */
export function boxDiff(a: Uint8Array, b: Uint8Array, box: Box, tol = 40): number {
  if (a.length < 16 || a.length !== b.length) return 0;
  const head = new DataView(a.buffer, a.byteOffset, 16);
  const w = head.getUint32(0, true);
  const h = head.getUint32(4, true);
  if (a.length < 16 + w * h * 4) return 0;
  const [l, t, r, btm] = [Math.max(0, box[0]), Math.max(0, box[1]), Math.min(w, box[2]), Math.min(h, box[3])];
  let all = 0;
  let diff = 0;
  for (let y = t; y < btm; y++)
    for (let x = l; x < r; x++) {
      const i = 16 + (y * w + x) * 4;
      all++;
      if ([0, 1, 2].some((k) => Math.abs((a[i + k] as number) - (b[i + k] as number)) > tol)) diff++;
    }
  return all ? diff / all : 0;
}

/**
 * The keys that empty a text field showing `shown` (fillField's retry, before it types again): the caret to the end,
 * then one Delete per character shown (a masked password shows one dot per character). Plain keyevents, as every
 * Android image takes them; `input keycombination` (Ctrl+A) is not on all of them.
 */
export const clearKeys = (shown: string) => ["KEYCODE_MOVE_END", ...Array.from(shown, () => "KEYCODE_DEL")];
