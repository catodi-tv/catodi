// MU-6 on the composed server: a shared queue, from the link to what a guest hears, over HTTP on the scanned
// fixture library. Before MU-6 creating a link on Music answered 500 ("no copy hook").
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger } from "@catodi/kernel";
import postgres from "postgres";
import { copyFixtures, hasFfmpeg, library } from "../../products/music/scan/fixtures.ts";
import { buildApp } from "./app.ts";

const t = test.skipIf(!hasFfmpeg);
const data = mkdtempSync(join(tmpdir(), "catodi-music-share-"));
const media = join(data, "media");
const DB = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
const schema = `music_share_${crypto.randomUUID().replaceAll("-", "").slice(0, 10)}`;
const pg = postgres(DB, { max: 1, onnotice: () => {} });
const lines: string[] = [];
let app: Awaited<ReturnType<typeof buildApp>>["app"];
let close: () => Promise<void>;
let token = "";

const call = async (path: string, init: { body?: unknown; auth?: string; method?: string } = {}) => {
  const res = await app.request(path, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers: { "content-type": "application/json", authorization: `Bearer ${init.auth ?? token}` },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = res.headers.get("content-type")?.includes("json") ? await res.text() : "";
  // biome-ignore lint/suspicious/noExplicitAny: answers are read field by field
  return { status: res.status, json: (text ? JSON.parse(text) : undefined) as any, res };
};

beforeAll(async () => {
  if (!hasFfmpeg) return;
  copyFixtures(join(media, "music"));
  await pg.unsafe(`CREATE SCHEMA "${schema}"`);
  const env = { CATODI_DATA: data, CATODI_MEDIA: media, DATABASE_URL: `${DB}?search_path=${schema}` };
  ({ app, close } = await buildApp({ env, log: createLogger("warn", (l) => lines.push(l)) }));
  const code = lines.join("\n").match(/\/setup#code=([0-9a-z]{8})/)?.[1] ?? "";
  const setup = await call("/api/v1/setup", {
    body: {
      code,
      name: "Anna",
      password: "a good password",
      language: "de",
      libraries: [{ name: "Musik", language: null, paths: [join(media, "music")] }],
      device: { name: "Anna's phone", platform: "ios", appVersion: "0.1.0" },
    },
  });
  token = setup.json.token;
  // The first scan and its placing run as jobs in the server: wait until every track is there.
  for (let i = 0; i < 100; i++) {
    const page = await call("/api/v1/tracks?limit=200");
    if (page.json?.items?.length === library.length) break;
    await Bun.sleep(200);
  }
}, 60_000);
afterAll(async () => {
  if (!hasFfmpeg) return;
  await close();
  await pg.unsafe(`DROP SCHEMA "${schema}" CASCADE`);
  await pg.end();
  rmSync(data, { recursive: true, force: true });
});

const L = (n: number) => `listener-${String(n).padStart(8, "0")}`;

t(
  "a queue link: guests follow what the sharer plays, stream only that, hear no listens, and stop on revoke",
  async () => {
    // Making the link: was a 500 on Music before MU-6.
    const made = await call("/api/v1/share-links", { body: {} });
    expect(made.status).toBe(201);
    expect(made.json).toMatchObject({ name: "Queue", copyId: null, itemId: null, titleId: null, singleUse: false });
    const tok = made.json.url.split("/g/")[1];
    const guest = `/api/v1/music/guest/${tok}`;
    // Public paths: no session needed.
    const anon = (path: string, body?: unknown) => call(path, { auth: "", body });
    expect((await anon(`${guest}?listener=${L(1)}`)).json).toMatchObject({
      sharedBy: "Anna",
      track: null,
      playing: false,
      next: [],
    });

    const tracks = (await call("/api/v1/tracks?limit=200")).json.items as { id: string }[];
    const [a, b, other] = tracks;
    const items = [a, b].map((x, i) => ({ id: `item-000${i}`, trackId: x?.id, origin: "user", index: i }));
    const op = { type: "replace", items, currentId: "item-0000", context: null };
    expect((await call("/api/v1/music/queue/ops", { body: { protocol: 1, opId: "op-00000001", op } })).status).toBe(
      200,
    );
    await call("/api/v1/music/queue/presence", { method: "PUT", body: {} });
    await call("/api/v1/music/queue/take-over", { body: {} });
    const pos = await call("/api/v1/music/queue/playback", {
      method: "PUT",
      body: { itemId: "item-0000", positionMs: 1500, playing: true },
    });
    expect(pos.status).toBe(200);

    const v = (await anon(`${guest}?listener=${L(1)}`)).json;
    expect(v.track.id).toBe(a?.id);
    expect(v.playing).toBe(true);
    expect(v.positionMs).toBeGreaterThanOrEqual(1500);
    expect(v.positionMs).toBeLessThanOrEqual(v.track.durationMs);
    expect(v.next.map((n: { id: string }) => n.id)).toEqual([b?.id]);

    // The sharer's own web player's answer, ending no later than the link.
    const s = await anon(`${guest}/streams?listener=${L(1)}`, { trackId: a?.id });
    expect(s.status).toBe(200);
    expect(s.json.format).toBe("original");
    expect(Date.parse(s.json.expiresAt)).toBeLessThanOrEqual(Date.parse(made.json.expiresAt));
    expect((await app.request(s.json.url, { headers: { range: "bytes=0-1" } })).status).toBe(206);
    expect((await anon(`${guest}/streams?listener=${L(1)}`, { trackId: b?.id })).status).toBe(200);
    expect((await anon(`${guest}/streams?listener=${L(1)}`, { trackId: other?.id })).json.code).toBe("share.not-found");
    const lyrics = await anon(`${guest}/lyrics?listener=${L(1)}`);
    expect(lyrics.status === 200 || lyrics.json.code === "lyrics.not-found").toBe(true);

    // Ten listeners at once.
    for (let i = 2; i <= 10; i++) expect((await anon(`${guest}?listener=${L(i)}`)).status).toBe(200);
    expect((await anon(`${guest}?listener=${L(11)}`)).json.code).toBe("music.share-full");

    // A guest's listening writes no listen (nothing to scrobble).
    expect(Number((await pg.unsafe(`select count(*) as n from "${schema}".music_play`))[0]?.n)).toBe(0);

    // Stop sharing: the guest is refused at once.
    expect((await call(`/api/v1/share-links/${made.json.id}`, { method: "DELETE" })).status).toBe(204);
    expect((await anon(`${guest}?listener=${L(1)}`)).json.code).toBe("share.not-found");
  },
);

t(
  "profiles: a kids profile has its own queue, cannot read the grown-up's, and a link shares the sharer's profile",
  async () => {
    const device = { name: "Kids tablet", platform: "android", appVersion: "0.1.0" };
    const tablet = (
      await call("/api/v1/auth/password", { body: { name: "Anna", password: "a good password", device } })
    ).json.token as string;
    const kid = await call("/api/v1/profiles", { body: { name: "Kid", kidsMaxAge: 6 } });
    expect(kid.status).toBe(201);
    expect((await call(`/api/v1/profiles/${kid.json.id}/select`, { auth: tablet, body: {} })).status).toBe(200);

    const tracks = (await call("/api/v1/tracks?limit=200")).json.items as { id: string }[];
    const grown = { type: "replace", items: [{ id: "item-00g1", trackId: tracks[0]?.id, origin: "user", index: 0 }] };
    await call("/api/v1/music/queue/ops", {
      body: { protocol: 1, opId: "op-0000g001", op: { ...grown, currentId: "item-00g1", context: null } },
    });
    // The kids tablet sees an empty queue of its own: not the grown-up's.
    let k = (await call("/api/v1/music/queue", { auth: tablet })).json;
    expect([k.profileId, k.queue.items, k.playback.activeDeviceId]).toEqual([kid.json.id, [], null]);
    const op = { type: "replace", items: [{ id: "item-00k1", trackId: tracks[2]?.id, origin: "user", index: 0 }] };
    await call("/api/v1/music/queue/ops", {
      auth: tablet,
      body: { protocol: 1, opId: "op-0000k001", op: { ...op, currentId: "item-00k1", context: null } },
    });
    k = (await call("/api/v1/music/queue", { auth: tablet })).json;
    const g = (await call("/api/v1/music/queue")).json;
    expect(k.queue.items.map((i: { id: string }) => i.id)).toEqual(["item-00k1"]);
    expect(g.queue.items.map((i: { id: string }) => i.id)).toEqual(["item-00g1"]);
    expect(g.profileId).not.toBe(k.profileId);
    // Nor can it take over the grown-up's playback.
    await call("/api/v1/music/queue/presence", { method: "PUT", body: {} });
    expect(
      (await call("/api/v1/music/queue/take-over", { auth: tablet, body: { deviceId: g.devices[0]?.id } })).json
        .activeDeviceId,
    ).not.toBe(g.devices[0]?.id);
    // No link from a kids profile; the grown-up's link plays the grown-up's queue, whatever the kid plays.
    expect((await call("/api/v1/share-links", { auth: tablet, body: {} })).json.code).toBe("share.not-allowed");
    await call("/api/v1/music/queue/take-over", { body: {} });
    await call("/api/v1/music/queue/playback", {
      method: "PUT",
      body: { itemId: "item-00g1", positionMs: 0, playing: true },
    });
    const made = await call("/api/v1/share-links", { body: {} });
    const tok = made.json.url.split("/g/")[1];
    const v = (await call(`/api/v1/music/guest/${tok}?listener=${L(1)}`, { auth: "" })).json;
    expect(v.track.item).toBe("item-00g1");
    expect(v.next).toEqual([]);
  },
);
