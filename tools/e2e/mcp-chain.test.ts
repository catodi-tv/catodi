// A household agent's chain over /mcp, against the real composition (servers/catodi buildApp) on a throwaway schema
// with the fake TMDB: search_library → title_get → watch_state get/set → markers → playback_diagnose, each step fed
// only the IDs the step before returned (the staging smoke test found watch_state and markers refusing every real ID,
// and no tool giving a title's items).
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakeTmdb } from "@catodi/fake-tmdb";
import { notePeer } from "@catodi/identity";
import { createLogger } from "@catodi/kernel";
import { buildApp } from "@catodi/server/app.ts";
import { agentToken } from "@catodi/server/cli.ts";

setDefaultTimeout(60_000);
const data = mkdtempSync(join(tmpdir(), "catodi-mcp-chain-"));
const media = join(data, "media");
const put = (rel: string) => {
  const p = join(media, rel);
  mkdirSync(join(p, ".."), { recursive: true });
  writeFileSync(p, `generated fixture ${rel}\n`.repeat(64)); // never probed
};
put("filme/The Matrix (1999)/The Matrix (1999).mkv");
for (let e = 1; e <= 5; e++) put(`series/Friends (1994)/Season 1/Friends S01E0${e}.mkv`);

const tmdb = createFakeTmdb();
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const req = input instanceof Request ? input : new Request(String(input), init);
  const host = new URL(req.url).host;
  if (host === "api.themoviedb.org" || host === "image.tmdb.org") return tmdb.handle(req);
  throw new Error(`mcp chain: no outside call allowed (${host})`);
}) as typeof fetch;

const DB = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
const schema = `mcpchain_${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
const pg = new Bun.SQL(DB, { max: 1 });
await pg.unsafe(`CREATE SCHEMA "${schema}"`);
const DATABASE_URL = `${DB}?search_path=${schema}`;
const lines: string[] = [];
const { app, close } = await buildApp({
  env: {
    CATODI_DATA: data,
    CATODI_MEDIA: media,
    CATODI_CACHE: join(data, "cache"),
    CATODI_TMDB_TOKEN: "fake-tmdb-token-0001",
    DATABASE_URL,
  },
  log: createLogger("warn", (l) => lines.push(l)),
});
afterAll(async () => {
  await close();
  globalThis.fetch = realFetch;
  await pg.unsafe(`DROP SCHEMA "${schema}" CASCADE`);
  await pg.close();
  rmSync(data, { recursive: true, force: true });
});

const ORIGIN = "http://catodi.local:7787";
// biome-ignore lint/suspicious/noExplicitAny: bodies are checked by the assertions
async function ok(method: string, path: string, token: string, body?: unknown): Promise<any> {
  const req = new Request(ORIGIN + path, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  notePeer(req, "198.51.100.7");
  const res = await app.fetch(req);
  const text = await res.text();
  if (res.status >= 300) throw new Error(`${method} ${path} → ${res.status} ${text}`);
  return text ? JSON.parse(text) : null;
}
const until = async <T>(what: string, fn: () => Promise<T | null | undefined | false>, ms = 20_000): Promise<T> => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(50);
  }
};

// Setup, two libraries, their scans.
const code = lines.join("\n").match(/\/setup#code=([0-9a-z]{8})/)?.[1] ?? "";
const setupReq = new Request(`${ORIGIN}/api/v1/setup`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    code,
    name: "Anna",
    password: "a good password",
    language: "en",
    libraries: [],
    device: { name: "Phone", platform: "ios", appVersion: "0.1.0" },
  }),
});
notePeer(setupReq, "198.51.100.7");
const anna: string = ((await (await app.fetch(setupReq)).json()) as { token: string }).token;
for (const [name, language, folder] of [
  ["Filme", "de", "filme"],
  ["Series", "en", "series"],
] as const) {
  const lb = (await ok("POST", "/api/v1/libraries", anna, { name, language, paths: [join(media, folder)] })).id;
  await ok("POST", `/api/v1/libraries/${lb}/scans`, anna, {});
  await until(`scan of ${lb}`, async () => {
    const s = await ok("GET", `/api/v1/libraries/${lb}/scan`, anna);
    return s.state !== "running" && s.state !== "queued" && s;
  });
}
await until("the titles", async () => (await ok("GET", "/api/v1/titles?limit=50", anna)).items.length >= 2);

const out: string[] = [];
expect(await agentToken(["create", "household", "read,watch,admin.read"], DATABASE_URL, (l) => out.push(l))).toBe(0);
const agent = out[0] ?? "";
let rpc = 0;
/** A tools/call over /mcp; the structured result, or the problem when the tool refused. */
// biome-ignore lint/suspicious/noExplicitAny: results are checked by the assertions
async function tool(name: string, args: Record<string, unknown>): Promise<any> {
  const res = await app.request("/mcp", {
    method: "POST",
    headers: {
      authorization: `Bearer ${agent}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpc, method: "tools/call", params: { name, arguments: args } }),
  });
  // Answers come once, as text (no structuredContent).
  const { result } = (await res.json()) as { result: { content: { text: string }[]; isError?: boolean } };
  const text = result.content[0]?.text ?? "null";
  if (result.isError) throw new Error(`${name}: ${text}`);
  return JSON.parse(text);
}

test("search → title_get → watch_state → markers → playback_diagnose on a series, IDs passed on as returned", async () => {
  const found = await tool("search_library", { q: "Friends" });
  const ti = found.items.find((c: { name: string }) => c.name === "Friends").id as string;
  // Placing episodes goes on after the scan reports done: wait until all five sit in season 1.
  await until("five episodes", async () => (await tool("title_get", { title: ti })).items.length === 5);

  const first = await tool("title_get", { title: ti, limit: 2 });
  expect(first).toMatchObject({ id: ti, kind: "series", name: "Friends", nextUp: null, nextCursor: "2" });
  expect(first.seasons).toContainEqual(expect.objectContaining({ number: 1, episodes: 5 }));
  expect(first.items.map((i: { number: number }) => i.number)).toEqual([1, 2]);
  const ep1 = first.items[0];
  expect(ep1).toMatchObject({ season: 1, number: 1, watched: false, positionMs: 0 });
  expect(ep1.kind).toBeUndefined(); // the title's kind says it once
  expect(ep1.copies[0].id).toStartWith("cp_");
  expect(ep1.copies[0].versions[0].id).toStartWith("mf_");
  // Compact: no art, no file paths, no stream lists.
  const text = JSON.stringify(first);
  for (const word of ["poster", "still", "backdrop", "/art/", "streams", "path"]) expect(text).not.toContain(word);
  const rest = await tool("title_get", { title: ti, cursor: first.nextCursor, limit: 10 });
  expect(rest.items.map((i: { number: number }) => i.number)).toEqual([3, 4, 5]);
  expect(rest.nextCursor).toBeNull();
  expect((await tool("title_get", { title: ti, season: 2 })).items).toEqual([]);

  const it = ep1.id as string;
  expect(await tool("watch_state", { action: "get", item: it })).toMatchObject({ itemId: it, watched: false });
  expect(await tool("watch_state", { action: "watched", item: it })).toMatchObject({ itemId: it, watched: true });
  const after = await tool("title_get", { title: ti, limit: 2 });
  expect(after.items[0].watched).toBe(true);
  expect(after.nextUp).toEqual({ item: first.items[1].id, reason: "next" });
  await tool("watch_state", { action: "watched", title: ti, season: 1, upTo: 3 });
  expect((await tool("title_get", { title: ti })).items.map((i: { watched: boolean }) => i.watched)).toEqual([
    true,
    true,
    true,
    false,
    false,
  ]);

  const markers = await tool("markers", { item: it });
  expect(markers.versions.map((v: { versionId?: string; id?: string }) => v.versionId ?? v.id)).toContain(
    ep1.copies[0].versions[0].id,
  );

  const diagnosis = await tool("playback_diagnose", { item: it, copy: ep1.copies[0].id, platform: "webos" });
  expect(JSON.stringify(diagnosis)).toContain(ep1.copies[0].versions[0].id);
});

test("title_get on a film: its one item, set-position on it, and an unknown title is not found", async () => {
  const found = await tool("search_library", { q: "Matrix" });
  const ti = found.items.find((c: { name: string }) => c.name === "The Matrix").id as string;
  const film = await tool("title_get", { title: ti });
  expect(film).toMatchObject({ id: ti, kind: "movie", year: 1999, nextCursor: null });
  expect(film.seasons).toBeUndefined();
  expect(film.items).toHaveLength(1);
  const it = film.items[0].id as string;
  expect(await tool("watch_state", { action: "set-position", item: it, positionMs: 600_000 })).toMatchObject({
    positionMs: 600_000,
  });
  expect((await tool("title_get", { title: ti })).items[0].positionMs).toBe(600_000);
  await expect(tool("title_get", { title: `ti_${"0".repeat(16)}` })).rejects.toThrow("catalog.not-found");
  // A wrong item ID is explained, and points at title_get, where item IDs come from.
  await expect(tool("watch_state", { action: "get", item: "it_nope" })).rejects.toThrow('"next":"title_get"');
});
