// W7.3 acceptance on the whole server: an album request goes through core.requests over CRP HTTP to a request
// service (the reference fake of protocols/request), follows its phases, and turns available once the library has
// the album. MusicBrainz is a fake fetch; the library is the in-memory sources port.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger } from "@catodi/kernel";
import { createMusicBrainz, type MusicSources, musicCatalog, tasteModule } from "@catodi/music";
import { createFakeService } from "@catodi/request/fake";
import { serveCrp } from "@catodi/request/http";
import { type Requests, requestsModule } from "@catodi/requests";
import postgres from "postgres";
import { fakeSources, track } from "../../products/music/taste/testkit.ts";
import { buildApp } from "./app.ts";

const data = mkdtempSync(join(tmpdir(), "catodi-music-rq-"));
const media = join(data, "media");
mkdirSync(join(media, "musik"), { recursive: true });
const DB = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
const schema = `musicrq_${crypto.randomUUID().replaceAll("-", "").slice(0, 10)}`;
const pg = postgres(DB, { max: 1, onnotice: () => {} });
await pg.unsafe(`CREATE SCHEMA "${schema}"`);
const lines: string[] = [];
const env = { CATODI_DATA: data, CATODI_MEDIA: media, DATABASE_URL: `${DB}?search_path=${schema}` };
const { app, booted, close } = await buildApp({ env, log: createLogger("info", (l) => void lines.push(l)) });
/** What MusicBrainz and the fake service both know (made-up albums). */
const RELEASE_GROUPS: Record<string, { artist: string; title: string; year: number }> = {
  "a1a1a1a1-0000-4000-8000-000000000004": { artist: "Cleo Marsh", title: "Paper Boats", year: 2023 },
};
const fake = createFakeService({
  kinds: ["album", "artist"],
  webhooks: false,
  search: ["album", "artist"],
  catalogue: {
    ...Object.fromEntries(
      Object.entries(RELEASE_GROUPS).map(([id, g]) => [`mbid:release-group:${id}`, { name: g.title, year: g.year }]),
    ),
    "tidal:album:100001": { name: "Northern Lights", artist: "Ada Vale", year: 2021 },
    "tidal:artist:300001": { name: "Ada Vale", year: null },
  },
});
const TOKEN = "music-service-token-000000000000000000000001";
const service = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: serveCrp({ token: TOKEN, service: fake.service }) });
afterAll(async () => {
  service.stop(true);
  await close();
  await pg.unsafe(`DROP SCHEMA "${schema}" CASCADE`);
  await pg.end();
  rmSync(data, { recursive: true, force: true });
});

// MusicBrainz knows the fake's release groups; `mbDown` makes it unreachable.
let mbDown = false;
const mbFetch = (async (input: string | URL | Request) => {
  if (mbDown) throw new TypeError("fetch failed");
  const id = new URL(String(input)).pathname.split("/").pop() ?? "";
  const g = RELEASE_GROUPS[id];
  return g
    ? Response.json({ id, title: g.title, "first-release-date": String(g.year), "artist-credit": [{ name: g.artist }] })
    : new Response(null, { status: 404 });
}) as typeof fetch;
const mb = createMusicBrainz({
  log: createLogger("error", () => {}),
  fetch: mbFetch,
  baseUrl: "http://mb.test/ws/2",
  clock: { now: Date.now, sleep: async () => {} },
});
let library = fakeSources([]);
const sources: MusicSources = new Proxy({} as MusicSources, {
  get: (_t, k) => library.sources[k as keyof MusicSources],
});
const requests = booted.handles.get(requestsModule.id) as Requests;
/** One run of core.requests' sync job, as the scheduler would start it. */
const sync = () =>
  booted.jobs.get("requests.sync")?.run?.(null, {
    id: "jb_test",
    attempt: 1,
    log: createLogger("error", () => {}),
    signal: new AbortController().signal,
    progress: () => {},
  });
(booted.handles.get(tasteModule.id) as { useSources(s: MusicSources): void }).useSources(sources);
requests.useCatalog(musicCatalog(mb, () => sources));

const call = async (path: string, init: { method?: string; token?: string; body?: unknown } = {}) => {
  const res = await app.request(path, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers: { "content-type": "application/json", ...(init.token ? { authorization: `Bearer ${init.token}` } : {}) },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await res.text();
  return { status: res.status, json: (text ? JSON.parse(text) : undefined) as Record<string, unknown> };
};
const ALBUM = "mbid:release-group:a1a1a1a1-0000-4000-8000-000000000004";

test("an album request goes to the request service, follows its phases and turns available when the album is in", async () => {
  const code = lines.join("\n").match(/\/setup#code=([0-9a-z]{8})/)?.[1] ?? "";
  const setup = await call("/api/v1/setup", {
    body: {
      code,
      name: "Anna",
      password: "a good password",
      language: "en",
      libraries: [{ name: "Musik", language: "de", paths: [join(media, "musik")] }],
      device: { name: "Phone", platform: "ios", appVersion: "0.1.0" },
    },
  });
  const token = setup.json.token as string;
  const target = await call("/api/v1/request-targets", {
    token,
    body: { name: "Music", kind: "album", language: null, url: `http://127.0.0.1:${service.port}` },
  });
  expect(target.status).toBe(201);
  const tg = target.json.id as string;
  expect(
    (await call(`/api/v1/request-targets/${tg}/secret`, { token, method: "PUT", body: { value: TOKEN } })).status,
  ).toBe(204);
  const listed = (await call("/api/v1/request-targets", { token })).json.items as Record<string, unknown>[];
  expect(listed[0]).toMatchObject({ kind: "album", config: { webhooks: false, service: { name: "Fake requests" } } });

  const search = await call(`/api/v1/requests/find?subject=${encodeURIComponent(ALBUM)}`, { token });
  expect(search.json).toMatchObject({ kind: "album", name: "Paper Boats", titleId: null });
  // The admin auto-approves: sent at once, the service holds the album.
  const rq = await call("/api/v1/requests", { token, body: { subject: ALBUM } });
  expect([rq.status, rq.json.status, rq.json.kind]).toEqual([201, "processing", "album"]);
  const { ref } = fake.item(ALBUM);

  fake.stage(ref, { kind: "downloading", pct: 30, etaS: null });
  await sync();
  expect((await call(`/api/v1/requests/${rq.json.id}`, { token })).json.phase).toMatchObject({ kind: "downloading" });
  // Finished at the backend, the files land in the library (the scan W7.1 owns; here the sources port).
  fake.finish(ref);
  library = fakeSources([
    track("pb1", { albumId: "al-paper", album: "Paper Boats", main: ["ar-cleo"], artists: ["Cleo Marsh"] }),
  ]);
  await sync();
  const done = await call(`/api/v1/requests/${rq.json.id}`, { token });
  expect([done.json.status, done.json.titleId]).toEqual(["available", "al-paper"]);
  expect((await call("/api/v1/requests", { token, body: { subject: ALBUM } })).json.code).toBe(
    "request.already-available",
  );

  // The request service's own search finds an album, and it is requested, sent and found in the library by its name,
  // all without MusicBrainz, which is down.
  mbDown = true;
  const own = await call("/api/v1/requests/search?q=northern&kind=album", { token });
  const TIDAL = "tidal:album:100001";
  const hit = { subject: TIDAL, kind: "album", name: "Northern Lights · Ada Vale", year: 2021, titleId: null };
  expect(own.json).toMatchObject({ catalogue: "target", items: [hit] });
  const rq2 = await call("/api/v1/requests", { token, body: { subject: TIDAL } });
  expect([rq2.json.status, rq2.json.name]).toEqual(["processing", "Northern Lights"]);
  fake.finish(fake.item(TIDAL).ref);
  library = fakeSources([
    track("nl1", { albumId: "al-north", album: "Northern Lights", main: ["ar-ada"], artists: ["Ada Vale"] }),
  ]);
  await sync();
  const there = await call(`/api/v1/requests/${rq2.json.id}`, { token });
  expect([there.json.status, there.json.titleId]).toEqual(["available", "al-north"]);
  // One no search found and no request named is not known.
  expect((await call("/api/v1/requests", { token, body: { subject: "tidal:album:5" } })).json.code).toBe(
    "request.not-at-target",
  );

  // An artist's new albums: switched on by the hit of the service's search, seen there, and switched off again.
  const artists = await call("/api/v1/request-targets", {
    token,
    body: { name: "Artists", kind: "artist", language: null, url: `http://127.0.0.1:${service.port}` },
  });
  await call(`/api/v1/request-targets/${artists.json.id}/secret`, { token, method: "PUT", body: { value: TOKEN } });
  const ada = async () =>
    ((await call("/api/v1/requests/search?q=ada&kind=artist", { token })).json.items as Record<string, unknown>[])[0];
  const ADA = "tidal:artist:300001";
  expect(await ada()).toMatchObject({ subject: ADA, titleId: "ar-ada", newAlbums: null });
  const on = await call("/api/v1/requests", { token, body: { subject: ADA, releases: "new" } });
  expect([on.status, on.json.status]).toEqual([201, "available"]);
  expect(await ada()).toMatchObject({ newAlbums: { request: on.json.id, pending: false, canStop: true } });
  const off = await call(`/api/v1/requests/${on.json.id}/cancel`, { token, method: "POST" });
  expect(off.json.status).toBe("cancelled");
  expect(await ada()).toMatchObject({ newAlbums: null });

  // Neither answers and nothing is cached: "unreachable", not an empty "nothing found"; back up, the same search
  // asks again (the failure was not kept).
  service.stop(true);
  const q = "/api/v1/requests/search?q=paper%20boats&kind=album";
  expect((await call(q, { token })).json).toEqual({ items: [], catalogue: "unreachable" });
  mbDown = false;
  expect((await call(q, { token })).json.catalogue).toBe("ok");
});
