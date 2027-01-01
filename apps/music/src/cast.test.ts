// Casting against tools/fake-renderer: cast a queue, pause, seek, volume, the renderer moves on, take back.
import { afterAll, expect, test } from "bun:test";
import { startFakeRenderer } from "@catodi/fake-renderer";
import { createRenderer, describe as describeDevice, type Fetch, profileFor, soap } from "@catodi/upnp";
import type { Track } from "./api.ts";
import {
  askFirst,
  type CastSession,
  castQuality,
  metaFor,
  onLan,
  ownFailure,
  pickSpeaker,
  reattachCast,
  startAt,
  startCast,
  switchSpeaker,
} from "./cast.ts";
import { type CastState, handOverCast } from "./cast-state.ts";
import { addSimilar, EMPTY, start } from "./queue.ts";
import { keepPlaying } from "./similar.ts";
import { playGlyph } from "./transport.ts";

const fake = await startFakeRenderer({ profile: "sonos", trackMs: 3000 });
afterAll(() => fake.stop());
const f: Fetch = (url, init) => fetch(url, init);
const description = await describeDevice(fake.location, { fetch: f });
const cm = description.services.find((s) => s.serviceType.includes("ConnectionManager"));
const profile = profileFor(description, cm ? String((await soap(f, cm, "GetProtocolInfo", {})).Sink ?? "") : "");

const track = (n: number) =>
  ({
    id: `tr_aaaaaaaaaaaaaaa${n}`,
    title: `Tone ${n}`,
    albumTitle: "Fixtures",
    artists: [{ artistId: "ar_x", name: "Ada Vale", role: "main" }],
    trackNumber: n,
    durationMs: 3000,
    quality: { codec: "flac", lossless: true, bitDepth: 16, sampleRate: 44100, bitrateKbps: null, channels: 2 },
  }) as unknown as Track;
const asked: string[] = [];
const deps = {
  known: async (tr: Track) => tr,
  pollMs: 30,
  stream: async (i: { trackId: string }) => {
    asked.push(i.trackId);
    return {
      url: "/x",
      expiresAt: "",
      format: "original",
      mimeType: "audio/flac",
      seek: "bytes",
      durationMs: 3000,
      absoluteUrl: `http://127.0.0.1:9/${i.trackId}.flac`,
      artUrl: null,
    } as never;
  },
};
const until = async (cond: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("condition not met in time");
    await Bun.sleep(20);
  }
};

test("cast a queue: it starts, pauses, seeks, moves on by itself, has a volume, and is taken back", async () => {
  const q = start([track(1), track(2)], 0, null);
  const views: CastState[] = [];
  const advanced: string[] = [];
  const cast = startCast({ description, profile, fetch: f }, deps, {
    onState: (v) => views.push(v),
    onAdvance: (k) => advanced.push(k),
    onError: (e) => {
      throw e;
    },
  });
  await cast.load(q, 0, true);
  await until(() => fake.state().transport === "PLAYING");
  expect(fake.state().track?.uri).toContain(track(1).id);
  expect(fake.state().next?.uri).toContain(track(2).id);
  await until(() => views.some((v) => v.playing && v.itemKey === q.items[0]?.key));

  await cast.pause();
  expect(fake.state().transport).toBe("PAUSED_PLAYBACK");
  await cast.seek(2000);
  expect(fake.state().positionMs).toBeGreaterThanOrEqual(1900);
  await cast.play();
  await until(() => fake.state().transport === "PLAYING");

  // Volume: standard RenderingControl.
  expect(cast.volume).not.toBeNull();
  const v = await cast.volume?.set(30);
  expect(v?.volume).toBe(30);
  expect(fake.state().volume).toBe(30);

  // The speaker goes on to the next track on its own; the app is told which queue item it is.
  await until(() => advanced.includes(q.items[1]?.key as string));

  const back = await cast.takeBack();
  expect(back.itemKey).toBe(q.items[1]?.key as string);
  expect(back.positionMs).toBeGreaterThanOrEqual(0);
  expect(fake.state().transport).toBe("STOPPED");
});

test("after a gapless advance the session hands over the track after it itself; a follow then asks for nothing", async () => {
  // With the screen off Android may run no React render, so the player's follow never comes (19 Dec 2026).
  const q = start([track(1), track(2), track(3)], 0, null);
  const advanced: string[] = [];
  const cast = startCast({ description, profile, fetch: f }, deps, {
    onState: () => {},
    onAdvance: (k) => advanced.push(k),
    onError: (e) => {
      throw e;
    },
  });
  await cast.load(q, 2700, true);
  await until(() => advanced.includes(q.items[1]?.key as string));
  await until(() => fake.state().next?.uri.includes(track(3).id) === true);
  const asks = asked.length;
  const sets = fake.calls.filter((c) => c.action === "SetNextAVTransportURI").length;
  await cast.follow({ ...q, at: 1 });
  expect(asked.length).toBe(asks);
  expect(fake.calls.filter((c) => c.action === "SetNextAVTransportURI").length).toBe(sets);
  await cast.takeBack();
});

test("similar songs reach the speaker while the queue's last song plays, and it goes on to them by itself", async () => {
  let q = start([track(1)], 0, null);
  const advanced: string[] = [];
  // Wired as in player.tsx: every state of the speaker asks, and what is added follows at once.
  const keep = keepPlaying<Track>({
    queue: () => q,
    sleep: () => null,
    plays: () => cast.state().playing,
    on: async () => true,
    radio: async () => [track(1), track(4)],
    add(items) {
      q = addSimilar(q, items);
      void cast.follow(q);
    },
    unreachable: () => false,
  });
  const cast = startCast({ description, profile, fetch: f }, deps, {
    onState: () => void keep.tick(),
    onAdvance: (k) => advanced.push(k),
    onError: (e) => {
      throw e;
    },
  });
  await cast.load(q, 2000, true);
  await until(() => fake.state().next?.uri.includes(track(4).id) === true);
  await until(() => advanced.includes(q.items[1]?.key as string));
  expect(fake.state().transport).toBe("PLAYING");
  await cast.takeBack();
});

test("a next song known by its ID only reaches the speaker with its title and the format its codec asks for", async () => {
  const bare = { ...track(2), title: "", quality: { ...track(2).quality, codec: "" } };
  const q = start([track(1), bare], 0, null);
  const formats: string[] = [];
  const cast = startCast(
    { description, profile, fetch: f },
    {
      ...deps,
      known: async (tr) => (tr === bare ? track(2) : tr),
      stream: async (i) => {
        formats.push(i.format);
        return deps.stream(i);
      },
    },
    {
      onState: () => {},
      onAdvance: () => {},
      onError: (e) => {
        throw e;
      },
    },
  );
  await cast.load(q, 0, true);
  expect(formats).toEqual(["original", "original"]);
  expect(fake.state().next?.title).toBe("Tone 2");
  await cast.takeBack();
});

test("a queue of nothing to cast is the caller's job: EMPTY has no current item", () => {
  expect(EMPTY.items[EMPTY.at]).toBeUndefined();
});

test("with gapless off the speaker is not told the next track early", async () => {
  const q = start([track(1), track(2)], 0, null);
  const cast = startCast(
    { description, profile, fetch: f },
    { ...deps, gapless: false },
    {
      onState: () => {},
      onAdvance: () => {},
      onError: (e) => {
        throw e;
      },
    },
  );
  await cast.load(q, 0, true);
  await until(() => fake.state().transport === "PLAYING");
  expect(fake.state().track?.uri).toContain(track(1).id);
  expect(fake.state().next).toBeFalsy();
  await cast.takeBack();
});

test("a transcode (levelled, MUSIC-4) seeks by a new URL from there, and the view counts from the track's start", async () => {
  const q = start([track(1), track(2)], 0, null);
  const views: CastState[] = [];
  const cast = startCast(
    { description, profile, fetch: f },
    {
      ...deps,
      stream: async (i: { trackId: string }) =>
        ({ ...((await deps.stream(i)) as object), format: "flac", seek: "offset" }) as never,
    },
    {
      onState: (v) => views.push(v),
      onAdvance: () => {},
      onError: (e) => {
        throw e;
      },
    },
  );
  // Resuming on the speaker at 1 s: the server starts the stream there, no Seek into a pipe.
  const before = fake.calls.length;
  await cast.load(q, 1000, true);
  await until(() => fake.state().transport === "PLAYING");
  expect(fake.state().track?.uri).toEndWith(`${track(1).id}.flac?t=1`);
  expect(fake.calls.slice(before).some((c) => c.action === "Seek")).toBe(false);
  await until(() => views.some((v) => v.positionMs >= 1000 && v.durationMs === 3000));
  await cast.pause();
  await cast.seek(2000);
  expect(fake.state().track?.uri).toEndWith("?t=2");
  // Paused stays paused.
  expect(fake.state().transport).not.toBe("PLAYING");
  expect(fake.state().next?.uri).toContain(track(2).id);
  const back = await cast.takeBack();
  expect(back.positionMs).toBeGreaterThanOrEqual(2000);
});

// Emulator check of the fb0f74f7 APK, 5 Dec 2026: the queue's last track, resumed on the speaker as a transcode from
// 2:22, ended; the app then showed it paused at 2:22 (the stream's start), and Play replayed its last 1:37.
test("a transcode resumed mid-track that ends the queue is back at its start: Play starts it from 0", async () => {
  const q = start([track(1)], 0, null);
  const views: CastState[] = [];
  const cast = startCast(
    { description, profile, fetch: f },
    {
      ...deps,
      stream: async (i: { trackId: string }) =>
        ({ ...((await deps.stream(i)) as object), format: "flac", seek: "offset" }) as never,
    },
    {
      onState: (v) => views.push(v),
      onAdvance: () => {},
      onError: (e) => {
        throw e;
      },
    },
  );
  await cast.load(q, 1000, true);
  await until(() => fake.state().transport === "PLAYING");
  await until(() => fake.state().transport === "STOPPED", 4000);
  await until(() => views.at(-1)?.playing === false);
  expect(views.at(-1)?.positionMs).toBe(0);
  expect(views.at(-1)?.durationMs).toBe(3000);
  await cast.play();
  await until(() => fake.state().transport === "PLAYING");
  expect(fake.state().track?.uri).toEndWith(`${track(1).id}.flac`);
  const back = await cast.takeBack();
  expect(back.positionMs).toBeLessThan(1000);
});

test("seeking a transcode on a speaker without gapless reloads the same track, never the next one", async () => {
  const q = start([track(1), track(2)], 0, null);
  const advanced: string[] = [];
  const cast = startCast(
    { description, profile, fetch: f },
    {
      ...deps,
      gapless: false,
      stream: async (i: { trackId: string }) =>
        ({ ...((await deps.stream(i)) as object), format: "flac", seek: "offset" }) as never,
    },
    {
      onState: () => {},
      onAdvance: (k) => advanced.push(k),
      onError: (e) => {
        throw e;
      },
    },
  );
  await cast.load(q, 0, true);
  await until(() => fake.state().transport === "PLAYING");
  await Bun.sleep(100);
  await cast.seek(1500);
  await Bun.sleep(200);
  expect(fake.state().track?.uri).toEndWith(`${track(1).id}.flac?t=1.5`);
  expect(advanced).toEqual([]);
  await cast.takeBack();
});

test("a burst of next taps hands the speaker only the newest track (staging 29 Nov: five loads at once ran out the transcodes)", async () => {
  const q = start([track(1), track(2), track(3), track(4)], 0, null);
  const cast = startCast({ description, profile, fetch: f }, deps, {
    onState: () => {},
    onAdvance: () => {},
    onError: (e) => {
      throw e;
    },
  });
  await cast.load(q, 0, true);
  await until(() => fake.state().transport === "PLAYING");
  const before = fake.calls.length;
  asked.length = 0;
  // What the player's effect does on every tap: a load per new current item, a follow per queue change.
  await Promise.all([1, 2, 3].flatMap((at) => [cast.load({ ...q, at }, 0, true), cast.follow({ ...q, at })]));
  const sets = fake.calls.slice(before).filter((c) => c.action === "SetAVTransportURI");
  expect(sets.length).toBe(1);
  expect(fake.state().track?.uri).toContain(track(4).id);
  // The newest track and its next (none: track 4 is the last): one cast URL, not one per tap.
  expect(asked).toEqual([track(4).id]);
  await cast.takeBack();
});

test("state reads that fail for a while (a Sonos answered GetPositionInfo after 5 s while TRANSITIONING) do not end the cast", async () => {
  let down = false;
  const flaky: Fetch = async (url, init) => {
    if (down && String(init?.headers?.SOAPACTION ?? "").includes("#GetPositionInfo")) throw new Error("timed out");
    return f(url, init);
  };
  const q = start([track(1), track(2)], 0, null);
  const errors: Error[] = [];
  const cast = startCast(
    { description, profile, fetch: flaky },
    { ...deps, lostAfterMs: 400 },
    { onState: () => {}, onAdvance: () => {}, onError: (e) => errors.push(e) },
  );
  await cast.load(q, 0, true);
  await until(() => fake.state().transport === "PLAYING");
  // A short outage: several failed reads in a row, then answers again.
  down = true;
  await Bun.sleep(250);
  down = false;
  await Bun.sleep(150);
  expect(errors).toEqual([]);
  expect(fake.state().transport).toBe("PLAYING");
  // Gone for good: told once, after `lostAfterMs`.
  down = true;
  await until(() => errors.length > 0);
  await Bun.sleep(200);
  expect(errors.length).toBe(1);
  down = false;
  await cast.takeBack();
});

test("a load queued behind a pause uses its own queue, even when a follow replaced the queue before it ran", async () => {
  const q = start([track(1), track(2), track(3), track(4)], 0, null);
  const cast = startCast({ description, profile, fetch: f }, deps, {
    onState: () => {},
    onAdvance: () => {},
    onError: (e) => {
      throw e;
    },
  });
  await cast.load(q, 0, true);
  // Tap track 3, then remove track 1 before that load ran: index 2 of the new queue is track 4.
  const tapped = { ...q, at: 2 };
  const shifted = { ...tapped, items: tapped.items.slice(1), at: 1 };
  await Promise.all([cast.pause(), cast.load(tapped, 0, true), cast.follow(shifted)]);
  expect(fake.state().track?.uri).toContain(track(3).id);
  expect(fake.state().next?.uri).toContain(track(4).id);
  await cast.takeBack();
});

test("without gapless, the track loaded at a track's end comes from the queue as it was then", async () => {
  // Pause waits at a gate: the end-of-track load queues behind it, and the queue changes before it runs.
  let gate: Promise<void> | null = null;
  let open = () => {};
  const gated: Fetch = async (url, init) => {
    if (gate && String(init?.headers?.SOAPACTION ?? "").includes("#Pause")) await gate;
    return f(url, init);
  };
  const q = start([track(1), track(2), track(3)], 0, null);
  const advanced: string[] = [];
  const errors: Error[] = [];
  const cast = startCast(
    { description, profile, fetch: gated },
    { ...deps, gapless: false },
    { onState: () => {}, onAdvance: (k) => advanced.push(k), onError: (e) => errors.push(e) },
  );
  await cast.load(q, 0, true);
  await until(() => fake.state().transport === "PLAYING" && fake.state().positionMs >= 2500);
  gate = new Promise((r) => {
    open = r;
  });
  const paused = cast.pause().catch(() => {});
  await until(() => fake.state().transport === "STOPPED");
  await Bun.sleep(150);
  // Track 1 leaves the queue: index 1 is now track 3.
  const followed = cast.follow({ ...q, items: q.items.slice(1), at: 0 });
  open();
  await Promise.all([paused, followed]);
  await until(() => advanced.length > 0);
  expect(fake.state().track?.uri).toContain(track(2).id);
  expect(advanced).toEqual([q.items[1]?.key as string]);
  expect(errors).toEqual([]);
  await cast.takeBack();
});

test("taking back from a speaker that is gone drops the queued taps instead of timing out on each", async () => {
  let dead = false;
  const sent: string[] = [];
  const dying: Fetch = async (url, init) => {
    if (!dead) return f(url, init);
    sent.push(
      String(init?.headers?.SOAPACTION ?? "")
        .split("#")[1]
        ?.replace('"', "") ?? "",
    );
    await Bun.sleep(300);
    throw new Error("timed out");
  };
  const q = start([track(1), track(2)], 0, null);
  const cast = startCast({ description, profile, fetch: dying }, deps, {
    onState: () => {},
    onAdvance: () => {},
    onError: () => {},
  });
  await cast.load(q, 0, true);
  await until(() => fake.state().transport === "PLAYING");
  dead = true;
  const taps = [cast.pause(), cast.play(), cast.pause(), cast.play(), cast.pause()].map((p) => p.catch(() => {}));
  await Bun.sleep(20);
  const t0 = Date.now();
  await cast.takeBack();
  // The pause already running finishes (one timeout), then read and Stop: none of the queued taps is sent.
  expect(sent.filter((a) => a === "Pause" || a === "Play")).toEqual(["Pause"]);
  expect(Date.now() - t0).toBeLessThan(1500);
  await Promise.all(taps);
});

test("a load still running when a newer one arrives hands over no next of its own (one cast URL, one SetNext)", async () => {
  // The first SetAVTransportURI of the burst waits at a gate, so the newer load arrives while it runs.
  let gate: Promise<void> | null = null;
  let open = () => {};
  let held = false;
  const gated: Fetch = async (url, init) => {
    if (gate && String(init?.headers?.SOAPACTION ?? "").includes("#SetAVTransportURI")) {
      held = true;
      const g = gate;
      gate = null;
      await g;
    }
    return f(url, init);
  };
  const q = start([track(1), track(2), track(3), track(4)], 0, null);
  const cast = startCast({ description, profile, fetch: gated }, deps, {
    onState: () => {},
    onAdvance: () => {},
    onError: (e) => {
      throw e;
    },
  });
  await cast.load(q, 0, true);
  await until(() => fake.state().transport === "PLAYING");
  gate = new Promise((r) => {
    open = r;
  });
  const before = fake.calls.length;
  asked.length = 0;
  const first = cast.load({ ...q, at: 1 }, 0, true);
  await until(() => held);
  const newer = cast.load({ ...q, at: 2 }, 0, true);
  open();
  await Promise.all([first, newer]);
  // Track 2 (the superseded load), then track 3 and its next, track 4: no extra stream for the old job's next.
  expect(asked).toEqual([track(2).id, track(3).id, track(4).id]);
  expect(fake.calls.slice(before).filter((c) => c.action === "SetNextAVTransportURI").length).toBe(1);
  expect(fake.state().next?.uri).toContain(track(4).id);
  await cast.takeBack();
});

test("switching speakers takes the old one out of reach before its Stop, and a failed new one hands back where it was", async () => {
  const seen: (string | null)[] = [];
  type Back = { itemKey: string | null; positionMs: number; playing: boolean };
  const ref: { current: { name: string; takeBack(): Promise<Back> } | null } = { current: null };
  const speaker = (name: string) => ({
    name,
    // What a queue change during the take-back finds: it must not be the speaker being stopped.
    takeBack: async () => {
      seen.push(ref.current?.name ?? null);
      return { itemKey: `${name}-item`, positionMs: 4200, playing: true };
    },
  });
  ref.current = speaker("kitchen");
  const moved = await switchSpeaker(ref, async () => speaker("lounge"));
  expect(moved !== "superseded" && moved.session?.name).toBe("lounge");
  expect(seen).toEqual([null]);
  expect(ref.current?.name).toBe("lounge");
  // The new speaker's load throws: the old one is stopped, nothing points at it, and its place comes back for the phone.
  expect(
    await switchSpeaker(ref, async () => {
      throw new Error("load failed");
    }),
  ).toEqual({ session: null, back: { itemKey: "lounge-item", positionMs: 4200, playing: true } });
  expect(seen).toEqual([null, null]);
  expect(ref.current).toBeNull();
});

test("two quick switches (tap A, then B) leave exactly one speaker in reach; the other is taken back", async () => {
  const stopped: string[] = [];
  type Back = { itemKey: string; positionMs: number; playing: boolean };
  const ref: { current: { name: string; takeBack(): Promise<Back> } | null } = { current: null };
  let release = () => {};
  const slow = new Promise<void>((r) => {
    release = r;
  });
  const speaker = (name: string, wait?: Promise<void>) => ({
    name,
    takeBack: async () => {
      if (wait) await wait;
      stopped.push(name);
      return { itemKey: `${name}-item`, positionMs: 1000, playing: true };
    },
  });
  // X is still stopping when B is tapped: B waits for that same take-back, A gives up without opening.
  ref.current = speaker("x", slow);
  const opened: string[] = [];
  const toA = switchSpeaker(ref, async () => {
    opened.push("a");
    return speaker("a");
  });
  const toB = switchSpeaker(ref, async () => {
    opened.push("b");
    return speaker("b");
  });
  release();
  expect(await toA).toBe("superseded");
  const b = await toB;
  expect(b !== "superseded" && b.back?.itemKey).toBe("x-item");
  expect(opened).toEqual(["b"]);
  expect(ref.current?.name).toBe("b");
  expect(stopped).toEqual(["x"]);

  // A is opening (slow load) when C is tapped, and A's load ends last: A is taken back, C keeps the cast.
  let loadA = () => {};
  const aLoaded = new Promise<void>((r) => {
    loadA = r;
  });
  stopped.length = 0;
  const toA2 = switchSpeaker(ref, async () => {
    await aLoaded;
    return speaker("a");
  });
  await Bun.sleep(0);
  const toC = switchSpeaker(ref, async () => speaker("c"));
  const c = await toC;
  loadA();
  expect(await toA2).toBe("superseded");
  expect(c !== "superseded" && c.session?.name).toBe("c");
  expect(ref.current?.name).toBe("c");
  expect(stopped).toEqual(["b", "a"]);

  // The older switch fails after the newer one succeeded: the newer speaker stays, nothing is handed back.
  const toBroken = switchSpeaker(ref, async () => {
    await Bun.sleep(30);
    throw new Error("load failed");
  });
  await Bun.sleep(0);
  const toD = await switchSpeaker(ref, async () => speaker("d"));
  expect(await toBroken).toBe("superseded");
  expect(toD !== "superseded" && toD.session?.name).toBe("d");
  expect(ref.current?.name).toBe("d");
});

test("taking back to this device races a speaker switch: the newest tap wins, and no speaker plays out of reach", async () => {
  type Back = { itemKey: string; positionMs: number; playing: boolean };
  type Speaker = { name: string; playing: boolean; takeBack(): Promise<Back> };
  const ref: { current: Speaker | null } = { current: null };
  const speaker = (name: string, wait?: Promise<void>): Speaker => {
    const s: Speaker = {
      name,
      playing: true,
      takeBack: async () => {
        if (wait) await wait;
        s.playing = false;
        return { itemKey: `${name}-item`, positionMs: 1000, playing: true };
      },
    };
    return s;
  };
  const toPhone = () => switchSpeaker(ref, async () => null);

  // Take-back first, Y tapped while X stops: Y wins, the phone gets nothing to resume.
  let release = () => {};
  const x = speaker(
    "x",
    new Promise<void>((r) => {
      release = r;
    }),
  );
  ref.current = x;
  const back = toPhone();
  let y: Speaker | null = null;
  const toY = switchSpeaker(ref, async () => {
    y = speaker("y");
    return y;
  });
  release();
  expect(await back).toBe("superseded");
  const yr = await toY;
  expect(yr !== "superseded" && yr.session?.name).toBe("y");
  expect(ref.current?.name).toBe("y");
  expect([x.playing, (y as Speaker | null)?.playing]).toEqual([false, true]);

  // Y is opening (slow load) when take-back is tapped: Y is stopped once it opens, the phone resumes where X was.
  let loadZ = () => {};
  const zLoaded = new Promise<void>((r) => {
    loadZ = r;
  });
  let z: Speaker | null = null;
  const toZ = switchSpeaker(ref, async () => {
    await zLoaded;
    z = speaker("z");
    return z;
  });
  await Bun.sleep(0);
  const home = toPhone();
  loadZ();
  expect(await toZ).toBe("superseded");
  expect(await home).toEqual({ session: null, back: { itemKey: "y-item", positionMs: 1000, playing: true } });
  expect(ref.current).toBeNull();
  expect([(y as Speaker | null)?.playing, (z as Speaker | null)?.playing]).toEqual([false, false]);

  // Take-back from the phone (no speaker yet): it only ends the cast, with no place to resume.
  expect(await toPhone()).toEqual({ session: null, back: null });
});

test("a seek superseded while it reloads a transcode hands over no next of its own", async () => {
  // The first reload's SetAVTransportURI waits at a gate, so the newer seek arrives while it runs.
  let gate: Promise<void> | null = null;
  let open = () => {};
  let held = false;
  const gated: Fetch = async (url, init) => {
    if (gate && String(init?.headers?.SOAPACTION ?? "").includes("#SetAVTransportURI")) {
      held = true;
      const g = gate;
      gate = null;
      await g;
    }
    return f(url, init);
  };
  const q = start([track(1), track(2)], 0, null);
  const cast = startCast(
    { description, profile, fetch: gated },
    {
      ...deps,
      stream: async (i: { trackId: string }) =>
        ({ ...((await deps.stream(i)) as object), format: "flac", seek: "offset" }) as never,
    },
    {
      onState: () => {},
      onAdvance: () => {},
      onError: (e) => {
        throw e;
      },
    },
  );
  await cast.load(q, 0, true);
  await until(() => fake.state().transport === "PLAYING");
  gate = new Promise((r) => {
    open = r;
  });
  const before = fake.calls.length;
  asked.length = 0;
  const first = cast.seek(1000);
  await until(() => held);
  const newer = cast.seek(2000);
  open();
  await Promise.all([first, newer]);
  expect(fake.state().track?.uri).toEndWith("?t=2");
  // Only the newest seek asks for the next track's cast URL and hands it over.
  expect(asked).toEqual([track(2).id]);
  expect(fake.calls.slice(before).filter((c) => c.action === "SetNextAVTransportURI").length).toBe(1);
  await cast.takeBack();
});

test("a speaker failing as a switch leaves it does not take back the new one; the live one's failure does", async () => {
  type Speaker = { name: string; takeBack(): Promise<null> };
  const ref: { current: Speaker | null } = { current: null };
  const tookBack: string[] = [];
  const speaker = (name: string): Speaker & { fail(): void } => {
    const s: Speaker & { fail(): void } = {
      name,
      takeBack: async () => null,
      fail: ownFailure(
        ref,
        () => s,
        () => tookBack.push(name),
      ),
    };
    return s;
  };
  const a = speaker("a");
  ref.current = a;
  let open = () => {};
  const opened = new Promise<void>((r) => {
    open = r;
  });
  const b = speaker("b");
  const toB = switchSpeaker(ref, async () => {
    await opened;
    return b;
  });
  // A reports its failure while B is still opening: the switch to B must go on.
  a.fail();
  open();
  const r = await toB;
  expect(r !== "superseded" && r.session?.name).toBe("b");
  a.fail();
  expect(tookBack).toEqual([]);
  b.fail();
  expect(tookBack).toEqual(["b"]);
});

test("tap: pause, play, seek and a track change are shown by a quick read, not the next slow poll", async () => {
  const q = start([track(1), track(2)], 0, null);
  // A poll every 10 s: only the confirming reads can show the taps this quickly.
  const cast = startCast(
    { description, profile, fetch: f },
    { ...deps, pollMs: 10_000 },
    {
      onState: () => {},
      onAdvance: () => {},
      onError: (e) => {
        throw e;
      },
    },
  );
  await cast.load(q, 0, true);
  await until(() => fake.state().transport === "PLAYING");
  let t0 = Date.now();
  expect(await cast.tap("other", { playing: false }, cast.pause())).toBe("shown");
  expect(Date.now() - t0).toBeLessThan(1500);
  expect(fake.state().transport).toBe("PAUSED_PLAYBACK");
  t0 = Date.now();
  expect(await cast.tap("other", { playing: true }, cast.play())).toBe("shown");
  expect(Date.now() - t0).toBeLessThan(1500);
  expect(await cast.tap("other", { positionMs: 1500 }, cast.seek(1500))).toBe("shown");
  const q2 = { ...q, at: 1 };
  expect(await cast.tap("track", { itemKey: q2.items[1]?.key as string, playing: true }, cast.load(q2, 0, true))).toBe(
    "shown",
  );
  await cast.takeBack();
});

test("tap: a refused command fails at once; one the speaker never shows fails after the window", async () => {
  const q = start([track(1), track(2)], 0, null);
  const cast = startCast(
    { description, profile, fetch: f },
    { ...deps, confirmMs: 400 },
    { onState: () => {}, onAdvance: () => {}, onError: () => {} },
  );
  await cast.load(q, 0, true);
  let t0 = Date.now();
  expect(await cast.tap("other", { playing: false }, Promise.reject(new Error("701")))).toBe("failed");
  expect(Date.now() - t0).toBeLessThan(100);
  t0 = Date.now();
  expect(await cast.tap("other", { itemKey: "not-on-the-speaker" }, Promise.resolve())).toBe("failed");
  expect(Date.now() - t0).toBeGreaterThanOrEqual(400);
  expect(Date.now() - t0).toBeLessThan(2000);
  await cast.takeBack();
});

test("tap: a newer wait replaces the older one, and taking back drops it, neither as a failure", async () => {
  const q = start([track(1), track(2)], 0, null);
  const cast = startCast({ description, profile, fetch: f }, deps, {
    onState: () => {},
    onAdvance: () => {},
    onError: () => {},
  });
  await cast.load(q, 0, true);
  const first = cast.tap("track", { itemKey: "never" }, Promise.resolve());
  const second = cast.tap("track", { itemKey: "never either" }, Promise.resolve());
  expect(await first).toBe("replaced");
  await cast.takeBack();
  expect(await second).toBe("dropped");
});

test("three quick next taps on a speaker land three tracks on: the speaker never pulls the queue back meanwhile", async () => {
  const q = start([track(1), track(2), track(3), track(4), track(5)], 0, null);
  const advanced: string[] = [];
  const cast = startCast({ description, profile, fetch: f }, deps, {
    onState: () => {},
    onAdvance: (k) => advanced.push(k),
    onError: (e) => {
      throw e;
    },
  });
  await cast.load(q, 0, true);
  await until(() => fake.state().transport === "PLAYING");
  advanced.length = 0;
  // The player's effect per tap: a load of the new current item, its settle replacing the one before.
  const waits = [1, 2, 3].map(async (at, i) => {
    await Bun.sleep(i * 15);
    const qa = { ...q, at };
    return cast.tap("track", { itemKey: qa.items[at]?.key as string, playing: true }, cast.load(qa, 0, true));
  });
  // An earlier tap the speaker already showed counts as shown; one overtaken by the next is replaced. The last shows.
  expect((await Promise.all(waits)).at(-1)).toBe("shown");
  expect(fake.state().track?.uri).toContain(track(4).id);
  // A read showing an older track mid-burst is no "moved on by itself" (that would put the queue back).
  expect(advanced).toEqual([]);
  await cast.takeBack();
});

// A levelled cast is a transcode (no byte ranges). The real Sonos Move loses such a stream while paused and on Play
// starts the NEXT track (5 Dec 2026, apps/music/e2e/cast-real.ts resume10s); the fake does the same.
const pipe = await startFakeRenderer({
  profile: "sonos",
  trackMs: 60_000,
  lostWhilePaused: (u) => u.includes(".pipe"),
});
afterAll(() => pipe.stop());
const pipeLan = { description: await describeDevice(pipe.location, { fetch: f }), profile, fetch: f };
const pipeDeps = {
  ...deps,
  stream: async (i: { trackId: string }) =>
    ({
      ...((await deps.stream(i)) as object),
      format: "flac",
      seek: "offset",
      durationMs: 60_000,
      absoluteUrl: `http://127.0.0.1:9/${i.trackId}.pipe.flac`,
    }) as never,
};
const quiet = { onState: () => {}, onAdvance: () => {}, onError: () => {} };

test("bug 2: pause, then play on a transcode resumes the same track where it was, not the next one", async () => {
  const q = start([track(1), track(2)], 0, null);
  const cast = startCast(pipeLan, pipeDeps, quiet);
  await cast.load(q, 20_000, true);
  await until(() => pipe.state().transport === "PLAYING");
  await cast.pause();
  await Bun.sleep(300);
  await cast.play();
  await until(() => pipe.state().transport === "PLAYING");
  expect(pipe.state().track?.uri).toContain(track(1).id);
  // Started again by a new URL from where it was paused (±1 s).
  expect(pipe.state().track?.uri).toContain("t=20");
  // The next track is handed over again for gapless.
  expect(pipe.state().next?.uri).toContain(track(2).id);
  await cast.takeBack();
});

test("bug 3: a paused hand-over to a speaker stays paused at the same place (original and transcode)", async () => {
  const q = start([track(1), track(2)], 0, null);
  const a = startCast(
    { description, profile, fetch: f },
    {
      ...deps,
      stream: async (i: { trackId: string }) =>
        ({ ...((await deps.stream(i)) as object), durationMs: 60_000 }) as never,
    },
    quiet,
  );
  const key = q.items[0]?.key as string;
  expect(await a.tap("track", { itemKey: key, playing: false, positionMs: 2000 }, a.load(q, 2000, false))).toBe(
    "shown",
  );
  expect(fake.state().transport).toBe("STOPPED");
  // A Sonos keeps no Seek while STOPPED (real Sonos Move): the place waits here, and Play starts the track there.
  expect(await a.tap("other", { playing: true }, a.play())).toBe("shown");
  expect(Math.abs(fake.state().positionMs - 2000)).toBeLessThan(1000);
  await a.tap("other", { playing: false }, a.pause());
  const back = await a.takeBack();
  expect(back).toMatchObject({ itemKey: q.items[0]?.key, playing: false });
  expect(Math.abs(back.positionMs - 2000)).toBeLessThan(1000);

  const b = startCast(pipeLan, pipeDeps, quiet);
  await b.load(q, 20_000, false);
  expect(pipe.state().transport).toBe("STOPPED");
  const there = await b.takeBack();
  expect(there).toMatchObject({ itemKey: q.items[0]?.key, playing: false });
  expect(Math.abs(there.positionMs - 20_000)).toBeLessThan(1000);
});

test("bug 1: play on a speaker that transitions first shows play → spinner → pause, nothing in between", async () => {
  const slow = await startFakeRenderer({ profile: "sonos", trackMs: 60_000, slowStartMs: 700 });
  const lan = { description: await describeDevice(slow.location, { fetch: f }), profile, fetch: f };
  const q = start([track(1), track(2)], 0, null);
  const glyphs: string[] = [];
  const cast = startCast(
    lan,
    { ...deps, pollMs: 50 },
    {
      ...quiet,
      onState: (s) => {
        const g = s.pending ? "spinner" : s.playing ? "pause" : "play";
        if (glyphs.at(-1) !== g) glyphs.push(g);
      },
    },
  );
  expect(await cast.tap("track", { itemKey: q.items[0]?.key as string, playing: false }, cast.load(q, 0, false))).toBe(
    "shown",
  );
  glyphs.length = 0;
  glyphs.push("play");
  expect(await cast.tap("other", { playing: true }, cast.play())).toBe("shown");
  await Bun.sleep(300);
  expect(slow.history).toContain("TRANSITIONING");
  expect(glyphs).toEqual(["play", "spinner", "pause"]);
  await cast.takeBack();
  await slow.stop();
});

for (const kind of ["original", "transcode"] as const)
  for (const playing of [true, false])
    test(`hand-over phone → speaker → phone, ${playing ? "playing" : "paused"}, ${kind}: same item, place ±1 s, state`, async () => {
      const [r, lan, d] =
        kind === "original"
          ? [
              fake,
              { description, profile, fetch: f },
              {
                ...deps,
                stream: async (i: { trackId: string }) =>
                  ({ ...((await deps.stream(i)) as object), durationMs: 60_000 }) as never,
              },
            ]
          : [pipe, pipeLan, pipeDeps];
      const q = start([track(1), track(2)], 0, null);
      const key = q.items[0]?.key as string;
      const from = { itemKey: key, positionMs: 20_000, playing };
      const states: CastState[] = [];
      const cast = startCast(lan, d, { ...quiet, onState: (s) => states.push(s) }, from);
      // The player's switch: the load is a tap waiting for the speaker to show the item in the state it had here.
      expect(await cast.tap("track", { ...from }, cast.load(q, from.positionMs, playing))).toBe("shown");
      expect(r.state().transport).toBe(playing ? "PLAYING" : "STOPPED");
      expect(r.state().track?.uri).toContain(track(1).id);
      const s = cast.state();
      expect([s.itemKey, s.playing, s.pending]).toEqual([key, playing, null]);
      expect(Math.abs(s.positionMs - 20_000)).toBeLessThan(1000);
      // Never shown as playing on the way when it was paused here.
      if (!playing) expect(states.some((x) => x.playing)).toBe(false);
      const back = await cast.takeBack();
      expect([back.itemKey, back.playing]).toEqual([key, playing]);
      expect(Math.abs(back.positionMs - 20_000)).toBeLessThan(1000);
    });

test("MUSIC-29: a switch whose server gives no cast URL fails before the playing speaker is left, with the server's error", async () => {
  const lan = { description, profile, fetch: f };
  const q = start([track(1), track(2)], 0, null);
  const key = q.items[0]?.key as string;
  const ref: { current: ReturnType<typeof startCast> | null } = { current: startCast(lan, deps, quiet) };
  await ref.current?.load(q, 0, true);
  await until(() => ref.current?.state().playing === true);
  const down = new Error("network");
  const noServer = { ...deps, stream: () => Promise.reject(down) };
  // The player's castTo: the cast URL first, the switch only once the server gave it.
  const tap = askFirst(lan, noServer, track(1)).then(() => switchSpeaker(ref, async () => null));
  expect(await tap.catch((e) => e)).toBe(down);
  expect(ref.current).not.toBeNull();
  expect(fake.state().transport).toBe("PLAYING");
  expect(ref.current?.state()).toMatchObject({ itemKey: key, playing: true, pending: null });

  // A server that answers: its answer goes to the new session's first load, not asked for again.
  asked.length = 0;
  const ready = await askFirst(lan, deps, track(1));
  expect(asked).toEqual([track(1).id]);
  const moved = await switchSpeaker(ref, async () => {
    const s = startCast(lan, { ...ready, gapless: false }, quiet);
    await s.load(q, 0, true);
    return s;
  });
  expect(asked).toEqual([track(1).id]);
  expect(moved !== "superseded" && moved.session).toBeTruthy();
  await ref.current?.takeBack();
});

test("MUSIC-29: a track change whose cast URL the server refuses fails with the server's error, the speaker's state shown again", async () => {
  const q = start([track(1), track(2)], 0, null);
  const down = new Error("network");
  let serverUp = true;
  const failed: unknown[] = [];
  const cast = startCast(
    { description, profile, fetch: f },
    { ...deps, gapless: false, stream: (i) => (serverUp ? deps.stream(i) : Promise.reject(down)) },
    { ...quiet, onFailed: (e) => failed.push(e) },
  );
  const key = q.items[0]?.key as string;
  expect(await cast.tap("track", { itemKey: key, playing: true }, cast.load(q, 0, true))).toBe("shown");
  serverUp = false;
  const q2 = { ...q, at: 1 };
  expect(await cast.tap("track", { itemKey: q2.items[1]?.key as string }, cast.load(q2, 0, true))).toBe("failed");
  expect(failed).toEqual([down]);
  expect(cast.state()).toMatchObject({ itemKey: key, playing: true, pending: null });
  expect(fake.state().track?.uri).toContain(track(1).id);
  await cast.takeBack();
});

test("spinner: a hand-over to a speaker that takes 1.5 s to start shows spinner, then pause, nothing in between", async () => {
  const slow = await startFakeRenderer({ profile: "sonos", trackMs: 60_000, slowStartMs: 1500 });
  const lan = { description: await describeDevice(slow.location, { fetch: f }), profile, fetch: f };
  const q = start([track(1), track(2)], 0, null);
  const from = { itemKey: q.items[0]?.key as string, positionMs: 0, playing: true };
  // What the play button shows: the player's `buffering` is a waiting tap, `playing` what the speaker confirmed.
  const glyph = (s: CastState) => playGlyph({ buffering: s.pending !== null, playing: s.playing });
  const glyphs = [glyph(handOverCast(from, Date.now()))];
  const cast = startCast(
    lan,
    { ...deps, pollMs: 50 },
    {
      ...quiet,
      onState: (s) => {
        if (glyphs.at(-1) !== glyph(s)) glyphs.push(glyph(s));
      },
    },
    from,
  );
  const t0 = Date.now();
  const shown = cast.tap("track", { ...from }, cast.load(q, 0, true));
  expect(cast.state()).toMatchObject({ pending: { kind: "track" }, playing: true });
  await Bun.sleep(700);
  expect(slow.state().transport).toBe("TRANSITIONING");
  expect(glyph(cast.state())).toBe("spinner");
  expect(await shown).toBe("shown");
  expect(Date.now() - t0).toBeGreaterThanOrEqual(1400);
  expect(glyphs).toEqual(["spinner", "pause"]);
  await cast.takeBack();
  await slow.stop();
});

test("a restarted app reattaches to the speaker playing its queue: the speaker's state, no command sent", async () => {
  const l = { description, profile, fetch: f };
  const q = start([track(1), track(2), track(3)], 0, null);
  const k = q.items[1]?.key as string;
  // What the app left before it restarted: the speaker on the queue's second item, 1 s in, playing.
  const raw = createRenderer(description, { fetch: f, profile });
  await raw.load(await metaFor(l, deps, k, track(2), 2), { play: true, positionMs: 1000 });
  await until(() => fake.state().transport === "PLAYING");
  const mark = fake.calls.length;
  const advanced: string[] = [];
  const cast = startCast(l, deps, {
    onState: () => {},
    onAdvance: (x) => advanced.push(x),
    onError: (e) => {
      throw e;
    },
  });
  expect(await cast.reattach(q)).toBe(k);
  expect(cast.state()).toMatchObject({ playing: true, itemKey: k, pending: null });
  expect(cast.state().positionMs).toBeGreaterThanOrEqual(900);
  // Read only: no play, load or stop (the next track may be handed over for gapless).
  const sent = fake.calls.slice(mark).map((c) => c.action);
  expect(sent.filter((a) => !/^Get|SetNextAVTransportURI/.test(a))).toEqual([]);
  // The controls drive the speaker.
  expect(await cast.tap("other", { playing: false }, cast.pause())).toBe("shown");
  expect(fake.state().transport).toBe("PAUSED_PLAYBACK");

  // A paused speaker comes back paused.
  const again = startCast(l, deps, { onState: () => {}, onAdvance: () => {}, onError: () => {} });
  expect(await again.reattach(q)).toBe(k);
  expect(again.state()).toMatchObject({ playing: false, itemKey: k, pending: null });
  expect(fake.state().transport).toBe("PAUSED_PLAYBACK");
  await again.takeBack();
  await cast.takeBack();
});

test("reattach leaves a speaker alone that plays something not in this queue", async () => {
  const l = { description, profile, fetch: f };
  const other = start([track(4)], 0, null);
  const raw = createRenderer(description, { fetch: f, profile });
  await raw.load(await metaFor(l, deps, other.items[0]?.key as string, track(4), 1), { play: true, positionMs: 0 });
  await until(() => fake.state().transport === "PLAYING");
  const mark = fake.calls.length;
  const cast = startCast(l, deps, { onState: () => {}, onAdvance: () => {}, onError: () => {} });
  expect(await cast.reattach(start([track(1)], 0, null))).toBeNull();
  expect(fake.calls.slice(mark).every((c) => c.action.startsWith("Get"))).toBe(true);
  expect(fake.state().transport).toBe("PLAYING");
  await raw.stop();
});

test("reattach to a transcode handed over from 60 s counts its place from there", async () => {
  const l = { description, profile, fetch: f };
  const tdeps = {
    ...deps,
    stream: async (i: { trackId: string }) => ({ ...((await deps.stream(i)) as object), seek: "offset" }) as never,
  };
  const q = start([track(1)], 0, null);
  const k = q.items[0]?.key as string;
  const raw = createRenderer(description, { fetch: f, profile });
  const m = await metaFor(l, tdeps, k, track(1), 1);
  await raw.load(startAt(m, 60_000).meta, { play: true, positionMs: 0 });
  await until(() => fake.state().transport === "PLAYING");
  const cast = startCast(l, tdeps, { onState: () => {}, onAdvance: () => {}, onError: () => {} });
  expect(await cast.reattach(q)).toBe(k);
  expect(cast.state().positionMs).toBeGreaterThanOrEqual(60_000);
  expect(cast.state().positionMs).toBeLessThan(62_000);
  await cast.takeBack();
});

/** A launch's reattach against the fake renderer: no rooms unless given, the speaker found on the network. */
const launch = (q: ReturnType<typeof start<Track>>, o: Partial<Parameters<typeof reattachCast>[0]> = {}) => {
  const l = { description, profile, fetch: f };
  return reattachCast({
    rooms: [],
    profileId: "pr_me",
    deviceId: "dv_me",
    find: async () => {},
    lanOf: (id) => (id === description.udn ? l : undefined),
    lans: () => [l],
    open: (x) => startCast(x, deps, { onState: () => {}, onAdvance: () => {}, onError: () => {} }),
    queue: () => q,
    newer: () => null,
    ...o,
  });
};
const playing = async (q: ReturnType<typeof start<Track>>, at: number) => {
  const raw = createRenderer(description, { fetch: f, profile });
  const k = q.items[at]?.key as string;
  await raw.load(await metaFor({ description, profile, fetch: f }, deps, k, track(at + 1), at + 1), { play: true });
  await until(() => fake.state().transport === "PLAYING");
  return { raw, k };
};
const mineRoom = {
  rendererId: description.udn,
  controllerDeviceId: "dv_me",
  startedBy: { id: "us_me", profileId: "pr_me", name: "Me" },
};

test("launch race: the person picked the same speaker while the reattach read it: nothing is stopped", async () => {
  const q = start([track(1), track(2)], 0, null);
  await playing(q, 0);
  const mark = fake.calls.length;
  // The switch to the same speaker is still on its way (no session in `current` yet) when the read answers.
  let picked = false;
  const r = await launch(q, {
    rooms: [mineRoom],
    open: (x) => {
      picked = true;
      return startCast(x, deps, { onState: () => {}, onAdvance: () => {}, onError: () => {} });
    },
    newer: () => (picked ? { rendererId: description.udn } : null),
  });
  expect(r).toBeNull();
  expect(fake.calls.slice(mark).map((c) => c.action)).not.toContain("Stop");
  expect(fake.state().transport).toBe("PLAYING");
});

test("launch race: a take-back to this device meanwhile stops the reattached speaker", async () => {
  const q = start([track(1)], 0, null);
  await playing(q, 0);
  let back = false;
  const r = await launch(q, {
    rooms: [mineRoom],
    open: (x) => {
      back = true;
      return startCast(x, deps, { onState: () => {}, onAdvance: () => {}, onError: () => {} });
    },
    newer: () => (back ? { rendererId: null } : null),
  });
  expect(r).toBeNull();
  expect(fake.state().transport).toBe("STOPPED");
});

test("launch after the room expired: the speaker found playing this queue is reattached, nothing sent", async () => {
  const q = start([track(1), track(2)], 0, null);
  const { k } = await playing(q, 1);
  const mark = fake.calls.length;
  const r = await launch(q);
  expect(r?.itemKey).toBe(k);
  expect(r?.session.state()).toMatchObject({ playing: true, itemKey: k, pending: null });
  expect(fake.calls.slice(mark).filter((c) => !/^Get|SetNextAVTransportURI/.test(c.action))).toEqual([]);
  await r?.session.takeBack();
});

test("launch after the room expired: a speaker another controller reports, or playing another queue, is left alone", async () => {
  const q = start([track(1)], 0, null);
  const { raw } = await playing(q, 0);
  const theirs = { ...mineRoom, controllerDeviceId: "dv_other" };
  expect(await launch(q, { rooms: [theirs] })).toBeNull();
  expect(await launch(start([track(1)], 0, null))).toBeNull();
  expect(fake.state().transport).toBe("PLAYING");
  await raw.stop();
});

/** A tap on the fake speaker, as `castTo` makes it, from a phone that shows `from`. */
const pick = (
  q: ReturnType<typeof start<Track>>,
  from: { itemKey: string | null; positionMs: number; playing: boolean },
  o: Partial<Parameters<typeof pickSpeaker>[0]> = {},
) =>
  pickSpeaker({
    ref: { current: null as CastSession | null },
    lan: { description, profile, fetch: f },
    stream: deps.stream,
    known: deps.known,
    gapless: async () => true,
    queue: () => q,
    from: () => from,
    open: (l, d, fr) => startCast(l, d, { onState: () => {}, onAdvance: () => {}, onError: () => {} }, fr),
    live: () => true,
    begin: () => {},
    ...o,
  });

test("picking the speaker that already plays the current item keeps it as it is: playing at its place, nothing sent", async () => {
  const q = start([track(1), track(2)], 0, null);
  const { k } = await playing(q, 0);
  await Bun.sleep(1100);
  const mark = fake.calls.length;
  // The phone still shows paused at 0 (a launch whose reattach is still reading the speaker).
  const r = await pick(q, { itemKey: k, positionMs: 0, playing: false });
  if (typeof r === "string" || !r.session) throw new Error("no session");
  expect(r.session.state()).toMatchObject({ playing: true, itemKey: k, pending: null });
  expect(r.session.state().positionMs).toBeGreaterThanOrEqual(1000);
  expect(fake.calls.slice(mark).filter((c) => !/^Get|SetNextAVTransportURI/.test(c.action))).toEqual([]);
  expect(fake.state().transport).toBe("PLAYING");
  await r.session.takeBack();
});

test("picking the speaker that already plays the current item works with the server down", async () => {
  const q = start([track(1)], 0, null);
  const { k } = await playing(q, 0);
  const down = async () => {
    throw new Error("server down");
  };
  const r = await pick(q, { itemKey: k, positionMs: 0, playing: false }, { stream: down });
  if (typeof r === "string" || !r.session) throw new Error("no session");
  expect(r.session.state()).toMatchObject({ playing: true, itemKey: k });
  expect(fake.state().transport).toBe("PLAYING");
  await r.session.takeBack();
});

test("picking a speaker that holds another item hands this device's state over as before", async () => {
  const q = start([track(1), track(2)], 0, null);
  await playing(q, 1);
  const r = await pick(q, { itemKey: q.items[0]?.key ?? null, positionMs: 0, playing: false });
  if (typeof r === "string" || !r.session) throw new Error("no session");
  expect(fake.state().track?.uri).toContain(track(1).id);
  expect(fake.state().transport).not.toBe("PLAYING");
  await r.session.takeBack();
});

// A Sonos answers SetAVTransportURI only after it probed the stream, and GetPositionInfo late while it changes tracks:
// a poll begun mid-load lands after the tap's quick read already saw the new track play.
const lagging = await startFakeRenderer({ profile: "sonos", trackMs: 60_000 });
afterAll(() => lagging.stop());
const laggingFetch: Fetch = async (url, init) => {
  const action = String(init?.headers?.SOAPACTION ?? "");
  const changing = lagging.state().transport !== "PLAYING";
  const r = await f(url, init);
  if (action.includes("#SetAVTransportURI")) await Bun.sleep(150);
  if (action.includes("#GetPositionInfo") && changing) await Bun.sleep(400);
  return r;
};
const laggingLan = { description: await describeDevice(lagging.location, { fetch: f }), profile, fetch: laggingFetch };

for (const gapless of [false, true])
  test(`next on a speaker whose reads lag plays the next track, never the one after (gapless ${gapless})`, async () => {
    const q = start([track(1), track(2), track(3), track(4)], 0, null);
    const advanced: string[] = [];
    const cast = startCast(
      laggingLan,
      { ...deps, gapless },
      { onState: () => {}, onAdvance: (k) => advanced.push(k), onError: () => {} },
    );
    await cast.load(q, 0, true);
    await Bun.sleep(300);
    const before = lagging.calls.length;
    const q1 = { ...q, at: 1 };
    const key = q1.items[1]?.key as string;
    expect(await cast.tap("track", { itemKey: key, playing: true }, cast.load(q1, 0, true))).toBe("shown");
    // The stale poll's STOPPED (begun mid-load) came in meanwhile: it was taken for track 2's end and loaded track 3.
    await Bun.sleep(1000);
    const sets = lagging.calls.slice(before).filter((c) => c.action === "SetAVTransportURI");
    expect(sets.length).toBe(1);
    expect(lagging.state().track?.uri).toContain(track(2).id);
    expect(lagging.state().transport).toBe("PLAYING");
    expect(advanced).toEqual([]);
    expect(cast.state().itemKey).toBe(key);
    await cast.takeBack();
  });

test("SONOS-7: picking a speaker that does not answer says so at once; this device is never paused", async () => {
  const q = start([track(1), track(2)], 0, null);
  const k = q.items[0]?.key ?? null;
  const gone: Fetch = async () => {
    throw new Error("unreachable");
  };
  let begun = false;
  const t0 = Date.now();
  const r = await pick(
    q,
    { itemKey: k, positionMs: 54_000, playing: true },
    {
      lan: { description, profile, fetch: gone },
      begin: () => {
        begun = true;
      },
    },
  );
  expect(r).toBe("unreachable");
  expect(begun).toBe(false);
  expect(Date.now() - t0).toBeLessThan(1000);
});

test("SONOS-8: a speaker left STOPPED on the current item by a take-back is cast fresh from this device's place", async () => {
  const q = start([track(1), track(2)], 0, null);
  const k = q.items[0]?.key ?? null;
  const first = await pick(q, { itemKey: k, positionMs: 0, playing: true });
  if (typeof first === "string" || !first.session) throw new Error("no session");
  await until(() => fake.state().transport === "PLAYING");
  await first.session.takeBack();
  expect(fake.state().transport).toBe("STOPPED");
  // The phone played on in the same track; the speaker still holds its URI, stopped.
  const r = await pick(q, { itemKey: k, positionMs: 2000, playing: true });
  if (typeof r === "string" || !r.session) throw new Error("no session");
  await until(() => fake.state().transport === "PLAYING");
  expect(fake.state().positionMs).toBeGreaterThanOrEqual(1900);
  await r.session.takeBack();
});

test("SONOS-8: this device playing wins over a speaker paused on the same item", async () => {
  const q = start([track(1), track(2)], 0, null);
  const { raw, k } = await playing(q, 0);
  await raw.pause();
  const r = await pick(q, { itemKey: k, positionMs: 2000, playing: true });
  if (typeof r === "string" || !r.session) throw new Error("no session");
  await until(() => fake.state().transport === "PLAYING");
  expect(fake.state().positionMs).toBeGreaterThanOrEqual(1900);
  await r.session.takeBack();
});

test("SONOS-9: a speaker out of reach stays the cast: no Stop, told once, back when it answers; a take-back guesses its place", async () => {
  let down = false;
  const sent: string[] = [];
  const flaky: Fetch = async (url, init) => {
    const action = String(init?.headers?.SOAPACTION ?? "");
    if (down) throw new Error("no network");
    sent.push(action.split("#")[1]?.replace('"', "") ?? "");
    return f(url, init);
  };
  const slow = await startFakeRenderer({ profile: "sonos", trackMs: 60_000 });
  const l = { description: await describeDevice(slow.location, { fetch: f }), profile, fetch: flaky };
  const q = start([track(1), track(2)], 0, null);
  const told: string[] = [];
  const cast = startCast(
    l,
    { ...deps, lostAfterMs: 200 },
    { onState: () => {}, onAdvance: () => {}, onError: () => told.push("lost"), onBack: () => told.push("back") },
  );
  await cast.load(q, 0, true);
  await until(() => slow.state().transport === "PLAYING");
  down = true;
  await until(() => told.includes("lost"));
  await Bun.sleep(300);
  expect(told).toEqual(["lost"]);
  down = false;
  await until(() => told.includes("back"));
  expect(sent).not.toContain("Stop");
  expect(slow.state().transport).toBe("PLAYING");
  // Out of reach again for a second: the take-back carries on from where the speaker would be now.
  const seen = cast.state().positionMs;
  down = true;
  await Bun.sleep(1000);
  const back = await cast.takeBack();
  expect(back.playing).toBe(true);
  expect(back.positionMs).toBeGreaterThanOrEqual(seen + 800);
  down = false;
  await slow.stop();
});

test("SONOS-5: turning gapless off while casting takes the next track back at once; on hands it over again", async () => {
  const q = start([track(1), track(2)], 0, null);
  const cast = startCast({ description, profile, fetch: f }, deps, {
    onState: () => {},
    onAdvance: () => {},
    onError: () => {},
  });
  await cast.load(q, 0, true);
  await until(() => !!fake.state().next);
  await cast.setGapless(false);
  expect(fake.state().next).toBeFalsy();
  // A seek's reload of a transcode or a track's end does not hand it over again either (queueNext checks it).
  await cast.follow(q);
  expect(fake.state().next).toBeFalsy();
  await cast.setGapless(true);
  expect(fake.state().next?.uri).toContain(track(2).id);
  await cast.takeBack();
});

test("SONOS-6: what the speaker gets, not the file", () => {
  const hi = { codec: "flac", lossless: true, bitDepth: 24, sampleRate: 192000, bitrateKbps: null, channels: 2 };
  expect(castQuality(hi, { format: "flac", sampleRate: 48000 })).toMatchObject({
    codec: "flac",
    bitDepth: 24,
    sampleRate: 48000,
  });
  expect(castQuality(hi, { format: "aac", sampleRate: 48000 })).toMatchObject({
    codec: "aac",
    lossless: false,
    bitDepth: null,
  });
  expect(castQuality(hi, { format: "original", sampleRate: 192000 })).toEqual(hi);
});

test("SONOS-11: on the server's LAN address the speaker gets a LAN URL; a public address keeps the public URL", () => {
  const s = {
    url: "/s/tok/c/r/p/tr_x/0g-221.flac",
    absoluteUrl: "https://music.example.org/s/tok/c/r/p/tr_x/0g-221.flac",
    artUrl: "https://music.example.org/s/art/al_x.jpg",
  } as Parameters<typeof onLan>[0];
  expect(onLan(s, "http://192.168.1.140:18097")).toMatchObject({
    absoluteUrl: "http://192.168.1.140:18097/s/tok/c/r/p/tr_x/0g-221.flac",
    artUrl: "http://192.168.1.140:18097/s/art/al_x.jpg",
  });
  expect(onLan(s, "https://music.example.org")).toBe(s);
  expect(onLan(s, "")).toBe(s);
});

test("a sleep timer at the end of the track: the speaker gets no next one, stops there and says so", async () => {
  const q = start([track(1), track(2)], 0, null);
  let asleep = false;
  let stopped = 0;
  const advanced: string[] = [];
  const cast = startCast({ description, profile, fetch: f }, deps, {
    onState: () => {},
    onAdvance: (k) => advanced.push(k),
    onError: (e) => {
      throw e;
    },
    stopsHere: () => asleep,
    onStopped: () => stopped++,
  });
  await cast.load(q, 2000, true);
  expect(fake.state().next?.uri).toContain(track(2).id);
  // Set while the next track was handed over already: it is taken back.
  asleep = true;
  await cast.follow(q);
  expect(fake.state().next).toBeFalsy();
  await until(() => stopped > 0);
  expect(advanced).toEqual([]);
  expect(fake.state().transport).toBe("STOPPED");
  // Taken off again: the next track goes over as before.
  asleep = false;
  await cast.follow(q);
  expect(fake.state().next?.uri).toContain(track(2).id);
  await cast.takeBack();
  expect(stopped).toBe(1);
});

test("the person signs out while casting: the speaker stops, unless it plays something else by now", async () => {
  const q = start([track(1), track(2)], 0, null);
  const quiet = {
    onState: () => {},
    onAdvance: () => {},
    onError: (e: Error) => {
      throw e;
    },
  };
  const mine = startCast({ description, profile, fetch: f }, deps, quiet);
  await mine.load(q, 0, true);
  await mine.leave();
  expect(fake.state().transport).toBe("STOPPED");

  await mine.load(q, 0, true);
  // Someone else's phone takes the speaker.
  const theirs = startCast({ description, profile, fetch: f }, deps, quiet);
  await theirs.load(start([track(3)], 0, null), 0, true);
  await mine.leave();
  expect(fake.state().transport).toBe("PLAYING");
  expect(fake.state().track?.uri).toContain(track(3).id);
  await theirs.takeBack();
});
