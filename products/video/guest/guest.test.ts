// Guest playback end to end below HTTP: real core.share links and real video.playback sessions on a Postgres schema,
// with an injected clock and a fake catalogue. Covers the W4.5 acceptance: expired and revoked links are refused and
// stop a playing guest, a single-use link plays once, no session token in any URL, no play state for a guest.
import { afterAll, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Version } from "@catodi/files";
import { type Me, person } from "@catodi/identity";
import { createJobs, job, jobState } from "@catodi/jobs";
import { createLogger, Problem, problemResponse } from "@catodi/kernel";
import { createEvents, event } from "@catodi/kernel/events";
import type { DeviceProfile } from "@catodi/playback-decision";
import { createLinks, createShare, shareKey, shareLink } from "@catodi/share";
import { testDb } from "@catodi/testdb";
import { Hono } from "hono";
import type { Catalog, Viewer } from "../catalog/index.ts";
import { createPlayback, mountMedia, noReports } from "../playback/index.ts";
import { playbackExtract, playbackSession } from "../playback/schema.ts";
import { createGuest, PER_MINUTE } from "./guest.ts";

const db = await testDb({ person, shareLink, playbackSession, playbackExtract, job, jobState, event });
const tmp = mkdtempSync(join(tmpdir(), "catodi-guest-"));
afterAll(async () => {
  await db.drop();
  rmSync(tmp, { recursive: true, force: true });
});

let clock = Date.parse("2026-11-24T20:00:00Z");
const now = () => clock;
const log = createLogger("error", () => {});
const events = createEvents({ db, log, now });
const jobs = createJobs({ db, events, log, kinds: new Map([["transcode.live", {}]]), now });
const media = join(tmp, "media");
mkdirSync(media);
writeFileSync(join(media, "film.mp4"), Buffer.alloc(64, 1));

const ANN = "us_01kav9ft00b9d5mpjtb9d5mpja";
const IT = "it_aaaaaaaaaaaaaaaa";
const CP = "cp_aaaaaaaaaaaaaaaa";
const version: Version = {
  id: "mf_aaaaaaaaaaaaaaaa",
  libraryId: "lb_01kav9ft00b9d5mpjtb9d5mpjt",
  itemId: IT,
  path: "film.mp4",
  folder: null,
  size: 64,
  container: "mp4",
  durationMs: 600_000,
  bitrateKbps: 4000,
  edition: null,
  streams: [],
  missingSince: null,
  addedAt: "2026-11-24T10:00:00Z",
};
const copy = { id: CP, itemId: IT, edition: null, audioLanguage: "de", subtitleLanguages: [], versions: [version] };
let visible = true;
const catalog = {
  viewer: async (me: Me) => ({ personId: me.person.id }) as Viewer,
  copies: async () => (visible ? [copy] : []),
  items: async () => [
    {
      item: { id: IT, kind: "movie", titleId: "ti_aaaaaaaaaaaaaaaa", season: null, number: null, overview: null },
      titleName: "Der Film",
      poster: null,
    },
  ],
  title: async () => ({ year: 2001, overview: "Ein Film.", poster: null, backdrop: null }),
} as unknown as Pick<Catalog, "viewer" | "copies" | "items" | "title">;

const progress: string[] = [];
const share = createShare(shareKey(tmp), now);
const playback = createPlayback({
  db,
  events,
  jobs,
  audit: { record: async () => {} },
  catalog: { copies: catalog.copies as never },
  library: async () => ({ paths: [media] }),
  version: async (id) => (id === version.id ? version : undefined),
  probeOf: async () => ({ path: "", probed: true, error: null }),
  workers: async () => [],
  state: {
    defaults: async () => {
      throw new Error("a guest has no profile");
    },
    progress: async (profileId) => void progress.push(profileId),
    remember: async (profileId) => void progress.push(profileId),
    markers: async () => [],
  },
  reports: noReports,
  share,
  cache: join(tmp, "cache"),
  cacheLimit: () => 1e9,
  decide: () => ({ mode: "direct-play", versionId: version.id, reasons: [] }),
  log,
  now,
});
const links = createLinks({
  db,
  events,
  audit: { record: async () => {} },
  access: {
    get: async () => ({
      role: "viewer",
      flags: { request: false, autoApprove: false, download: false, manageCollections: false },
      libraries: null,
      disabled: false,
    }),
  },
  key: shareKey(tmp),
  publicUrl: () => "",
  now,
});
const guest = createGuest({
  links,
  playback,
  catalog,
  viewerOf: async (personId) => ({ personId }) as Viewer,
  now,
});
links.useTarget({
  describe: async (who, i) => (i.itemId && i.copyId ? guest.copy(who, i.itemId, i.copyId) : undefined),
  playable: async (personId, l) => !!(l.itemId && l.copyId && (await guest.copy(personId, l.itemId, l.copyId))),
});
const media$ = new Hono();
media$.onError((err) => problemResponse(err));
mountMedia(media$, share, () => playback);

const profile: DeviceProfile = {
  platform: "web",
  containers: ["mp4"],
  hls: { native: false, mse: true, fmp4: true },
  video: [],
  audio: [],
  webvtt: true,
  ass: false,
  network: "unknown",
} as unknown as DeviceProfile;
const hb = { positionMs: 1000, paused: false, buffering: false, events: [] };
const ann = { person: { id: ANN }, profile: null } as unknown as Me;
const tokenOf = (url: string) => url.split("/g/")[1] ?? "";
const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return "ok";
  } catch (e) {
    return e instanceof Problem ? e.def.code : String(e);
  }
};

await db.db.insert(person).values({ id: ANN, name: "Ann", language: "de", createdAt: new Date(clock) });
beforeEach(() => {
  visible = true;
  progress.length = 0;
  clock += 60_000; // a fresh throttle minute per test
});

test("a guest sees the copy, plays it with capability URLs capped at the link's expiry, and writes no play state", async () => {
  const l = await links.create(ann, { itemId: IT, copyId: CP, days: 1 }, ANN);
  const token = tokenOf(l.url);
  const view = await guest.view(token);
  expect(view).toMatchObject({ name: "Der Film", year: 2001, lang: "de", durationMs: 600_000, sharedBy: "Ann" });
  const s = await guest.start(token, { deviceProfile: profile }, "Guest · Firefox");
  expect(JSON.stringify([l, view, s])).not.toContain("ctk_");
  expect(s.url).toMatch(/^\/s\/[0-9a-z]+\.[A-Za-z0-9_-]{22}\/v\/ps_/);
  expect((await media$.request(s.url)).status).toBe(200);
  expect((await guest.heartbeat(token, s.id, hb)).stop).toBeNull();
  await guest.end(token, s.id);
  expect(progress).toEqual([]);
  const [row] = await db.db.select().from(playbackSession);
  expect(row).toMatchObject({ personId: ANN, personName: "Guest of Ann", profileId: null, deviceId: l.id });
  // The URL's own expiry is the link's, not the day grid's 24-48 h.
  const [, , t = "", ...rest] = s.url.split("/");
  clock = Date.parse(l.expiresAt);
  expect(share.verify(t, rest.join("/"))).toBe("expired");
  await db.db.delete(playbackSession);
});

test("a single-use link plays once; its session goes on, a second start is refused", async () => {
  const l = await links.create(ann, { itemId: IT, copyId: CP, singleUse: true }, ANN);
  const token = tokenOf(l.url);
  const s = await guest.start(token, { deviceProfile: profile }, "Guest");
  expect(await code(guest.start(token, { deviceProfile: profile }, "Guest"))).toBe("share.used");
  expect(await code(guest.view(token))).toBe("share.used");
  expect((await guest.heartbeat(token, s.id, hb)).stop).toBeNull();
  expect((await guest.switchTracks(token, s.id, { subtitle: null, positionMs: 2000 })).id).toBe(s.id);
});

test("revoking stops a playing guest at the next heartbeat; the file URL closes with it", async () => {
  const l = await links.create(ann, { itemId: IT, copyId: CP }, ANN);
  const token = tokenOf(l.url);
  const s = await guest.start(token, { deviceProfile: profile }, "Guest");
  await links.revoke(ANN, false, l.id, ANN);
  expect(await guest.heartbeat(token, s.id, hb)).toEqual({ stop: "revoked" });
  expect((await media$.request(s.url)).status).toBe(410);
  expect(await code(guest.view(token))).toBe("share.not-found");
  expect(await code(guest.start(token, { deviceProfile: profile }, "Guest"))).toBe("share.not-found");
});

test("an expired link is refused and stops its session; the sharer losing the copy counts as revoked", async () => {
  const l = await links.create(ann, { itemId: IT, copyId: CP, days: 1 }, ANN);
  const token = tokenOf(l.url);
  const s = await guest.start(token, { deviceProfile: profile }, "Guest");
  clock = Date.parse(l.expiresAt);
  expect(await guest.heartbeat(token, s.id, hb)).toEqual({ stop: "expired" });
  expect(await code(guest.view(token))).toBe("share.expired");
  clock += 60_000;
  const l2 = await links.create(ann, { itemId: IT, copyId: CP }, ANN);
  const s2 = await guest.start(tokenOf(l2.url), { deviceProfile: profile }, "Guest");
  visible = false;
  expect(await guest.heartbeat(tokenOf(l2.url), s2.id, hb)).toEqual({ stop: "revoked" });
});

test("one link cannot steer another link's session; 60 calls a minute per link", async () => {
  const a = tokenOf((await links.create(ann, { itemId: IT, copyId: CP }, ANN)).url);
  const b = tokenOf((await links.create(ann, { itemId: IT, copyId: CP }, ANN)).url);
  const s = await guest.start(a, { deviceProfile: profile }, "Guest");
  expect(await code(guest.heartbeat(b, s.id, hb))).toBe("playback.session-not-found");
  expect(await code(guest.end(b, s.id))).toBe("playback.session-not-found");
  for (let i = 1; i < PER_MINUTE; i++) await guest.view(a); // the start was the first call
  expect(await code(guest.view(a))).toBe("share.slow-down");
  expect(await code(guest.view(b))).toBe("ok");
  // Random tokens are refused before the count: a thousand of them cannot reset a real link's.
  for (let i = 0; i < 1001; i++) expect(await code(guest.view(`sh_${i}.forged`))).toBe("share.not-found");
  expect(await code(guest.view(a))).toBe("share.slow-down");
  clock += 60_000;
  expect(await code(guest.view(a))).toBe("ok");
});
