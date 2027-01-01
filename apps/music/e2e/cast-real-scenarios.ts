// The steps run against the real speaker (cast-real.ts run), driven the way player.tsx drives a cast: every command is
// a tap that waits for the speaker (cast-state.ts). Each logs what the ▶ would show and throws on a broken expectation.
import type { Track } from "../src/api.ts";
import { startCast } from "../src/cast.ts";
import type { CastFrom, CastState, CastWant } from "../src/cast-state.ts";
import { type Queue, start } from "../src/queue.ts";
import { readRaw } from "./cast-real.ts";
import { type Ctx, log } from "./cast-real-run.ts";

const check = (ok: boolean, what: string) => {
  if (!ok) throw new Error(what);
  log("  ok:", what);
};
const near = (a: number, b: number, ms = 1000) => Math.abs(a - b) <= ms;
const glyph = (s: CastState) => (s.pending ? "spinner" : s.playing ? "pause" : "play");
const same = (a: string[], b: string[]) => a.join() === b.join();

function session(c: Ctx, from?: CastFrom) {
  const glyphs: string[] = [];
  const s = startCast(
    c.lan,
    { stream: (i) => c.api.stream(i), known: async (tr) => tr },
    {
      onState: (st) => {
        if (process.env.CAST_DEBUG)
          log("  state", st.playing, st.positionMs, st.pending?.id ?? "-", st.real?.transport);
        if (glyphs.at(-1) !== glyph(st)) glyphs.push(glyph(st));
      },
      onAdvance: (k) => log("  advanced by itself to", k),
      onError: (e) => log("  error", e.message),
      onFailed: () => log("  FAILED tap"),
    },
    from,
  );
  /** A tap as the player sends it; answers how it settled and the glyphs it showed (also 1.5 s after). */
  const tap = async (kind: "track" | "other", want: CastWant, cmd: Promise<unknown>) => {
    glyphs.length = 0;
    glyphs.push(glyph(s.state()));
    const t0 = Date.now();
    const r = await s.tap(kind, want, cmd);
    const ms = Date.now() - t0;
    await Bun.sleep(1500);
    log(`  tap ${JSON.stringify(want)}: ${r} in ${ms} ms, ${glyphs.join(" → ")}`);
    return { r, glyphs: [...glyphs] };
  };
  return { s, tap };
}

const speaker = async (c: Ctx) => {
  const r = await readRaw(c.lan.description);
  const [h = 0, m = 0, sec = 0] = r.rel.split(":").map(Number);
  return {
    state: r.state,
    track: c.tracks.findIndex((t) => r.uri.includes(t.id)),
    ms: ((h * 60 + m) * 60 + sec) * 1000,
    next: r.next,
  };
};

/** Phone → speaker as player.tsx castTo does it: the load is a tap for the item in the state it had here. */
async function handOver(c: Ctx, q: Queue<Track>, positionMs: number, playing: boolean) {
  const key = q.items[q.at]?.key as string;
  const x = session(c, { itemKey: key, positionMs, playing });
  const r = await x.tap("track", { itemKey: key, playing, positionMs }, x.s.load(q, positionMs, playing));
  return { ...x, key, r };
}

export const scenarios: Record<string, (c: Ctx) => Promise<void>> = {
  async handOverPaused(c) {
    const q = start(c.tracks, 0, null);
    const { s, r, key } = await handOver(c, q, 60_000, false);
    const sp = await speaker(c);
    check(r.r === "shown" && !r.glyphs.includes("pause"), "bug 3: a paused hand-over never shows playing");
    check(sp.state !== "PLAYING" && sp.track === 0, `the speaker holds the item without playing (${sp.state})`);
    check(near(s.state().positionMs, 60_000), `shown at 60 s (${s.state().positionMs})`);
    const back = await s.takeBack();
    check(back.itemKey === key && !back.playing && near(back.positionMs, 60_000), `back paused at ${back.positionMs}`);
    // Paused on the speaker, then play: it starts at the place it was handed over at.
    const y = await handOver(c, q, 45_000, false);
    await y.tap("other", { playing: true }, y.s.play());
    check(
      near(y.s.state().positionMs, 46_500, 2000) && (await speaker(c)).track === 0,
      `play starts at 45 s (${y.s.state().positionMs})`,
    );
    await y.s.takeBack();
  },
  async handOverPlaying(c) {
    const q = start(c.tracks, 0, null);
    const { s, r, key } = await handOver(c, q, 60_000, true);
    check(r.r === "shown" && same(r.glyphs, ["pause", "spinner", "pause"]), "playing hand-over: spinner, then pause");
    const sp = await speaker(c);
    // A transcode starts at 60 s by its URL: the speaker counts from 0 of it, the state adds the 60 s back.
    const at = s.state().positionMs;
    check(sp.state === "PLAYING" && sp.track === 0 && near(at, 61_500, 2500), `the speaker plays at ${at}`);
    await Bun.sleep(2000);
    const here = s.state().positionMs;
    const back = await s.takeBack();
    // The state is read every 2 s: the take-back's own read of the speaker may be that much further on.
    check(
      back.itemKey === key && back.playing && near(back.positionMs, here + 1000, 2000),
      `back playing at ${back.positionMs}`,
    );
  },
  async playPause(c) {
    const q = start(c.tracks, 0, null);
    const { s, tap } = await handOver(c, q, 30_000, false);
    const p = await tap("other", { playing: true }, s.play());
    check(same(p.glyphs, ["play", "spinner", "pause"]), "bug 1: play → spinner → pause");
    await Bun.sleep(3000);
    const z = await tap("other", { playing: false }, s.pause());
    check(same(z.glyphs, ["pause", "spinner", "play"]), "pause → spinner → play");
    await s.takeBack();
  },
  async resumeAfterPause(c) {
    const q = start(c.tracks, 0, null);
    const { s, tap } = await handOver(c, q, 30_000, true);
    await Bun.sleep(3000);
    await tap("other", { playing: false }, s.pause());
    const at = s.state().positionMs;
    await Bun.sleep(10_000);
    const p = await tap("other", { playing: true }, s.play());
    const sp = await speaker(c);
    check(p.r === "shown" && sp.state === "PLAYING", "resumed");
    check(sp.track === 0, `bug 2: the same track (the speaker plays track ${sp.track + 1})`);
    check(near(s.state().positionMs, at + 1500, 2000), `from where it was paused (${at} → ${s.state().positionMs})`);
    check(sp.next.includes(c.tracks[1]?.id as string), "the next track is handed over again");
    await s.takeBack();
  },
  async nextPrevSeek(c) {
    const q = start(c.tracks, 0, null);
    const { s, tap } = await handOver(c, q, 0, true);
    const q1 = { ...q, at: 1 };
    const n = await tap("track", { itemKey: q1.items[1]?.key, playing: true }, s.load(q1, 0, true));
    check(n.r === "shown" && (await speaker(c)).track === 1, "next: track 2 plays");
    const q0 = { ...q, at: 0 };
    const b = await tap("track", { itemKey: q0.items[0]?.key, playing: true }, s.load(q0, 0, true));
    check(b.r === "shown" && (await speaker(c)).track === 0, "previous: track 1 plays");
    const k = await tap("other", { positionMs: 120_000 }, s.seek(120_000));
    check(k.r === "shown" && near(s.state().positionMs, 121_500, 2500), `seek: at 120 s (${s.state().positionMs})`);
    // Paused, a seek stays paused; play then starts there.
    await tap("other", { playing: false }, s.pause());
    const k2 = await tap("other", { positionMs: 60_000 }, s.seek(60_000));
    check(k2.r === "shown" && (await speaker(c)).state !== "PLAYING", "a seek while paused stays paused");
    await tap("other", { playing: true }, s.play());
    check(near(s.state().positionMs, 61_500, 2000) && (await speaker(c)).track === 0, "play then starts there");
    await s.takeBack();
  },
  async burstOfNext(c) {
    const q = start(c.tracks, 0, null);
    const { s } = await handOver(c, q, 0, true);
    // Three quick next taps: the player's effect sends a load per tap; only the newest lands.
    const waits = [1, 2, 3].map(async (at, i) => {
      await Bun.sleep(i * 200);
      const qa = { ...q, at };
      return s.tap("track", { itemKey: qa.items[at]?.key, playing: true }, s.load(qa, 0, true));
    });
    const r = await Promise.all(waits);
    log("  burst settled", r.join(", "));
    const sp = await speaker(c);
    check(r.at(-1) === "shown" && sp.track === 3 && sp.state === "PLAYING", "3 taps = 3 tracks on");
    await s.takeBack();
  },
  async queueChange(c) {
    const q = start(c.tracks, 0, null);
    const { s } = await handOver(c, q, 0, true);
    check((await speaker(c)).next.includes(c.tracks[1]?.id as string), "next is track 2");
    // Track 2 removed from the queue: the speaker is told track 3 is next, the current one plays on.
    await s.follow({ ...q, items: q.items.filter((_, i) => i !== 1) });
    const sp = await speaker(c);
    check(sp.next.includes(c.tracks[2]?.id as string), "next follows the queue (track 3)");
    check(sp.track === 0 && sp.state === "PLAYING", "the current one plays on");
    await s.takeBack();
  },
};
