// music.guest's rules with fakes and an injected clock (spec.md): what a guest sees, the listener cap, which tracks a
// guest may stream, the rate limit and when a sharer counts as away. The composed server: servers/music/share.test.ts.
import { expect, test } from "bun:test";
import { Problem } from "@catodi/kernel";
import type { EventRow } from "@catodi/kernel/events";
import { type LinkRow, type Links, shareErrors } from "@catodi/share";
import type { Track } from "../library/query.ts";
import { AWAY_MS, createGuest, LISTENER_TTL_MS, MAX_LISTENERS, PER_MINUTE } from "./guest.ts";

let clock = Date.parse("2026-12-05T20:00:00Z");
const link = {
  id: "sh_1",
  personId: "us_anna",
  /** Shared from Anna's grown-up profile: guests follow its queue, not her kids profile's. */
  profileId: "pr_anna",
  expiresAt: new Date(clock + 7 * 24 * 3600_000),
  createdAt: new Date(clock),
} as LinkRow;
const track = (id: string, durationMs = 180_000) =>
  ({
    id,
    title: `T ${id}`,
    albumTitle: "Album",
    artists: [{ name: "Ada" }, { name: "Bo" }],
    durationMs,
    art: null,
  }) as unknown as Track;
const item = (id: string, trackId: string) => ({ id, trackId, origin: "user" as const, index: 0 });
let shared: Awaited<ReturnType<Parameters<typeof createGuest>[0]["queue"]["shared"]>> = null;
const streamed: unknown[] = [];
let revoked = false;
const heard = new Set<(e: EventRow) => void>();
const emit = (type: string, subject: string, audience: string, data: unknown = null) => {
  for (const f of [...heard]) f({ id: 1, type, subject, audience, data, at: "" });
};
/** Which profile each `shared` read asked for. */
const asked: (string | null)[] = [];

const guest = createGuest({
  links: {
    check: async () => {
      if (revoked) throw new Problem(shareErrors.notFound);
      return { link, sharedBy: "Anna Rossi" };
    },
    // A token we made: anything but a "bad" one (the real check is its MAC).
    id: (t: string) => (t.startsWith("bad") ? null : t),
  } as unknown as Links,
  queue: {
    shared: async (_person, profileId) => {
      asked.push(profileId);
      return shared;
    },
  },
  streams: {
    guestStream: async (sharer, input, until) => {
      streamed.push({ sharer, trackId: input.trackId, until });
      return {
        url: "/s/x/t",
        expiresAt: "",
        format: "original",
        mimeType: "audio/flac",
        seek: "bytes",
        durationMs: 1,
        gainDb: null,
      };
    },
  },
  tracks: async (_v, ids) => ids.map((id) => track(id, id === "tr_short" ? 1000 : 180_000)),
  lyrics: async () => ({ plain: "la" }),
  libraries: async () => ["li_1"],
  events: {
    onEvent: (fn) => {
      heard.add(fn);
      return () => heard.delete(fn);
    },
  },
  now: () => clock,
});
const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return "ok";
  } catch (e) {
    return e instanceof Problem ? e.def.code : String(e);
  }
};
const L = (n: number) => `listener-${String(n).padStart(8, "0")}`;

test("a guest sees the sharer's first name, the track now, where it is (never past its end) and up next", async () => {
  shared = {
    current: item("q1", "tr_short"),
    next: [item("q2", "tr_b"), item("q3", "ep_podcast"), item("q4", "tr_b")],
    playing: true,
    positionMs: 5000,
    updatedAt: clock,
  };
  const v = await guest.view("tok", L(1));
  expect(v.sharedBy).toBe("Anna");
  expect(v.track).toMatchObject({ id: "tr_short", item: "q1", artist: "Ada, Bo", album: "Album" });
  expect(v.positionMs).toBe(1000);
  expect(v.playing).toBe(true);
  // An episode is not shared; the same track twice shows twice.
  expect(v.next.map((n) => n.item)).toEqual(["q2", "q4"]);
  shared = null;
  expect(await guest.view("tok", L(1))).toMatchObject({ track: null, playing: false, positionMs: 0, next: [] });
});

test("only the track now and up next stream, as the sharer with the sharer's libraries, ending with the link", async () => {
  shared = { current: item("q1", "tr_a"), next: [item("q2", "tr_b")], playing: true, positionMs: 0, updatedAt: clock };
  await guest.stream("tok", L(1), { trackId: "tr_b", format: "original" });
  expect(streamed.at(-1)).toEqual({
    sharer: { personId: "us_anna", libraries: ["li_1"] },
    trackId: "tr_b",
    until: link.expiresAt.getTime(),
  });
  expect(await code(guest.stream("tok", L(1), { trackId: "tr_other", format: "original" }))).toBe("share.not-found");
});

test("ten listeners at once; the eleventh waits until one has been quiet for the listener TTL", async () => {
  clock += 60_000;
  for (let i = 0; i < MAX_LISTENERS; i++) await guest.view("tok2", L(100 + i));
  expect(await code(guest.view("tok2", L(200)))).toBe("music.share-full");
  expect(await code(guest.view("tok2", L(100)))).toBe("ok");
  clock += LISTENER_TTL_MS + 1;
  expect(await code(guest.view("tok2", L(200)))).toBe("ok");
});

test("past the calls a minute on one link: slow down, until the next minute", async () => {
  clock = Math.ceil(clock / 60_000) * 60_000 + 120_000;
  for (let i = 0; i < PER_MINUTE; i++) await guest.view("tok3", L(1));
  expect(await code(guest.view("tok3", L(1)))).toBe("share.slow-down");
  // Random tokens are refused before the count: a thousand of them cannot reset a real link's.
  for (let i = 0; i < 1001; i++) expect(await code(guest.view(`bad${i}`, L(1)))).toBe("share.not-found");
  expect(await code(guest.view("tok3", L(1)))).toBe("share.slow-down");
  clock += 60_000;
  expect(await code(guest.view("tok3", L(1)))).toBe("ok");
});

test("a sharer is away after AWAY_MS without playing; a young link or a playing queue never is", async () => {
  const old = { createdAt: new Date(clock - AWAY_MS), profileId: "pr_anna" };
  expect(await guest.away("us_anna", { createdAt: new Date(clock - 1000), profileId: "pr_anna" })).toBe(false);
  shared = null;
  expect(await guest.away("us_anna", old)).toBe(true);
  shared = { current: null, next: [], playing: true, positionMs: 0, updatedAt: clock - 2 * AWAY_MS };
  expect(await guest.away("us_anna", old)).toBe(false);
  shared = { current: null, next: [], playing: false, positionMs: 0, updatedAt: clock - AWAY_MS + 1 };
  expect(await guest.away("us_anna", old)).toBe(false);
  shared = { ...shared, updatedAt: clock - AWAY_MS };
  expect(await guest.away("us_anna", old)).toBe(true);
});

test("live: a change of the sharer's playback or queue is pushed, nobody else's; a revoke ends and closes it", async () => {
  clock = Math.ceil(clock / 60_000) * 60_000 + 600_000;
  const r = (await guest.live("tok5", L(1))).body?.getReader();
  if (!r) throw new Error("no body");
  const dec = new TextDecoder();
  const read = async () => dec.decode((await r.read()).value);
  expect(await read()).toBe(": connected\n\n");
  emit("music-queue.changed", "us_bob", "us_bob");
  // Anna's kids profile has its own queue: its changes are not the shared one's.
  emit("music-queue.changed", "pr_annakid", "us_anna", { profile: "pr_annakid", firstProfile: false });
  emit("music-playback.changed", "pr_anna", "us_anna", { profile: "pr_anna", firstProfile: true });
  expect(await read()).toBe("event: change\ndata: {}\n\n");
  // A second stream of the same listener replaces the first.
  const again = (await guest.live("tok5", L(1))).body?.getReader();
  expect((await r.read()).done).toBe(true);
  expect(heard.size).toBe(1);
  if (!again) throw new Error("no body");
  expect(dec.decode((await again.read()).value)).toBe(": connected\n\n");
  // And a third replaces the second (the second once outlived the replace, so every other reconnect leaked).
  const third = (await guest.live("tok5", L(1))).body?.getReader();
  expect((await again.read()).done).toBe(true);
  expect(heard.size).toBe(1);
  if (!third) throw new Error("no body");
  expect(dec.decode((await third.read()).value)).toBe(": connected\n\n");
  revoked = true;
  emit("share-link.changed", "sh_1", "us_anna");
  expect(dec.decode((await third.read()).value)).toBe("event: end\ndata: {}\n\n");
  expect((await third.read()).done).toBe(true);
  expect(heard.size).toBe(0);
  expect(await code(guest.live("tok5", L(1)))).toBe("share.not-found");
  revoked = false;
  // Every read was of the sharing profile's queue.
  expect(new Set(asked)).toEqual(new Set(["pr_anna"]));
});
