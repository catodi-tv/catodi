import { expect, test } from "bun:test";
import type { Schemas } from "./index.ts";
import {
  createRun,
  DEFAULT_PLAYBACK,
  errorNote,
  markerAction,
  nextUp,
  otherFileSubtitles,
  parseQueue,
  playbackQuality,
  playTarget,
  QUEUE_MAX,
  queueAfter,
  queueParam,
  queueParams,
  reportKeptBy,
  resumeRewind,
  retryBudget,
  seekRow,
  startTurns,
  unreachable,
  upNextItem,
  withSubtitles,
} from "./playback.ts";

test("a marker follows the account's setting; episode 1 is the first of its series", () => {
  const s = { ...DEFAULT_PLAYBACK, intro: "auto-not-first", recap: "off", credits: "auto" } as const;
  expect(markerAction(s, "intro", 1)).toBe("button");
  expect(markerAction(s, "intro", 2)).toBe("skip");
  expect(markerAction(s, "intro", null)).toBe("skip");
  expect(markerAction(s, "recap", 2)).toBe("none");
  expect(markerAction(s, "credits", 1)).toBe("skip");
  expect(markerAction(s, "preview", 1)).toBe("button");
  expect(markerAction(DEFAULT_PLAYBACK, "intro", 3)).toBe("button");
});

test("still watching: asks after the setting's number of episodes without a key, never at 0", () => {
  let after = 3;
  const run = createRun(() => after);
  expect([run.ended(), run.ended(), run.ended()]).toEqual([false, false, true]);
  expect(run.count).toBe(3);
  run.key();
  expect([run.ended(), run.ended()]).toEqual([false, false]);
  after = 0;
  expect([run.ended(), run.ended(), run.ended()]).toEqual([false, false, false]);
});

const screen = (kind: "movie" | "series", copies: string[], episodes: [string, boolean][] = [], next?: string) =>
  ({
    title: { id: "ti_1", kind },
    copies: copies.map((itemId) => ({ itemId })),
    season: kind === "series" ? { items: episodes.map(([id, available]) => ({ id, available })) } : null,
    nextUp: next ? { item: { id: next, titleId: "ti_1" } } : null,
  }) as unknown as Schemas["TitleScreen"];

test("▶︎ plays a film's first copy, nothing when it has none", () => {
  expect(playTarget(screen("movie", ["it_a", "it_b"]))).toBe("it_a");
  expect(playTarget(screen("movie", []))).toBeNull();
});

test("▶︎ plays a series' next-up episode, else the season's first available one", () => {
  const eps: [string, boolean][] = [
    ["it_e1", false],
    ["it_e2", true],
  ];
  expect(playTarget(screen("series", [], eps, "it_e5"))).toBe("it_e5");
  expect(playTarget(screen("series", [], eps))).toBe("it_e2");
  expect(playTarget(screen("series", [], [["it_e1", false]]))).toBeNull();
});

test("APP-4: the queue is the titles after the start, and survives an address", () => {
  expect(queueAfter(["ti_a", "ti_b", "ti_c"], "ti_a")).toEqual(["ti_b", "ti_c"]);
  expect(queueAfter(["ti_a", "ti_b", "ti_c"], "ti_b")).toEqual(["ti_c"]);
  expect(queueAfter(["ti_a", "ti_b"], "ti_x")).toEqual(["ti_a", "ti_b"]);
  expect(queueAfter(["ti_a"], "ti_a")).toEqual([]);
  expect(parseQueue(queueParam(["ti_b", "ti_c"]))).toEqual(["ti_b", "ti_c"]);
  expect(parseQueue(undefined)).toEqual([]);
  expect(parseQueue("")).toEqual([]);
  expect(parseQueue(["ti_a", "ti_b"])).toEqual(["ti_a", "ti_b"]);
  // A hand-made link: only title ids, never a path, and at most QUEUE_MAX of them.
  expect(parseQueue("ti_a,ti_a/../../admin,it_x,ti_%2e%2e,TI_B,,ti_c")).toEqual(["ti_a", "ti_c"]);
  const many = Array.from({ length: QUEUE_MAX + 50 }, (_, i) => `ti_${i}`);
  expect(parseQueue(many.join(","))).toHaveLength(QUEUE_MAX);
  expect(parseQueue(queueParam(many))).toEqual(many.slice(0, QUEUE_MAX));
  // Every way into the player (next, another copy after an error) passes the queue on, and none when empty.
  expect(queueParams(["ti_b", "ti_c"])).toEqual({ queue: "ti_b,ti_c" });
  expect(queueParams([])).toEqual({});
  expect(queueParams(undefined)).toEqual({});
});

test("APP-4: the next episode comes first, then the queue's first title with something to play", async () => {
  const targets: Record<string, string | null> = { ti_b: null, ti_c: "it_c", ti_d: "it_d" };
  const asked: string[] = [];
  const target = async (ti: string) => {
    asked.push(ti);
    if (ti === "ti_x") throw new Error("gone");
    return targets[ti] ?? null;
  };
  expect(await nextUp({ id: "it_e2", available: true }, ["ti_c"], target)).toEqual({
    itemId: "it_e2",
    queue: ["ti_c"],
  });
  expect(asked).toEqual([]); // an episode needs no lookup
  // An unavailable next episode does not play; a title without anything, or one that fails, is passed over.
  expect(await nextUp({ id: "it_e2", available: false }, ["ti_x", "ti_b", "ti_c", "ti_d"], target)).toEqual({
    itemId: "it_c",
    queue: ["ti_d"],
  });
  expect(await nextUp(null, [], target)).toBeNull();
  expect(await nextUp(null, ["ti_b"], target)).toBeNull();
});

test("APP-4: a queued film's card carries the title's name", () => {
  const item = { id: "it_f", kind: "movie", name: "" } as Schemas["Item"];
  expect(upNextItem({ item, titleName: "Orbit Returns" }).name).toBe("Orbit Returns");
  const ep = { id: "it_e", kind: "episode", name: "Pilot" } as Schemas["Item"];
  expect(upNextItem({ item: ep, titleName: "Harbour Lights" }).name).toBe("Pilot");
});

test("the error screen says the admin sees it only when the server kept a report", () => {
  // Refusals the server keeps a report of: refused starts, a failed conversion, a lost worker.
  for (const [code, status] of [
    ["playback.unsupported", 422],
    ["playback.analysing", 503],
    ["playback.unreadable", 422],
    ["playback.no-worker", 503],
    ["playback.no-space", 503],
    ["playback.failed", 410],
    ["playback.interrupted", 410],
  ] as const)
    expect(errorNote(reportKeptBy(code, status))).toBe("playerErrorAdmin");
  // Never reached the server, or nothing kept: the neutral line.
  for (const [code, status] of [
    ["timeout", 0],
    ["network", 0],
    ["playback.session-not-found", 404],
    ["playback.stopped", 410],
    ["catalog.not-found", 404],
    [undefined, 500],
    ["playback.failed", 0],
  ] as const)
    expect(errorNote(reportKeptBy(code, status))).toBe("playerErrorLater");
});

test("a resume after a long pause steps back a few seconds, never before the start", () => {
  expect(resumeRewind(59_999, 100_000)).toBe(100_000);
  expect(resumeRewind(60_000, 100_000)).toBe(95_000);
  expect(resumeRewind(600_000, 100_000)).toBe(90_000);
  expect(resumeRewind(3_600_000, 4_000)).toBe(0);
});

test("startTurns: a Quality pick while loading drops the start under way and ends its late session", async () => {
  const ended: string[] = [];
  const turns = startTurns((id) => ended.push(id));
  let answer1: (s: { id: string }) => void = () => {};
  const first = new Promise<{ id: string }>((r) => {
    answer1 = r;
  });
  const t1 = turns.next();
  turns.watch(t1, first);
  // The person picks HD before the first start answered: a new start at the new quality.
  const t2 = turns.next();
  const second = Promise.resolve({ id: "ps2" });
  turns.watch(t2, second);
  await second;
  expect(turns.current(t2)).toBe(true);
  expect(turns.current(t1)).toBe(false);
  answer1({ id: "ps1" });
  await first;
  await Promise.resolve();
  expect(ended).toEqual(["ps1"]); // the stale start's session (maybe a transcode) is ended, the new one kept
  // Closing (or a timeout) cancels the newest too.
  turns.cancel();
  expect(turns.current(t2)).toBe(false);
  // A stale start that fails is no error for anyone.
  const t3 = turns.next();
  turns.watch(t3, Promise.reject(new Error("gone")));
  turns.next();
  await Promise.resolve();
  expect(ended).toEqual(["ps1"]);
});

test("playbackQuality: a pick before the picture is this playback's only; one while playing is kept", () => {
  let stored: number | null = 1080;
  const kept = {
    get: () => stored,
    set: (c: number | null) => {
      stored = c;
    },
  };
  // No pick came with it: the kept choice.
  expect(playbackQuality(kept).get()).toBe(1080);
  // The title page's pick: this playback starts and restarts with it, the kept choice stays.
  const q = playbackQuality(kept, 720);
  expect(q.get()).toBe(720);
  q.pick(null); // Auto while loading
  expect(q.get()).toBe(null);
  expect(q.get()).toBe(null); // a recovery's start keeps it
  expect(stored).toBe(1080);
  // The next playback starts from the kept choice again.
  expect(playbackQuality(kept).get()).toBe(1080);
  // A pick while playing is kept too.
  q.keep(480);
  expect([q.get(), stored]).toEqual([480, 480]);
});

test("playbackQuality: a title page's pick carries on to the next episode; no pick carries nothing", () => {
  const kept = { get: () => 1080, set: () => undefined };
  // No pick: the next one starts from the kept choice itself.
  expect(playbackQuality(kept).carried()).toBeUndefined();
  // The title page picked Auto: the next episode plays Auto too, not the kept 1080.
  expect(playbackQuality(kept, null).carried()).toBeNull();
  const q = playbackQuality(kept, 720);
  expect(q.carried()).toBe(720);
  q.pick(480); // a pick while loading is this playback's, so it carries on as well
  expect(q.carried()).toBe(480);
});

test("the retry budget: 3 tries with growing waits, kept until playback moves 30 s on, however long the loop runs", () => {
  const b = retryBudget();
  // El Dorado at 25:01 (staging, 27 Nov): every new session stood still at the resume point.
  const at = 1501709;
  expect([b.next(at), b.next(at), b.next(at)]).toEqual([1000, 3000, 8000]);
  b.played(at + 2000); // a few frames are no recovery
  expect(b.next(at)).toBeNull();
  // Time alone never refills it (the old 2-minute window let it retry every 40 s forever).
  expect(b.next(at)).toBeNull();
  b.played(at + 30000);
  expect(b.next(at + 30000)).toBe(1000);
});

/**
 * TV-N14 reproduced with a fake clock and a fake network: the stream breaks 3 s into a 45 s drop, every new start
 * fails while the network is gone. The player keeps asking (it used to give up after 1, 3 and 8 s) and plays on with
 * the first try after the network is back.
 */
function drop(downMs: number) {
  let clock = 0;
  const budget = retryBudget(3, [1000, 3000, 8000], 30000, 300_000, () => clock);
  const up = () => clock >= downMs;
  const start = (): { status: number } | null => (up() ? null : { status: 0 }); // fetch fails: no status
  const at = 15_800;
  // The stream broke (a player error, the heartbeat unanswered): one try of the usual budget.
  let wait = budget.next(at);
  const waits: number[] = [];
  while (wait !== null) {
    waits.push(wait);
    clock += wait;
    const e = start();
    if (!e) return { resumedAt: clock, waits, budget };
    wait = budget.next(at, unreachable(e));
  }
  return { resumedAt: null, waits, budget };
}

test("TV-N14: a 45 s network drop is ridden out with growing waits and plays on once the network is back", () => {
  const r = drop(45_000);
  expect(r.resumedAt).not.toBeNull();
  expect((r.resumedAt ?? 0) - 45_000).toBeLessThanOrEqual(10_000); // at most one wait late (the TV's online is at once)
  expect(r.waits).toEqual([1000, 1000, 2000, 4000, 8000, 10_000, 10_000, 10_000]);
  // The usual tries were not spent by the drop: a broken stream afterwards still gets them.
  expect(r.budget.next(0)).toBe(3000);
});

test("TV-N14: a server away for 5 minutes ends on the error screen; a second of playback starts the clock again", () => {
  expect(drop(3_600_000).resumedAt).toBeNull();
  let clock = 0;
  const b = retryBudget(3, [1000], 30000, 300_000, () => clock);
  expect(b.next(0, true)).toBe(1000);
  clock = 299_000;
  expect(b.next(0, true)).toBe(2000);
  b.played(1000); // it played on: the next drop has its own 5 minutes
  clock = 400_000;
  expect(b.next(1000, true)).toBe(1000);
  clock = 699_999;
  expect(b.next(1000, true)).not.toBeNull();
  clock = 700_000;
  expect(b.next(1000, true)).toBeNull();
});

test("unreachable: nothing answered or a proxy's page, never one of our refusals", () => {
  expect(unreachable(new TypeError("Failed to fetch"))).toBe(true); // tv-web: fetch rejects, no status
  expect(unreachable({ code: "network", status: 0 })).toBe(true);
  expect(unreachable({ code: "timeout", status: 0 })).toBe(true);
  expect(unreachable({ code: "http", status: 502 })).toBe(true); // the app's code for a body that is no problem
  expect(unreachable({ code: "", status: 504 })).toBe(true); // tv-web's
  expect(unreachable({ code: "playback.no-worker", status: 503 })).toBe(false);
  expect(unreachable({ code: "playback.unsupported", status: 422 })).toBe(false);
  expect(unreachable({ code: "", status: 500 })).toBe(false);
});

test("TV-N2: a heartbeat's subtitle files fill the tracks still without one, once, for this session only", () => {
  const track = (index: number, url: string | null, selected = false) => ({
    index,
    language: "en",
    title: null,
    forced: false,
    hearingImpaired: false,
    image: false,
    url,
    selected,
  });
  const s = { id: "ps_a", subtitles: [track(2, null, true), track(3, null), track(4, null)] };
  const files = [
    { index: 2, url: "/s/t/sub/mf_x/sub_0.vtt" },
    { index: 3, url: "/s/t/sub/mf_x/sub_1.vtt" },
  ];
  const n = withSubtitles(s, "ps_a", files);
  expect(n?.subtitles.map((t) => t.url)).toEqual(["/s/t/sub/mf_x/sub_0.vtt", "/s/t/sub/mf_x/sub_1.vtt", null]);
  expect(n?.subtitles[0]?.selected).toBe(true);
  expect(withSubtitles(n, "ps_a", files)).toBe(n); // nothing new: the same object, no re-render
  expect(withSubtitles(s, "ps_old", files)).toBe(s); // an answer for a session already replaced
  expect(withSubtitles(s, "ps_a", null)).toBe(s); // not extracted yet
  expect(withSubtitles(null, "ps_a", files)).toBeNull();
});

test("otherFileSubtitles: the other files' subtitles the playing one lacks, each once, first file first", () => {
  const sub = (language: string | null, forced = false, hearingImpaired = false) => ({
    language,
    title: null,
    forced,
    hearingImpaired,
    image: false,
  });
  // Rock of Ages: the H.264 file has none, the HEVC one it forced, it and en.
  expect(otherFileSubtitles({ subtitles: [] })).toEqual([]);
  const hevc = { id: "mf_b", subtitles: [sub("it", true), sub("it"), sub("en")] };
  expect(otherFileSubtitles({ subtitles: [], otherVersions: [hevc] }).map((x) => [x.versionId, x.choice])).toEqual([
    ["mf_b", { lang: "it", forced: true, hearingImpaired: false }],
    ["mf_b", { lang: "it", forced: false, hearingImpaired: false }],
    ["mf_b", { lang: "en", forced: false, hearingImpaired: false }],
  ]);
  // What the playing file has already, and a twin in a later file, are not offered again; SDH is its own track.
  const third = { id: "mf_c", subtitles: [sub("en"), sub("en", false, true), sub(null)] };
  expect(
    otherFileSubtitles({ subtitles: [sub("it")], otherVersions: [hevc, third] }).map((x) => [
      x.versionId,
      x.choice.lang,
      x.hearingImpaired,
    ]),
  ).toEqual([
    ["mf_b", "it", false], // the forced one
    ["mf_b", "en", false],
    ["mf_c", "en", true],
    ["mf_c", null, false],
  ]);
});

test("seekRow: a row of presses is one seek, and the next row counts from where it went until the picture is there", () => {
  const r = seekRow();
  expect(r.pending).toBeNull();
  expect(r.add(100_000, -10_000, 7_199_000)).toBe(90_000);
  expect(r.add(95_000, -10_000, 7_199_000)).toBe(80_000); // from the pending target, not the playing position
  expect(r.shown(95_000)).toBe(80_000);
  // Another key before the row settled: the seek is made first, never dropped.
  expect(r.take()).toBe(80_000);
  expect(r.take()).toBeNull();
  // C1-1: the 4K conversion reloads and reports 8:35 while 6:35 was asked; the next row counts from 6:35, and the
  // clock says it, not the 8:35 (the target jumped back up, the seek landed 2 min off).
  expect(r.shown(515_000)).toBe(80_000);
  expect(r.add(515_000, -10_000, 7_199_000)).toBe(70_000);
  r.take();
  // A keyframe a little before the target is not there yet; playing on past it is.
  r.played(68_000);
  expect(r.shown(68_000)).toBe(70_000);
  r.played(71_000);
  expect(r.shown(71_000)).toBe(71_000);
  // Playing steadily somewhere else (the seek was dropped, a phone moved it): the position counts again.
  r.add(71_000, 60_000, 7_199_000);
  r.take();
  r.played(2_000);
  expect(r.shown(2_000)).toBe(131_000);
  r.played(2_250, true);
  expect(r.shown(2_250)).toBe(2_250);
  expect(r.add(71_000, -10_000, 7_199_000)).toBe(61_000);
  // Any other seek (OK on the bar, a skip) is where the next row starts; inside the film.
  r.sought(30_000);
  expect(r.pending).toBeNull();
  expect(r.add(500_000, -40_000, 7_199_000)).toBe(0);
  expect(r.add(0, 30_000, 20_000)).toBe(20_000);
});
