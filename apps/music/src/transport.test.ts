import { expect, test } from "bun:test";
import { jumpKind, skipTarget, start } from "./queue.ts";
import {
  contextKey,
  dislikeAndSkip,
  modeOf,
  nextRepeat,
  nextSpeed,
  repeatIcon,
  skipBy,
  speedLabel,
  transport,
} from "./transport.ts";

test("repeat one shows its own icon, all and off the plain one (MUSIC-16)", () => {
  expect(repeatIcon("one")).toBe("repeatOne");
  expect(repeatIcon("all")).toBe("repeat");
  expect(repeatIcon("off")).toBe("repeat");
  expect([nextRepeat("off"), nextRepeat("all"), nextRepeat("one")]).toEqual(["all", "one", "off"]);
});

test("a podcast swaps shuffle and repeat for speed, −15 s, +30 s and the sleep timer", () => {
  expect(modeOf("tr_1")).toBe("music");
  expect(modeOf("ep_1")).toBe("podcast");
  expect(transport("music")).toEqual(["shuffle", "previous", "play", "next", "repeat"]);
  const pod = transport("podcast");
  expect(pod).toEqual(["speed", "back15", "play", "forward30", "sleep"]);
  expect(pod).not.toContain("shuffle");
  expect(pod).not.toContain("repeat");
});

test("the speed badge steps round and reads 1.2×", () => {
  expect(nextSpeed(1)).toBe(1.2);
  expect(nextSpeed(2)).toBe(0.8);
  expect(nextSpeed(0.8)).toBe(1);
  expect(nextSpeed(1.7)).toBe(1);
  expect(speedLabel(1.2)).toBe("1.2×");
});

test("−15 s and +30 s stay inside the episode", () => {
  expect(skipBy(10_000, 60_000, -15_000)).toBe(0);
  expect(skipBy(50_000, 60_000, 30_000)).toBe(60_000);
  expect(skipBy(20_000, 0, 30_000)).toBe(50_000);
});

test("the header names an album, a playlist or a podcast", () => {
  expect(contextKey("album", false)).toBe("musicPlayingFromAlbum");
  expect(contextKey("playlist", false)).toBe("musicPlayingFromPlaylist");
  expect(contextKey("mix", false)).toBe("musicPlayingFrom");
  expect(contextKey(null, true)).toBe("musicPodcast");
});

test("dislike marks and skips at once; undo unmarks and returns to the item where it is now, once", () => {
  const log: string[] = [];
  // Rows were removed above it meanwhile: the item now sits at 1, not at the 3 it was at.
  const undo = dislikeAndSkip(
    { id: "tr_1", key: "k1", positionMs: 98_000 },
    {
      mark: (id, d) => log.push(`mark ${id} ${d}`),
      next: () => log.push("next"),
      indexOf: (k) => ["k0", "k1", "k2"].indexOf(k),
      jump: (i, ms) => log.push(`jump ${i} ${ms}`),
    },
  );
  expect(log).toEqual(["mark tr_1 true", "next"]);
  undo();
  undo();
  expect(log).toEqual(["mark tr_1 true", "next", "mark tr_1 false", "jump 1 98000"]);
});

test("undo after the item left the queue (a new queue, a removed row) only takes the mark back", () => {
  const log: string[] = [];
  const undo = dislikeAndSkip(
    { id: "tr_1", key: "k1", positionMs: 98_000 },
    {
      mark: (id, d) => log.push(`mark ${id} ${d}`),
      next: () => log.push("next"),
      indexOf: (k) => ["n0", "n1", "n2", "n3"].indexOf(k),
      jump: (i, ms) => log.push(`jump ${i} ${ms}`),
    },
  );
  undo();
  expect(log).toEqual(["mark tr_1 true", "next", "mark tr_1 false"]);
});

test("disliking the last track ends the queue as a finished one; Undo brings it back where it was", () => {
  // A player reduced to what dislike touches (the Undo finds the item by its key), driven by queue.ts's skipTarget and jumpKind as player.tsx is.
  const q = start(["a", "b", "tr_last"], 2, null);
  const st = { at: q.at, positionMs: 44_000, playing: true, disliked: false };
  const undo = dislikeAndSkip(
    { id: "tr_last", key: q.items[st.at]?.key ?? "", positionMs: st.positionMs },
    {
      mark: (_, d) => {
        st.disliked = d;
      },
      next: () => {
        const n = skipTarget({ ...q, at: st.at });
        if (n === "end") Object.assign(st, { playing: false, positionMs: 0 });
        else if (n !== null) st.at = n;
      },
      indexOf: (k) => q.items.findIndex((i) => i.key === k),
      jump: (i, ms) => {
        if (jumpKind({ ...q, at: st.at }, i, ms) === "seek") Object.assign(st, { positionMs: ms, playing: true });
      },
    },
  );
  expect(st).toEqual({ at: 2, positionMs: 0, playing: false, disliked: true });
  undo();
  expect(st).toEqual({ at: 2, positionMs: 44_000, playing: true, disliked: false });
});
