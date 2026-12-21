// music.rooms on a real Postgres schema with an injected clock: renderers (report, household names, per-person
// favourite and one default, the limit, forget), presence (who plays what where, quiet refreshes, kids profiles, gone
// after 2 minutes), the take-over question (asked first; refused, accepted, withdrawn, timed out), and cast URLs
// (absolute, one track for one renderer, revoked by forgetting the renderer or deleting the person).
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Me, person } from "@catodi/identity";
import { createLogger, Problem } from "@catodi/kernel";
import { createEvents, event } from "@catodi/kernel/events";
import { createShare, shareKey } from "@catodi/share";
import { testDb } from "@catodi/testdb";
import { eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { createStreams, STREAM_TTL_MS } from "../stream/stream.ts";
import { fakeTracks, me, toneFlac, track } from "../stream/testing.ts";
import { mountCast } from "./index.ts";
import { createRooms, MAX_RENDERERS, PRESENCE_TTL_MS, PRUNE_MS, SEEN_MS } from "./rooms.ts";
import { musicRenderer, musicRendererPref } from "./schema.ts";

const db = await testDb({ person, event, musicRenderer, musicRendererPref });
const dir = mkdtempSync(join(tmpdir(), "catodi-rooms-"));
afterAll(async () => {
  rooms.stop();
  await db.drop();
  rmSync(dir, { recursive: true, force: true });
});
let clock = Date.parse("2026-11-24T20:00:00Z");
const now = () => clock;
const events = createEvents({ db, log: createLogger("error", () => {}), now });
const share = createShare(shareKey(dir), now);
const tone = (await toneFlac(1)) ?? join(dir, "none.flac");
if (!(await Bun.file(tone).exists())) await Bun.write(tone, "fLaC fake bytes");
const T1 = "tr_aaaaaaaaaaaaaaaa";
const RUDE = "tr_rrrrrrrrrrrrrrrr";
const streams = createStreams({ share, log: createLogger("error", () => {}), address: () => "10.0.0.1", now });
streams.useTracks(fakeTracks([track(T1, tone, { art: "img/al_cover" }), track(RUDE, tone, { explicit: true })]));
const ANN = "us_01kav9ft00b9d5mpjtb9d5mpja";
const BOB = "us_01kav9ft00b9d5mpjtb9d5mpjb";
for (const id of [ANN, BOB])
  await db.db
    .insert(person)
    .values({ id, name: id === ANN ? "Anna" : "Bob", language: "de", createdAt: new Date(clock) });
/** Each person's grown-up profile (their first), and a kids profile as another one of the same person. */
const owner = (m: Me) => {
  const kids = m.profile?.kidsMaxAge != null;
  const personId = m.person.id;
  return { personId, profileId: `pr_${kids ? "kid" : ""}${personId.slice(3)}`, first: !kids, name: m.person.name };
};
const pub = (m: Me) => {
  const o = owner(m);
  return { id: o.personId, profileId: o.profileId, name: o.name };
};
const recorded: string[] = [];
let publicUrl = "https://music.example.org/";
const rooms = createRooms({
  db,
  events,
  audit: { record: async (_tx, e) => void recorded.push(`${e.kind.kind} ${e.actor} ${e.subject}`) },
  streams,
  share,
  personExists: async (id) => (await db.db.select().from(person).where(eq(person.id, id))).length > 0,
  publicUrl: () => publicUrl,
  owner: async (m) => owner(m),
  now,
  takeOverMs: 1000,
});
const app = new Hono();
mountCast(
  app,
  share,
  () => rooms,
  () => streams,
);
const anna = me(ANN, { name: "Anna" });
const bob = me(BOB, { name: "Bob" });
const KITCHEN = "rincon_000e58fa4e0001400";
const TV = "4c6b5f3e-fake-4d2a-9b1e-0123456789ab";
const report = { friendlyName: "Fake renderer", model: "Fake", reachable: true, reason: null, capabilities: null };
const code = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e) => (e instanceof Problem ? e.def.code : String(e)),
  );
const types = async () => (await db.db.select().from(event)).map((e) => `${e.type} ${e.audience}`);

describe("renderers", () => {
  test("a phone reports, the household renames, each person keeps favourite and one default", async () => {
    await rooms.report(ANN, KITCHEN, { ...report, friendlyName: "Sonos Move" });
    await rooms.report(BOB, TV, { ...report, reachable: false, reason: "offline", friendlyName: "LG C1" });
    const renamed = await rooms.update(ANN, KITCHEN, { name: "Küche", room: "Kitchen", favourite: true });
    expect([renamed.name, renamed.room, renamed.favourite, renamed.lastSeenAt]).toEqual([
      "Küche",
      "Kitchen",
      true,
      new Date(clock).toISOString(),
    ]);
    // A later report keeps the household's name.
    expect((await rooms.report(BOB, KITCHEN, report)).name).toBe("Küche");
    await rooms.update(BOB, KITCHEN, { isDefault: true });
    await rooms.update(BOB, TV, { isDefault: true });
    // The offline TV shows to admins only (MCP); the apps list what is reachable now.
    expect((await rooms.list(BOB)).map((r) => r.id)).toEqual([KITCHEN]);
    const bobs = await rooms.list(BOB, true);
    expect(bobs.map((r) => [r.id, r.isDefault, r.favourite])).toEqual([
      [KITCHEN, false, false],
      [TV, true, false],
    ]);
    expect((await rooms.list(ANN))[0]).toMatchObject({ id: KITCHEN, favourite: true, isDefault: false });
    expect(bobs[1]).toMatchObject({ reachable: false, reason: "offline" });
    expect((await rooms.update(ANN, TV, { wakeMac: "aa:bb:cc:dd:ee:ff" })).wakeMac).toBe("aa:bb:cc:dd:ee:ff");
    expect(await code(rooms.update(ANN, "nope", { name: "x" }))).toBe("music.renderer-not-found");
  });

  test("reports of new renderers stop at the household's limit; known ones still update", async () => {
    await db.db.insert(musicRenderer).values(
      Array.from({ length: MAX_RENDERERS - 2 }, (_, i) => ({
        id: `filler-${i}`,
        friendlyName: "x",
        createdAt: new Date(clock),
        updatedAt: new Date(clock),
      })),
    );
    expect(await code(rooms.report(ANN, "one-too-many", report))).toBe("music.too-many-renderers");
    expect(await code(rooms.report(ANN, TV, report))).toBe("ok");
    await db.db.delete(musicRenderer).where(sql`${musicRenderer.id} like 'filler-%'`);
  });
});

describe("presence", () => {
  test("who plays what where; a refresh that changes nothing tells nobody; kids see that it plays, not what", async () => {
    const before = (await types()).length;
    await rooms.reportRooms(anna, { casts: [{ rendererId: KITCHEN, trackId: T1, playing: true, positionMs: 0 }] });
    await rooms.reportRooms(anna, { casts: [{ rendererId: KITCHEN, trackId: T1, playing: true, positionMs: 30 }] });
    expect((await types()).slice(before)).toEqual(["music-rooms.changed everyone"]);
    // The position is kept for admins' sessions (casts), not shown in rooms, and changes tell nobody.
    expect(rooms.casts()[0]).toMatchObject({ controllerDeviceId: anna.deviceId, positionMs: 30, atMs: clock });
    expect(rooms.rooms(bob)[0]).not.toHaveProperty("positionMs");
    expect(rooms.rooms(bob)).toEqual([
      expect.objectContaining({
        rendererId: KITCHEN,
        rendererName: "Küche",
        room: "Kitchen",
        startedBy: pub(anna),
        trackId: T1,
        title: "Tone aa",
        artist: "Ada Vale",
        playing: true,
      }),
    ]);
    await rooms.reportRooms(anna, { casts: [{ rendererId: KITCHEN, trackId: RUDE, playing: true, positionMs: 0 }] });
    expect(rooms.rooms(me(BOB, { kids: true }))[0]).toMatchObject({ trackId: null, title: null, playing: true });
    expect(rooms.rooms(bob)[0]?.trackId).toBe(RUDE);
    // A kids profile cannot announce an explicit track either; unknown renderers are not shown.
    await rooms.reportRooms(me(BOB, { kids: true }), {
      casts: [
        { rendererId: TV, trackId: RUDE, playing: true, positionMs: 0 },
        { rendererId: "never-reported", trackId: T1, playing: true, positionMs: 0 },
      ],
    });
    // Sorted by room, else name: "Fake renderer" before "Kitchen".
    expect(rooms.rooms(bob).map((r) => [r.rendererId, r.trackId])).toEqual([
      [TV, null],
      [KITCHEN, RUDE],
    ]);
  });

  test("a rename shows at once; what a controller no longer reports stops; quiet ones go after 2 minutes", async () => {
    await rooms.update(ANN, TV, { name: "Fernseher", room: "Wohnzimmer" });
    expect(rooms.rooms(anna).find((r) => r.rendererId === TV)?.rendererName).toBe("Fernseher");
    await rooms.reportRooms(me(BOB, { kids: true }), { casts: [] });
    expect(rooms.rooms(anna).map((r) => r.rendererId)).toEqual([KITCHEN]);
    clock += PRESENCE_TTL_MS + 1;
    await rooms.sweep();
    expect(rooms.rooms(anna)).toEqual([]);
  });
});

describe("take-over", () => {
  const play = (who = anna, trackId = T1) =>
    rooms.reportRooms(who, { casts: [{ rendererId: KITCHEN, trackId, playing: true, positionMs: 0 }] });

  test("nobody else plays there: just take it; own renderer: just take it", async () => {
    expect(await rooms.ask(bob, { rendererId: KITCHEN, choice: "replace", trackIds: [] })).toBeNull();
    await play();
    expect(await rooms.ask(anna, { rendererId: KITCHEN, choice: "replace", trackIds: [] })).toBeNull();
    expect(await code(rooms.ask(bob, { rendererId: "nope", choice: "replace", trackIds: [] }))).toBe(
      "music.renderer-not-found",
    );
  });

  test("someone else plays there: the owner is asked first; asking again is the same question; refused", async () => {
    const q = await rooms.ask(bob, { rendererId: KITCHEN, choice: "replace", trackIds: [] });
    expect(q).toMatchObject({ from: { id: BOB, name: "Bob" }, to: { id: ANN, name: "Anna" }, answer: null });
    const again = await rooms.ask(bob, { rendererId: KITCHEN, choice: "addToQueue", trackIds: [T1] });
    expect([again?.id, again?.choice]).toEqual([q?.id, "addToQueue"]);
    expect((await rooms.takeOvers(anna)).map((x) => x.id)).toEqual([q?.id as string]);
    expect((await types()).filter((t) => t.startsWith("music-take-over.asked"))).toEqual([
      `music-take-over.asked ${ANN}`,
      `music-take-over.asked ${ANN}`,
    ]);
    // Only Anna answers; Bob may only withdraw.
    expect(await code(rooms.answer(bob, q?.id as string, "accepted"))).toBe("music.take-over-forbidden");
    await rooms.answer(anna, q?.id as string, "refused");
    expect((await rooms.takeOvers(bob))[0]?.answer).toBe("refused");
    expect(await code(rooms.answer(anna, q?.id as string, "accepted"))).toBe("music.take-over-not-found");
    // Refused: Anna keeps the renderer.
    await play(bob);
    expect(rooms.rooms(anna)[0]?.startedBy.id).toBe(BOB);
  });

  test("accepted replace hands the renderer over: the old owner's reports are ignored until it goes quiet", async () => {
    await play(anna);
    const q = await rooms.ask(bob, { rendererId: KITCHEN, choice: "replace", trackIds: [] });
    await rooms.answer(anna, q?.id as string, "accepted");
    await play(bob);
    await play(anna);
    expect(rooms.rooms(anna)[0]?.startedBy.id).toBe(BOB);
    expect((await types()).filter((t) => t.startsWith("music-take-over.answered")).length).toBeGreaterThanOrEqual(4);
  });

  test("without an answer in time it counts as accepted", async () => {
    clock += PRESENCE_TTL_MS + 1;
    await rooms.sweep();
    await play(anna);
    const q = await rooms.ask(bob, { rendererId: KITCHEN, choice: "replace", trackIds: [] });
    await Bun.sleep(1200);
    expect((await rooms.takeOvers(anna)).find((x) => x.id === q?.id)?.answer).toBe("expired");
    // Answered questions stay listed a minute.
    clock += 61_000;
    expect(await rooms.takeOvers(anna)).toEqual([]);
  });
});

describe("take-over between profiles", () => {
  test("a kids profile of the same person is asked like anyone else; only the grown-up's profile hears and answers", async () => {
    clock += PRESENCE_TTL_MS + 1;
    await rooms.sweep();
    await rooms.reportRooms(anna, { casts: [{ rendererId: KITCHEN, trackId: T1, playing: true, positionMs: 0 }] });
    const kid = { ...me(ANN, { kids: true, name: "Anna" }), deviceId: "dv_01kav9ft00b9d5mpjtb9d5mpkd" } as Me;
    const before = (await db.db.select().from(event)).length;
    const q = await rooms.ask(kid, { rendererId: KITCHEN, choice: "replace", trackIds: [] });
    expect(q).toMatchObject({ from: pub(kid), to: pub(anna), answer: null });
    const [asked] = (await db.db.select().from(event)).slice(before);
    expect([asked?.audience, asked?.data]).toEqual([ANN, { profile: owner(anna).profileId, firstProfile: true }]);
    // The kids profile cannot answer for the grown-up; the grown-up's profile sees and answers it.
    expect(await code(rooms.answer(kid, q?.id as string, "accepted"))).toBe("music.take-over-forbidden");
    expect((await rooms.takeOvers(anna)).map((x) => x.id)).toContain(q?.id as string);
    await rooms.answer(anna, q?.id as string, "refused");
  });
});

describe("cast URLs", () => {
  test("absolute, with the cover, one track for one renderer; plays; another track or file is refused", async () => {
    const c = await rooms.castStream(anna, { rendererId: KITCHEN, trackId: T1, format: "original" });
    expect(c.absoluteUrl).toBe(`https://music.example.org${c.url}`);
    expect(c.url).toMatch(new RegExp(`^/s/[0-9a-z]+\\.[A-Za-z0-9_-]{22}/c/${KITCHEN}/${ANN}/${T1}/o\\.flac$`));
    expect(c.artUrl).toMatch(/^https:\/\/music\.example\.org\/s\/[^/]+\/img\/al_cover$/);
    expect(Date.parse(c.expiresAt)).toBe(clock + STREAM_TTL_MS);
    expect((await app.request(c.url)).status).toBe(200);
    expect((await app.request(c.url.replace(`/${T1}/`, `/${RUDE}/`))).status).toBe(404);
    expect((await app.request(c.url.replace(`/${KITCHEN}/`, `/${TV}/`))).status).toBe(404);
    expect((await app.request(c.url.replace(`/${ANN}/`, `/${BOB}/`))).status).toBe(404);
  });

  test("a renderer's profile limit picks a transcode, and the URL ends in what the device gets", async () => {
    const c = await rooms.castStream(anna, { rendererId: KITCHEN, trackId: T1, format: "mp3" });
    expect([c.format, c.mimeType, c.seek]).toEqual(["mp3", "audio/mpeg", "offset"]);
    expect(c.url).toEndWith("/192.mp3");
  });

  test("refused: unknown renderer or track, explicit on a kids profile, no public URL", async () => {
    expect(await code(rooms.castStream(anna, { rendererId: "nope", trackId: T1, format: "original" }))).toBe(
      "music.renderer-not-found",
    );
    expect(
      await code(rooms.castStream(anna, { rendererId: KITCHEN, trackId: "tr_zzzzzzzzzzzzzzzz", format: "original" })),
    ).toBe("music.track-not-found");
    expect(
      await code(rooms.castStream(me(ANN, { kids: true }), { rendererId: KITCHEN, trackId: RUDE, format: "original" })),
    ).toBe("music.filtered");
    publicUrl = "";
    expect(await code(rooms.castStream(anna, { rendererId: KITCHEN, trackId: T1, format: "original" }))).toBe(
      "music.no-public-url",
    );
    publicUrl = "https://music.example.org/";
  });

  test("they expire with the stream lifetime", async () => {
    const c = await rooms.castStream(anna, { rendererId: KITCHEN, trackId: T1, format: "original" });
    clock += STREAM_TTL_MS + 1;
    expect((await app.request(c.url)).status).toBe(410);
  });

  test("forgetting the renderer (admins, audited) or deleting the person ends its URLs at once", async () => {
    const c = await rooms.castStream(anna, { rendererId: KITCHEN, trackId: T1, format: "original" });
    const t = await rooms.castStream(bob, { rendererId: TV, trackId: T1, format: "original" });
    await rooms.forget(ANN, KITCHEN);
    expect(recorded).toEqual([`music-renderer.forgotten ${ANN} ${KITCHEN}`]);
    expect((await app.request(c.url)).status).toBe(404);
    // Found again by a phone: the old URL stays dead, a new one works.
    clock += 1;
    await rooms.report(ANN, KITCHEN, report);
    expect((await app.request(c.url)).status).toBe(404);
    const fresh = await rooms.castStream(anna, { rendererId: KITCHEN, trackId: T1, format: "original" });
    expect((await app.request(fresh.url)).status).toBe(200);
    expect(await code(rooms.forget(ANN, "nope"))).toBe("music.renderer-not-found");
    expect((await app.request(t.url)).status).toBe(200);
    await db.db.delete(person).where(eq(person.id, BOB));
    expect((await app.request(t.url)).status).toBe(404);
    // The person's favourites and defaults went with them.
    expect(await db.db.select().from(musicRendererPref).where(eq(musicRendererPref.personId, BOB))).toEqual([]);
  });
});

describe("reachable now, kept or pruned", () => {
  const HUE = "2f402f80-da50-11e1-9b23-001788fake01";
  const SPEAKER = "5f9ec1b3-ed59-49d2-ae1f-fake00000002";
  const ids = async () => (await rooms.list(ANN)).map((r) => r.id).sort();
  const stored = async () => (await db.db.select({ id: musicRenderer.id }).from(musicRenderer)).map((r) => r.id);

  test("only renderers found lately (or playing) are listed; used ones stay stored offline, unused ones go", async () => {
    await db.db.delete(musicRenderer);
    await rooms.report(ANN, HUE, { ...report, friendlyName: "Hue Bridge" });
    await rooms.report(ANN, SPEAKER, { ...report, friendlyName: "Speaker" });
    await rooms.update(ANN, SPEAKER, { room: "Office" });
    expect(await ids()).toEqual([HUE, SPEAKER].sort());

    // Nobody found them for a while: hidden, and the admins' list says why not.
    clock += SEEN_MS;
    expect(await ids()).toEqual([]);
    expect(await rooms.list(ANN, true)).toEqual([
      expect.objectContaining({ id: SPEAKER, reachable: false, reason: "unknown", room: "Office" }),
      expect.objectContaining({ id: HUE, reachable: false, reason: "unknown" }),
    ]);

    // A cast's controller reports every 30 s: the renderer counts as reachable while it plays.
    await rooms.reportRooms(anna, { casts: [{ rendererId: SPEAKER, trackId: T1, playing: true, positionMs: 0 }] });
    expect(await ids()).toEqual([SPEAKER]);
    await rooms.reportRooms(anna, { casts: [] });

    // A day later the never-used one is pruned; the one with a room stays, hidden, with its room.
    clock += PRUNE_MS;
    await rooms.sweep();
    expect(await stored()).toEqual([SPEAKER]);
    expect(await ids()).toEqual([]);
    const back = await rooms.report(BOB, SPEAKER, { ...report, friendlyName: "Speaker" });
    expect([back.room, back.reachable]).toEqual(["Office", true]);
    expect(await ids()).toEqual([SPEAKER]);
  });

  test("an offline renderer with a wake MAC stays listed for its wake button; a cast marks it used", async () => {
    await rooms.report(ANN, HUE, { ...report, reachable: false, reason: "offline", friendlyName: "Hue Bridge" });
    expect(await ids()).toEqual([SPEAKER]);
    await rooms.update(ANN, HUE, { wakeMac: "aa:bb:cc:dd:ee:01" });
    expect(await ids()).toContain(HUE);
    await rooms.forget(ANN, HUE);

    await rooms.report(ANN, HUE, { ...report, friendlyName: "Fresh" });
    await rooms.castStream(anna, { rendererId: HUE, trackId: T1, format: "original" });
    clock += PRUNE_MS + SEEN_MS;
    await rooms.sweep();
    expect(await stored()).toContain(HUE);
  });

  test("a renderer found once and never used is pruned only a day after it was last seen", async () => {
    await rooms.report(ANN, HUE, { ...report, friendlyName: "Seen" });
    await db.db.update(musicRenderer).set({ usedAt: null }).where(eq(musicRenderer.id, HUE));
    clock += PRUNE_MS;
    await rooms.sweep();
    expect(await stored()).toContain(HUE);
    clock += 1;
    await rooms.sweep();
    expect(await stored()).not.toContain(HUE);
  });
});
