import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  bars,
  boxDiff,
  clearKeys,
  clockMs,
  focusedOn,
  type Gfx,
  gfxinfo,
  gfxLine,
  insetFaults,
  JANK_TV,
  jankFault,
  mediaSession,
  nodes,
  PAUSED,
  PLAYING,
  positionAt,
  positionLabel,
  railSwipeXs,
  rowShare,
  scrubHoldFault,
  shownTimes,
} from "./parse.ts";

// Written after the documented `dumpsys gfxinfo <pkg>` layout (Android 13/14), with a legacy line and GPU rows
// that must not be read as the main stats.
const GFX = `Applications Graphics Acceleration Info:
Uptime: 3051032 Realtime: 3051032

** Graphics info for pid 4512 [tv.catodi.app] **

Stats since: 3036915377148ns
Total frames rendered: 412
Janky frames: 29 (7.04%)
Janky frames (legacy): 61 (14.81%)
50th percentile: 9ms
90th percentile: 19ms
95th percentile: 25ms
99th percentile: 53ms
50th gpu percentile: 3ms
90th gpu percentile: 6ms
95th gpu percentile: 8ms
99th gpu percentile: 13ms
Number Missed Vsync: 7
Number High input latency: 120
Number Slow UI thread: 18
Number Slow bitmap uploads: 2
Number Slow issue draw commands: 9
Number Frame deadline missed: 29
Number Frame deadline missed (legacy): 22
HISTOGRAM: 5ms=12 6ms=40 7ms=61 8ms=70 9ms=33
Font Cache (CPU):
  Size: 1.20 MiB
`;

describe("gfxinfo", () => {
  test("reads the main stats, not the legacy or GPU rows", () => {
    expect(gfxinfo(GFX)).toEqual({ frames: 412, jankyPct: 7.04, p50: 9, p90: 19, p95: 25, p99: 53 });
  });
  test("null without stats (no such process)", () => {
    expect(gfxinfo("No process found for: tv.catodi.app\n")).toBeNull();
  });
  test("the gate passes the sample and names every limit it breaks", () => {
    const g = gfxinfo(GFX);
    if (!g) throw new Error("no stats");
    expect(jankFault(g)).toBe("");
    expect(jankFault({ ...g, jankyPct: 12.5, p90: 31 })).toBe(
      "12.5 % janky frames (at most 10 %); 90th percentile 31 ms (at most 24 ms)",
    );
    expect(jankFault({ ...g, frames: 4 })).toContain("only 4 frames");
    expect(gfxLine(g)).toBe("412 frames, 7.04 % janky, 50/90/95/99th 9/19/25/53 ms");
  });
});

// `dumpsys window` excerpts: Android 14 names, then Android 12 names; gesture navigation's thin bar.
const WIN14 = `WINDOW MANAGER INSETS (dumpsys window insets)
  InsetsSourceProviders:
    InsetsSource id=3f8f0000 type=statusBars frame=[0,0][1080,136] visible=true mFlags=[]
    InsetsSource id=3f8f0001 type=navigationBars frame=[0,2337][1080,2400] visible=true mFlags=[]
    InsetsSource id=3f8f0005 type=mandatorySystemGestures frame=[0,2274][1080,2400] visible=true mFlags=[]
  later window state:
    InsetsSource id=3f8f0001 type=navigationBars frame=[0,0][0,0] visible=false mFlags=[]
`;
const WIN12 = `    InsetsSource type=ITYPE_STATUS_BAR frame=[0,0][1080,63] visible=false
    InsetsSource type=ITYPE_NAVIGATION_BAR frame=[0,2232][1080,2400] visible=true
`;

describe("bars", () => {
  test("first source of each kind, both naming schemes, hidden as null", () => {
    expect(bars(WIN14)).toEqual({ status: [0, 0, 1080, 136], nav: [0, 2337, 1080, 2400] });
    expect(bars(WIN12)).toEqual({ status: null, nav: [0, 2232, 1080, 2400] });
    expect(bars("nothing")).toEqual({});
  });
});

const ui = (rows: string) =>
  `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0"><node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="tv.catodi.app" content-desc="" clickable="false" long-clickable="false" bounds="[0,0][1080,2400]">${rows}</node></hierarchy>`;
const row = (label: string, b: string, clickable = true, cls = "android.view.ViewGroup") =>
  `<node index="0" text="" resource-id="" class="${cls}" package="tv.catodi.app" content-desc="${label}" checkable="false" checked="false" clickable="${clickable}" enabled="true" focusable="true" focused="false" scrollable="false" long-clickable="false" password="false" selected="false" bounds="${b}" />`;

describe("nodes and insetFaults", () => {
  test("labels, classes, bounds; a SeekBar counts as interactive", () => {
    const n = nodes(ui(row("Position", "[40,2100][1040,2148]", false, "android.widget.SeekBar")));
    expect(n[1]).toEqual({
      label: "Position",
      cls: "android.widget.SeekBar",
      box: [40, 2100, 1040, 2148],
      interactive: true,
    });
  });
  test("clean screen: nothing", () => {
    const xml = ui(
      row("Back", "[24,150][136,262]") + row("Quality", "[0,2180][1080,2330]") + row("x", "[0,0][1080,2400]"),
    );
    expect(insetFaults(xml, WIN14, /^Quality$/)).toEqual([]);
  });
  test("a row under the navigation bar, a button under the status bar, a missing node", () => {
    const xml = ui(
      row("Back", "[24,40][136,152]") + row("Quality", "[0,2250][1080,2400]") + row("", "[0,2300][1080,2400]", false),
    );
    expect(insetFaults(xml, WIN14, /^Movies$/)).toEqual([
      "no ^Movies$ on screen",
      '"Back" [24,40,136,152] overlaps the status bar [0,0,1080,136]',
      '"Quality" [0,2250,1080,2400] overlaps the navigation bar [0,2337,1080,2400]',
    ]);
  });
  test("a full-screen tap layer may sit under the bars; a hidden bar does not count", () => {
    expect(insetFaults(ui(row("", "[0,0][1080,2400]")), WIN14)).toEqual([]);
    expect(insetFaults(ui(row("Back", "[24,0][136,60]")), WIN12)).toEqual([]);
  });
  test("no bar sources at all is a fault, not a pass", () => {
    expect(insetFaults(ui(""), "")).toEqual(["dumpsys window lists no status or navigation bar"]);
  });
});

describe("times", () => {
  test("clocks and the times on screen", () => {
    expect(clockMs("2:24")).toBe(144_000);
    expect(clockMs("1:02:03")).toBe(3_723_000);
    expect(clockMs("Ends at 9")).toBeNull();
    expect(shownTimes(["The Matrix", "0:12 / 5:00", "−3:10", "2:00"])).toEqual([12_000, 120_000]);
  });
});

describe("scrubHoldFault (Music's held scrubber, paused)", () => {
  // Now playing (round 3): the position under the bar's left end, the remaining time under its right end, the
  // drag's time above the finger.
  const bar: [number, number, number, number] = [40, 1700, 1040, 1760];
  const screen = (pos: string, drag?: string) =>
    ui(
      row("Position", "[40,1700][1040,1760]") +
        row(pos, "[40,1771][150,1811]", false, "android.widget.TextView") +
        row("−0:58", "[930,1771][1040,1811]", false, "android.widget.TextView") +
        (drag ? row(drag, "[500,1600][620,1660]", false, "android.widget.TextView") : ""),
    );
  test("held: the drag time shows and the position stays", () => {
    expect(scrubHoldFault(screen("3:02", "2:00"), bar, 182_000, 120_000)).toBe("");
  });
  test("a hold that seeked early moves the position label to the drag time: fails", () => {
    expect(scrubHoldFault(screen("2:00", "2:00"), bar, 182_000, 120_000)).toBe(
      "the position label moved: 182 s → 120 s",
    );
  });
  test("the old layout's time left of the bar, on its row, is not the position label", () => {
    const old = ui(
      row("3:02", "[40,1710][150,1750]", false, "android.widget.TextView") + row("Position", "[160,1700][920,1760]"),
    );
    expect(positionLabel(old, [160, 1700, 920, 1760])).toBeNull();
    expect(positionLabel(screen("3:02"), bar)).toBe(182_000);
  });
  test("no drag time, or no position label: fails", () => {
    expect(scrubHoldFault(screen("3:02"), bar, 182_000, 120_000)).toBe("no 120 s drag time");
    expect(scrubHoldFault(ui(row("Position", "[40,1700][1040,1760]")), bar, 182_000, 120_000)).toContain("→ none");
  });
});

// `dumpsys media_session` (Android 14): another app's session first, then ours.
const MEDIA = `MEDIA SESSION SERVICE (dumpsys media_session)
  Sessions Stack - have 2 sessions:
    com.other.player/Player (userId=0)
      ownerPid=901, ownerUid=10090, userId=0
      package=com.other.player
      state=PlaybackState {state=PAUSED(2), position=5000, buffered position=0, speed=0.0, updated=1000, actions=0, custom actions=[], active item id=-1, error=null}
      metadata: size=3, description=Other, Someone, Else
    tv.catodi.music/ExpoAudio (userId=0)
      ownerPid=4120, ownerUid=10154, userId=0
      package=tv.catodi.music
      launchIntent=null
      active=true
      state=PlaybackState {state=PLAYING(3), position=12000, buffered position=240000, speed=1.0, updated=2051000, actions=774, custom actions=[], active item id=-1, error=null}
      audioAttrs=AudioAttributes: usage=USAGE_MEDIA content=CONTENT_TYPE_MUSIC flags=0x800 tags= bundle=null
      metadata: size=5, description=Long 1, Emu Band, Long Player
      queueTitle=null, size=0
`;

describe("mediaSession", () => {
  test("our package's session, not the first one", () => {
    expect(mediaSession(MEDIA, "tv.catodi.music")).toEqual({
      state: PLAYING,
      position: 12000,
      speed: 1,
      updated: 2051000,
      description: "Long 1, Emu Band, Long Player",
    });
    expect(mediaSession(MEDIA, "com.other.player")?.state).toBe(PAUSED);
    expect(mediaSession(MEDIA, "tv.catodi.app")).toBeNull();
  });
  test("older releases print the bare number", () => {
    const old =
      "package=tv.catodi.music\n state=PlaybackState {state=2, position=7, buffered position=0, speed=0.0, updated=9, actions=0}";
    expect(mediaSession(old, "tv.catodi.music")?.state).toBe(PAUSED);
  });
  test("the position runs on while playing, stands while paused", () => {
    const m = mediaSession(MEDIA, "tv.catodi.music");
    if (!m) throw new Error("no session");
    expect(positionAt(m, 2_055_000)).toBe(16_000);
    expect(positionAt({ ...m, state: PAUSED }, 2_055_000)).toBe(12_000);
  });
});

describe("rowShare", () => {
  const frame = (w: number, h: number, paint: (x: number, y: number) => [number, number, number]) => {
    const raw = new Uint8Array(16 + w * h * 4);
    const v = new DataView(raw.buffer);
    v.setUint32(0, w, true);
    v.setUint32(4, h, true);
    v.setUint32(8, 1, true);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set([...paint(x, y), 255], 16 + (y * w + x) * 4);
    return raw;
  };
  const amber: [number, number, number] = [246, 182, 72];
  test("counts the pixels near the colour on one row only", () => {
    const raw = frame(10, 4, (x, y) => (y === 2 && x < 5 ? [240, 180, 80] : [0, 0, 0]));
    expect(rowShare(raw, 2, amber)).toBe(0.5);
    expect(rowShare(raw, 1, amber)).toBe(0);
  });
  test("boxDiff: the share of a box that changed between two frames; other sizes are none", () => {
    const play = frame(10, 10, (x, y) => (x >= 2 && x < 6 && y >= 2 && y < 6 ? [20, 20, 20] : [240, 230, 210]));
    const pause = frame(10, 10, (x, y) => (x >= 4 && x < 8 && y >= 2 && y < 6 ? [20, 20, 20] : [240, 230, 210]));
    expect(boxDiff(play, play, [0, 0, 10, 10])).toBe(0);
    expect(boxDiff(play, pause, [2, 2, 8, 6])).toBe(16 / 24);
    expect(boxDiff(play, pause, [0, 6, 10, 10])).toBe(0);
    expect(
      boxDiff(
        play,
        frame(4, 4, () => [0, 0, 0]),
        [0, 0, 4, 4],
      ),
    ).toBe(0);
  });
  test("a row outside the picture or a short buffer is none", () => {
    const raw = frame(4, 2, () => amber);
    expect(rowShare(raw, 5, amber)).toBe(0);
    expect(rowShare(raw.slice(0, 20), 0, amber)).toBe(0);
    expect(rowShare(new Uint8Array(0), 0, amber)).toBe(0);
  });
});

test("the TV D-pad gate allows the calibrated jank, not more", () => {
  const g = { frames: 113, jankyPct: 14.16, p50: 16, p90: 17, p95: 19, p99: 34 } as Gfx;
  expect(jankFault(g)).toContain("14.16 % janky");
  expect(jankFault(g, JANK_TV)).toBe("");
  // The worst of seven runs of one build (12.4 to 16.8 %, mean about 14 %) passes; 18.5 % does not.
  expect(jankFault({ ...g, jankyPct: 16.81, p90: 23 }, JANK_TV)).toBe("");
  expect(jankFault({ ...g, jankyPct: 18.5 }, JANK_TV)).toContain("at most 18 %");
  expect(jankFault({ ...g, p90: 30 }, JANK_TV)).toContain("90th percentile");
});

// fillField's retry typed after what the first try left ("annaanna"): it empties the field first.
test("clearKeys empties a field: caret to the end, one Delete per shown character", () => {
  expect(clearKeys("ann")).toEqual(["KEYCODE_MOVE_END", "KEYCODE_DEL", "KEYCODE_DEL", "KEYCODE_DEL"]);
  expect(clearKeys("")).toEqual(["KEYCODE_MOVE_END"]);
  const tour = readFileSync(join(import.meta.dir, "tour.ts"), "utf8");
  const fill = tour.slice(tour.indexOf("async function fillField"), tour.indexOf("type(text);"));
  expect(fill).toContain('adb("shell", "input", "keyevent", ...clearKeys(shown()));');
});

describe("staying in the app (round 3: the phone tour left it during home-jank)", () => {
  test("rail swipes keep clear of gesture navigation's Back edges", () => {
    // A full-width rail: a fifth of the screen in from each edge, not the old 60 px.
    expect(railSwipeXs([0, 900, 1080, 1300], 1080)).toEqual([864, 216]);
    // A narrow rail inside the screen: its own 60 px margin.
    expect(railSwipeXs([300, 900, 700, 1300], 1080)).toEqual([640, 360]);
  });
  test("the focused window names the app, or something else", () => {
    const win = (w: string) => `  mCurrentFocus=Window{9f1c2a1 u0 ${w}}\n  mFocusedApp=ActivityRecord{}`;
    expect(focusedOn(win("tv.catodi.app/tv.catodi.app.MainActivity"), "tv.catodi.app")).toBe(true);
    expect(focusedOn(win("com.android.chrome/org.chromium.chrome.browser.ChromeTabbedActivity"), "tv.catodi.app")).toBe(
      false,
    );
    expect(focusedOn(win("tv.catodi.music/tv.catodi.music.MainActivity"), "tv.catodi.app")).toBe(false);
  });
});
