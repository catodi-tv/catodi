// The cast's remote side against tools/fake-renderer and a fake of modules/catodi-cast: the volume keys move the
// speaker one step a press (a burst one after the other, each from what it has then), the system panel shows the
// speaker's volume, the buttons reach the player, and the end of the cast gives everything back.
import { afterAll, expect, test } from "bun:test";
import { startFakeRenderer } from "@catodi/fake-renderer";
import { createVolume, describe as describeDevice, type Fetch, VOLUME_STEP, type VolumeControl } from "@catodi/upnp";
import { switchSpeaker } from "./cast.ts";
import {
  type CastAction,
  type CastNative,
  type CastShown,
  castRemote,
  endCast,
  exitReport,
  JUMP_MS,
  nativeTimers,
} from "./cast-remote.ts";

const fake = await startFakeRenderer({ profile: "sonos", trackMs: 3000 });
afterAll(() => fake.stop());
const f: Fetch = (url, init) => fetch(url, init);
const description = await describeDevice(fake.location, { fetch: f });

function fakeNative() {
  const fns = new Map<string, (e: never) => void>();
  const calls: { shown: CastShown[]; remote: (number | null)[]; stops: number } = { shown: [], remote: [], stops: 0 };
  const native: CastNative = {
    show: async (i) => void calls.shown.push(i),
    stop: async () => void calls.stops++,
    setRemoteVolume: async (v) => void calls.remote.push(v),
    lastExit: async () => null,
    sleep: (ms) => Bun.sleep(ms),
    addListener: (event: string, fn: (e: never) => void) => {
      fns.set(event, fn);
      return { remove: () => fns.delete(event) };
    },
  };
  const emit = (event: string, e: unknown) => fns.get(event)?.(e as never);
  return { native, calls, emit, listening: () => fns.size };
}
const until = async (cond: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("condition not met in time");
    await Bun.sleep(10);
  }
};
const shown = (playing: boolean, title = "Tone 1"): CastShown => ({
  title,
  text: "Ada Vale · Living room",
  album: null,
  artUrl: null,
  playing,
  positionMs: 0,
  durationMs: 3000,
  labels: { play: "Play" },
});

test("volume keys step the speaker, the panel shows its volume, buttons reach the player, stop gives it all back", async () => {
  const volume = createVolume(description, { fetch: f });
  await volume?.set(1);
  const n = fakeNative();
  const actions: CastAction[] = [];
  const r = castRemote(n.native, volume, (a) => actions.push(a));
  // The system panel starts at the speaker's volume.
  await until(() => n.calls.remote.at(-1) === 1);

  // Three quick presses up: three steps, one after the other, never lost to a race.
  for (let i = 0; i < 3; i++) n.emit("onVolume", { kind: "adjust", direction: 1 });
  await until(() => n.calls.remote.at(-1) === 1 + 3 * VOLUME_STEP);
  expect(fake.state().volume).toBe(1 + 3 * VOLUME_STEP);
  n.emit("onVolume", { kind: "adjust", direction: -1 });
  await until(() => fake.state().volume === 1 + 2 * VOLUME_STEP);
  // A drag on the system's panel sets it; the app's own buttons update the panel too.
  n.emit("onVolume", { kind: "set", volume: 0 });
  await until(() => fake.state().volume === 0 && n.calls.remote.at(-1) === 0);
  await r.volume?.step(1);
  expect(n.calls.remote.at(-1)).toBe(VOLUME_STEP);
  // Nonsense from the bridge does nothing.
  n.emit("onVolume", { kind: "adjust", direction: 7 });
  n.emit("onAction", { action: "stop" });

  for (const a of ["pause", "play", "next", "previous"]) n.emit("onAction", { action: a });
  expect(actions).toEqual(["pause", "play", "next", "previous"]);

  // Only a change reaches the service (JS re-renders often while casting).
  r.show(shown(true));
  r.show(shown(true));
  r.show(shown(false));
  r.show(shown(false, "Tone 2"));
  expect(n.calls.shown.map((s) => [s.title, s.playing])).toEqual([
    ["Tone 1", true],
    ["Tone 1", false],
    ["Tone 2", false],
  ]);

  r.stop();
  r.stop();
  expect(n.calls.stops).toBe(1);
  expect(n.calls.remote.at(-1)).toBeNull();
  expect(n.listening()).toBe(0);
  r.show(shown(true, "Tone 3"));
  expect(n.calls.shown).toHaveLength(3);
});

test("without the module (web, iOS) the volume works as before and nothing else happens", async () => {
  const volume = createVolume(description, { fetch: f });
  const r = castRemote(null, volume, () => {});
  expect((await r.volume?.set(2))?.volume).toBe(2);
  r.show(shown(true));
  r.stop();
});

test("the lock screen gets a seek (a jump of more than 2 s from where it would be), not every tick", () => {
  let t = 0;
  const n = fakeNative();
  const r = castRemote(n.native, null, () => {}, { now: () => t });
  const at = (positionMs: number, playing = true) => ({ ...shown(playing), positionMs });
  r.show(at(0));
  // Ten seconds on, the speaker says 10.5 s: drift, the system's own extrapolation is close enough.
  t = 10_000;
  r.show(at(10_000 + JUMP_MS / 4));
  r.show(at(60_000));
  t = 11_000;
  r.show(at(61_000));
  r.show(at(5_000));
  r.show(at(5_000, false));
  // Paused, the position stands still: a minute later it is no jump, a seek while paused is.
  t = 71_000;
  r.show(at(5_000, false));
  r.show(at(9_000, false));
  expect(n.calls.shown.map((s) => [s.positionMs, s.playing])).toEqual([
    [0, true],
    [60_000, true],
    [5_000, true],
    [5_000, false],
    [9_000, false],
  ]);
});

test("a panel drag runs only its newest value, key presses each run in order, the panel hears the end", async () => {
  let level = 10;
  const ran: string[] = [];
  const at = () => ({ volume: level, muted: false });
  const volume: VolumeControl = {
    read: async () => at(),
    set: async (x) => {
      ran.push(`set ${x}`);
      await Bun.sleep(20);
      if (x === 99) throw new Error("speaker said no");
      level = x;
      return at();
    },
    step: async (d) => {
      ran.push(`step ${d}`);
      await Bun.sleep(20);
      level += d * VOLUME_STEP;
      return at();
    },
    setMuted: async () => {},
  };
  const n = fakeNative();
  const r = castRemote(n.native, volume, () => {});
  await until(() => n.calls.remote.length === 1);
  n.emit("onVolume", { kind: "set", volume: 20 });
  await Bun.sleep(5);
  // 20 is running: 30 and 40 wait and give way to 50; the presses keep their turn after it.
  for (const x of [30, 40, 50]) n.emit("onVolume", { kind: "set", volume: x });
  n.emit("onVolume", { kind: "adjust", direction: 1 });
  n.emit("onVolume", { kind: "adjust", direction: 1 });
  await until(() => ran.length === 4 && n.calls.remote.length > 1);
  expect(ran).toEqual(["set 20", "set 50", "step 1", "step 1"]);
  // Told once, when nothing else waits: the panel never jumps back to 20 or 50 mid-way.
  expect(n.calls.remote).toEqual([10, 50 + 2 * VOLUME_STEP]);

  // The app's own slider (Rooms) goes the same way, and the panel follows it.
  await r.volume?.set(60);
  expect(n.calls.remote.at(-1)).toBe(60);
  // A change the speaker refuses leaves the panel where the speaker really is.
  await expect(r.volume?.set(99) ?? Promise.resolve()).rejects.toThrow();
  await until(() => n.calls.remote.length === 4);
  expect(n.calls.remote.at(-1)).toBe(60);
  r.stop();
});

test("a speaker switch that fails gives the lock screen back to the phone", async () => {
  // player.tsx: castTo's failed switch hands back through endCast, which stops the remote and, with a place to carry
  // on from, reloads this device's stream; the reload's nowPlaying takes the lock screen again (native-audio.test.ts).
  const n = fakeNative();
  type Back = { itemKey: string; positionMs: number; playing: boolean };
  const ref: { current: { takeBack(): Promise<Back> } | null } = {
    current: { takeBack: async () => ({ itemKey: "it-1", positionMs: 4200, playing: true }) },
  };
  const r = await switchSpeaker(ref, async () => {
    throw new Error("load failed");
  });
  if (r === "superseded") throw new Error("nothing newer was tapped");
  expect(r.session).toBeNull();
  const player = {
    remote: { current: castRemote(n.native, null, () => {}) as { stop(): void } | null },
    stream: { current: { key: "it-0" } as unknown },
    autoplay: { current: false },
    resumeAt: { current: null as { key: string; ms: number } | null },
  };
  endCast(player, r.back);
  expect(n.calls.stops).toBe(1);
  expect(n.calls.remote.at(-1)).toBeNull();
  expect(player.remote.current).toBeNull();
  expect(player.stream.current).toBeNull();
  expect(player.autoplay.current).toBe(true);
  expect(player.resumeAt.current).toEqual({ key: "it-1", ms: 4200 });
});

test("a cast that ends with nothing left on the speaker only gives the keys back", () => {
  const n = fakeNative();
  const player = {
    remote: { current: castRemote(n.native, null, () => {}) as { stop(): void } | null },
    stream: { current: { key: "it-0" } as unknown },
    autoplay: { current: false },
    resumeAt: { current: null as { key: string; ms: number } | null },
  };
  endCast(player, null);
  expect(n.calls.stops).toBe(1);
  expect(player.stream.current).toEqual({ key: "it-0" });
  expect(player.resumeAt.current).toBeNull();
});

// Round 3 (b): the Rooms slider (playon.tsx) relies on this wrapper alone, so it must coalesce without the module too.
test("without the module (web, iOS) a slider drag still sends one set at a time, then only the newest", async () => {
  const ran: number[] = [];
  const answers: (() => void)[] = [];
  let level = 0;
  const volume: VolumeControl = {
    read: async () => ({ volume: level, muted: false }),
    set: (x) =>
      new Promise((ok, no) => {
        ran.push(x);
        answers.push(() => {
          if (x === 13) return no(new Error("speaker said no"));
          level = x;
          ok({ volume: x, muted: false });
        });
      }),
    step: async () => ({ volume: level, muted: false }),
    setMuted: async () => {},
  };
  const r = castRemote(null, volume, () => {});
  const v = r.volume as VolumeControl;
  const first = v.set(10);
  await Bun.sleep(0);
  expect(ran).toEqual([10]);
  // A drag while 10 runs: 11, 12, 40 wait and give way to the newest, and every caller gets the newest's answer.
  const waiting = [11, 12, 40].map((x) => v.set(x));
  answers.shift()?.();
  expect((await first).volume).toBe(10);
  await Bun.sleep(0);
  expect(ran).toEqual([10, 40]);
  answers.shift()?.();
  for (const w of waiting) expect((await w).volume).toBe(40);
  // A refused value does not stop the next one.
  const bad = v.set(13);
  await Bun.sleep(0);
  answers.shift()?.();
  await expect(bad).rejects.toThrow();
  const after = v.set(50);
  await Bun.sleep(0);
  answers.shift()?.();
  expect((await after).volume).toBe(50);
  expect(ran).toEqual([10, 40, 13, 50]);
  r.stop();
});

test("a volume key step tells the app's sliders the new level, until they unsubscribe", async () => {
  const volume = createVolume(description, { fetch: f });
  await volume?.set(10);
  const n = fakeNative();
  const r = castRemote(n.native, volume, () => {});
  await until(() => n.calls.remote.at(-1) === 10);
  const heard: number[] = [];
  const off = r.volume?.onLevel((l) => heard.push(l.volume));
  n.emit("onVolume", { kind: "adjust", direction: 1 });
  await until(() => heard.at(-1) === 10 + VOLUME_STEP);
  off?.();
  n.emit("onVolume", { kind: "adjust", direction: 1 });
  await until(() => n.calls.remote.at(-1) === 10 + 2 * VOLUME_STEP);
  expect(heard).toEqual([10 + VOLUME_STEP]);
  r.stop();
});

test("SONOS-4: a volume change made on the speaker reaches the slider and the system panel without a key press", async () => {
  const volume = createVolume(description, { fetch: f });
  await volume?.set(2);
  const n = fakeNative();
  const r = castRemote(n.native, volume, () => {}, { pollMs: 30 });
  const levels: number[] = [];
  r.volume?.onLevel((x) => levels.push(x.volume));
  await until(() => n.calls.remote.at(-1) === 2);
  // The Sonos app (another controller) sets 3.
  await createVolume(description, { fetch: f })?.set(3);
  await until(() => levels.at(-1) === 3 && n.calls.remote.at(-1) === 3);
  r.stop();
  const after = levels.length;
  await Bun.sleep(100);
  expect(levels.length).toBe(after);
});

test("the volume poll tells the system only a level that moved", async () => {
  const volume = createVolume(description, { fetch: f });
  await volume?.set(10);
  const n = fakeNative();
  const r = castRemote(n.native, volume, () => {}, { pollMs: 20 });
  await until(() => n.calls.remote.at(-1) === 10);
  await Bun.sleep(150);
  expect(n.calls.remote).toEqual([10]);
  // A change made on the speaker itself still shows.
  await createVolume(description, { fetch: f })?.set(12);
  await until(() => n.calls.remote.at(-1) === 12);
  expect(n.calls.remote).toEqual([10, 12]);
  r.stop();
});

test("native timers: a sleep that runs out fires its callback once; a cleared one never; a failed sleep falls back", async () => {
  // A fake module sleep resolved by hand (the real one: a Handler on Android, CatodiCastModule.kt).
  const pending: { ms: number; done: () => void; fail: () => void }[] = [];
  const t = nativeTimers(
    (ms) => new Promise<void>((done, fail) => pending.push({ ms, done, fail: () => fail(new Error("gone")) })),
  );
  const fired: string[] = [];
  t.setTimeout(() => fired.push("a"), 250);
  const b = t.setTimeout(() => fired.push("b"), 1000.4);
  t.setTimeout(() => fired.push("c"), 5);
  expect(pending.map((p) => p.ms)).toEqual([250, 1000, 5]);
  t.clearTimeout(b);
  for (const p of pending.slice(0, 2)) p.done();
  pending[2]?.fail();
  await Bun.sleep(30);
  expect(fired).toEqual(["a", "c"]);
  // An id cleared after it fired, or never handed out, changes nothing.
  t.clearTimeout(b);
  t.clearTimeout(undefined);
});

test("the volume poll runs on the timers it is given", async () => {
  const volume = createVolume(description, { fetch: f });
  const n = fakeNative();
  const asked: number[] = [];
  const timers = nativeTimers((ms) => {
    asked.push(ms);
    return Bun.sleep(ms);
  });
  const r = castRemote(n.native, volume, () => {}, { pollMs: 20, timers });
  await until(() => asked.length >= 3);
  r.stop();
  expect(asked.every((ms) => ms === 20)).toBe(true);
});

test("an exit is reported when it ended a cast or was a crash, never an ordinary end", () => {
  expect(exitReport(null)).toBeNull();
  expect(exitReport({ reason: 10, description: "remove task", casting: false })).toBeNull();
  expect(exitReport({ reason: 3, description: "too many cached", at: 0, importance: 125, casting: true })).toEqual({
    message: "app ended while casting: low-memory, too many cached, importance 125",
  });
  expect(exitReport({ reason: 4, at: Date.UTC(2026, 11, 19, 8, 56), stack: "Boom\n at x", casting: false })).toEqual({
    message: "app ended: crash at 2026-12-19T08:56:00.000Z",
    stack: "Boom\n at x",
  });
  // A stack from before Android 11 (no exit reason) is a crash too.
  expect(exitReport({ stack: "Boom", casting: true })?.message).toBe("app ended while casting: crash");
  // 19 Dec: a memory kill on a device without LMK reporting is only "signaled" with SIGKILL; the report says both.
  expect(exitReport({ reason: 2, status: 9, lmkReported: false, casting: true })?.message).toBe(
    "app ended while casting: signaled, signal 9, no low-memory reporting",
  );
  expect(exitReport({ reason: 1, status: 0, lmkReported: true, casting: true })?.message).toBe(
    "app ended while casting: exit-self, status 0",
  );
});

test("a remote that takes over keeps the cast service: no stop, no start, the keys stay with the speaker", async () => {
  const n = fakeNative();
  const first = castRemote(n.native, null, () => {});
  first.show(shown(true));
  first.handOver();
  const second = castRemote(n.native, null, () => {});
  second.show(shown(true));
  expect(n.calls.stops).toBe(0);
  expect(n.calls.remote).not.toContain(null);
  expect(n.calls.shown).toHaveLength(2);
  // The first one is done: it neither shows nor stops the service the second one uses.
  first.show({ ...shown(false), title: "old" });
  first.stop();
  expect(n.calls.shown).toHaveLength(2);
  expect(n.calls.stops).toBe(0);
  second.stop();
  expect(n.calls.stops).toBe(1);
});

test("a cast service that does not start is reported once, not swallowed", async () => {
  const n = fakeNative();
  const reports: unknown[] = [];
  n.native.show = async () => {
    throw new Error("ForegroundServiceStartNotAllowedException");
  };
  const r = castRemote(n.native, null, () => {}, { report: (e) => reports.push(e) });
  r.show(shown(true));
  r.show(shown(false));
  await until(() => reports.length > 0);
  await Bun.sleep(20);
  expect(reports).toHaveLength(1);
  r.stop();
});
