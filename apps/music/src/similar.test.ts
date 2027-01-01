import { expect, test } from "bun:test";
import { addSimilar, type Context, clearUpcoming, contextItems, playNext, type Queue, start } from "./queue.ts";
import { AGAIN_MS, keepPlaying, type Seed, similarSeed } from "./similar.ts";
import type { Sleep } from "./sleep.ts";

const tr = (...ids: string[]) => ids.map((id) => ({ id }));
const album: Context = { kind: "album", id: "al_1", title: "Album" };
const at = (ctx: Context | null, n: number, ...ids: string[]) => start(tr(...ids), n, ctx);

test("asked for from the last song but one, by what played", () => {
  const songs = ["tr_a", "tr_b", "tr_c", "tr_d"];
  expect(similarSeed(at(album, 1, ...songs), null)).toBeNull();
  expect(similarSeed(at(album, 2, ...songs), null)).toEqual({ kind: "album", id: "al_1" });
  expect(similarSeed(at({ kind: "artist", id: "ar_1", title: "" }, 3, ...songs), null)).toEqual({
    kind: "artist",
    id: "ar_1",
  });
  // A playlist, a mix, liked songs, a single song: what plays last.
  expect(similarSeed(at({ kind: "playlist", id: "ls_1", title: "" }, 2, ...songs), null)).toEqual({
    kind: "track",
    id: "tr_d",
  });
  expect(similarSeed(at(null, 0, "tr_a"), null)).toEqual({ kind: "track", id: "tr_a" });
  // A song queued behind the album's last one plays last.
  expect(similarSeed(playNext(at(album, 3, ...songs), tr("tr_x")), null)).toEqual({ kind: "track", id: "tr_x" });
  // The next batch follows the album still, not the similar songs themselves.
  const more = addSimilar(at(album, 3, ...songs), contextItems(tr("tr_x", "tr_y")));
  expect(similarSeed({ ...more, at: 4 }, null)).toEqual({ kind: "album", id: "al_1" });
  // A radio goes on from its own seed.
  expect(similarSeed(at({ kind: "radio", id: "ge_1", title: "" }, 3, ...songs), null)).toEqual({
    kind: "genre",
    id: "ge_1",
  });
});

test("not with repeat, around a podcast, with a sleep timer for the track or album, or with an empty queue", () => {
  const q = at(album, 1, "tr_a", "tr_b");
  expect(similarSeed(q, null)).not.toBeNull();
  expect(similarSeed({ ...q, repeat: "all" }, null)).toBeNull();
  expect(similarSeed({ ...q, repeat: "one" }, null)).toBeNull();
  expect(similarSeed(q, { kind: "track" })).toBeNull();
  expect(similarSeed(q, { kind: "album", albumId: "al_1" })).toBeNull();
  expect(similarSeed(q, { kind: "time", endsAt: 1 })).not.toBeNull();
  expect(similarSeed(at(null, 0, "ep_1"), null)).toBeNull();
  expect(similarSeed(at(null, 0, "ep_1", "tr_a"), null)).toBeNull();
  expect(similarSeed(at(null, 0, "tr_a", "ep_1"), null)).toBeNull();
  expect(similarSeed(at(null, 0), null)).toBeNull();
});

/** A device playing an album's last song; `radio` answers what the test puts there. */
function device(q: Queue<{ id: string }> = at(album, 1, "tr_a", "tr_b")) {
  const d = {
    q,
    sleep: null as Sleep | null,
    plays: true,
    on: true,
    clock: 0,
    seeds: [] as Seed[],
    radio: async () => tr("tr_x", "tr_y"),
    ids: () => d.q.items.map((i) => i.track.id.slice(3)).join(""),
  };
  const keep = keepPlaying<{ id: string }>({
    queue: () => d.q,
    sleep: () => d.sleep,
    plays: () => d.plays,
    on: async () => d.on,
    radio: (seed) => {
      d.seeds.push(seed);
      return d.radio();
    },
    add: (items) => {
      d.q = addSimilar(d.q, items);
    },
    unreachable: (e) => e === "offline",
    now: () => d.clock,
  });
  return Object.assign(d, { keep });
}

test("similar songs are added once, and again as they get used up", async () => {
  const d = device();
  await Promise.all([d.keep.tick(), d.keep.tick(), d.keep.tick()]);
  expect(d.ids()).toBe("abxy");
  expect(d.seeds).toEqual([{ kind: "album", id: "al_1" }]);
  await d.keep.tick();
  expect(d.seeds.length).toBe(1);
  d.q = { ...d.q, at: 2 };
  d.radio = async () => tr("tr_a", "tr_z"); // a played already
  await d.keep.tick();
  expect(d.ids()).toBe("abxyz");
});

test("a device that does not play adds nothing, nor one that stopped before the answer", async () => {
  const d = device();
  d.plays = false;
  await d.keep.tick();
  expect(d.seeds).toEqual([]);
  d.plays = true;
  const asked = d.keep.tick();
  d.plays = false; // paused, or another device took over
  await asked;
  expect(d.ids()).toBe("ab");
  d.plays = true;
  await d.keep.tick();
  expect(d.ids()).toBe("abxy");
});

test("the switch off: nothing, until it is on again; a radio goes on all the same", async () => {
  const d = device();
  d.on = false;
  await d.keep.tick();
  expect([d.ids(), d.seeds.length]).toEqual(["ab", 0]);
  d.on = true; // on another device: noticed a little later
  await d.keep.tick();
  expect(d.ids()).toBe("ab");
  d.clock = AGAIN_MS;
  await d.keep.tick();
  expect(d.ids()).toBe("abxy");
  const radio = device(at({ kind: "radio", id: "ar_1", title: "" }, 1, "tr_a", "tr_b"));
  radio.on = false;
  await radio.keep.tick();
  expect(radio.ids()).toBe("abxy");
});

test("out of reach: asked again later; refused or nothing similar: the queue ends, asked once", async () => {
  const d = device();
  d.radio = () => Promise.reject("offline");
  await d.keep.tick();
  await d.keep.tick();
  expect([d.ids(), d.seeds.length]).toEqual(["ab", 1]);
  d.radio = async () => [];
  d.clock += AGAIN_MS;
  await d.keep.tick();
  d.clock += 10 * AGAIN_MS;
  await d.keep.tick();
  expect([d.ids(), d.seeds.length]).toEqual(["ab", 2]);
  const gone = device();
  gone.radio = () => Promise.reject("not found");
  await gone.keep.tick();
  gone.clock += AGAIN_MS;
  await gone.keep.tick();
  expect(gone.seeds.length).toBe(1);
});

test("after a Clear the music ends, also with an answer on its way; repeat off or the switch asks anew", async () => {
  const d = device(at(album, 0, "tr_a", "tr_b"));
  const asked = d.keep.tick();
  d.q = clearUpcoming(d.q);
  d.keep.endHere();
  await asked;
  await d.keep.tick();
  expect([d.ids(), d.seeds.length]).toEqual(["a", 1]);
  d.keep.reset();
  await d.keep.tick();
  expect(d.ids()).toBe("axy");
});

test("something else started before the answer: it stays as it is, and gets its own similar songs", async () => {
  const d = device();
  const asked = d.keep.tick();
  d.q = at(null, 0, "tr_s");
  await asked;
  expect(d.ids()).toBe("s");
  await d.keep.tick();
  expect(d.seeds.at(-1)).toEqual({ kind: "track", id: "tr_s" });
  expect(d.ids()).toBe("sxy");
});
