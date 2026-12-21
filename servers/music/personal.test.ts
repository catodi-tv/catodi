// W11.6 on the composed server: following artists, "new from artists you follow", what an artist's Abspielen plays,
// local "Beliebt", and the Wrapped extras, over HTTP on the scanned fixture library.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger } from "@catodi/kernel";
import postgres from "postgres";
import { copyFixtures, hasFfmpeg, library } from "../../products/music/scan/fixtures.ts";
import { buildApp } from "./app.ts";

const t = test.skipIf(!hasFfmpeg);
const data = mkdtempSync(join(tmpdir(), "catodi-music-pers-"));
const media = join(data, "media");
const DB = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
const schema = `music_pers_${crypto.randomUUID().replaceAll("-", "").slice(0, 10)}`;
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

t("follow an artist: listed, new albums show up in Home's row, unfollow clears both", async () => {
  const volt = (await call("/api/v1/search?q=volt")).json.artists[0];
  expect((await call("/api/v1/me/follows/ar_aaaaaaaaaaaaaaaa", { method: "PUT" })).json.code).toBe("follow.not-found");
  expect((await call(`/api/v1/me/follows/${volt.id}`, { method: "PUT" })).json).toEqual({ following: true });
  expect((await call("/api/v1/me/follows")).json.items.map((a: { id: string }) => a.id)).toEqual([volt.id]);
  const fresh = (await call("/api/v1/me/follows/new")).json.items;
  expect(fresh.map((a: { title: string }) => a.title)).toContain("High Current");
  expect((await call(`/api/v1/me/follows/${volt.id}`, { method: "DELETE" })).json).toEqual({ following: false });
  expect((await call("/api/v1/me/follows")).json.items).toEqual([]);
  expect((await call("/api/v1/me/follows/new")).json.items).toEqual([]);
  expect((await call("/api/v1/me/follows", { auth: "nope" })).status).toBe(401);
});

t("Abspielen on an artist without local plays: the discography in a random order, Beliebt empty", async () => {
  const volt = (await call("/api/v1/search?q=volt")).json.artists[0];
  const play = (await call(`/api/v1/me/artists/${volt.id}/play?count=10`)).json;
  expect(play.popular).toBe(0);
  expect(play.tracks.length).toBeGreaterThan(0);
  const top = (await call(`/api/v1/charts/artists/${volt.id}?source=local`)).json;
  expect([top.source, top.tracks]).toEqual(["local", []]);
});

t("Wrapped: no years yet for a profile without listens", async () => {
  expect((await call("/api/v1/me/wrapped")).json).toEqual({ years: [] });
});

t(
  "offline taste through the sync outbox: applied once, a resend is a duplicate, an older change is stale",
  async () => {
    const tr = (await call("/api/v1/tracks?limit=1")).json.items[0].id;
    const item = (opId: string, at: string, change: Record<string, unknown>) => ({
      kind: "taste",
      opId,
      at,
      ref: { kind: "track", id: tr },
      change,
    });
    const sync = (items: unknown[]) => call("/api/v1/music/sync/outbox", { body: { items } });
    const hour = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
    const first = await sync([item("op-taste-1", hour(2), { favourite: true, rating: 4 })]);
    expect(first.status).toBe(200);
    expect(first.json.results).toEqual([{ opId: "op-taste-1", status: "applied", code: null }]);
    const again = await sync([
      item("op-taste-1", hour(2), { favourite: true, rating: 4 }),
      item("op-taste-2", hour(3), { favourite: false }),
      item("op-taste-3", hour(1), { favourite: true, disliked: true }),
    ]);
    expect(again.json.results.map((r: { status: string }) => r.status)).toEqual(["duplicate", "stale", "rejected"]);
    expect(again.json.results[2].code).toBe("taste.conflict");
    const now = (await call("/api/v1/me/taste/lookup", { body: { refs: [{ kind: "track", id: tr }] } })).json.items;
    expect(now).toEqual([{ kind: "track", id: tr, favourite: true, disliked: false, rating: 4 }]);
  },
);
