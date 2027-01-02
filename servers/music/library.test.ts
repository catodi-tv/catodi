// W7.1 end to end on the composed server: the fixture library is scanned through core.files and music.scan (its jobs
// run in the server), then read over HTTP and /mcp: albums, art behind its signed URL, search, lyrics, health.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger, type McpTool } from "@catodi/kernel";
import postgres from "postgres";
import { copyFixtures, hasFfmpeg, library, retagFlac } from "../../products/music/scan/fixtures.ts";
import { buildApp } from "./app.ts";

const t = test.skipIf(!hasFfmpeg);
const data = mkdtempSync(join(tmpdir(), "catodi-music-lib-"));
const media = join(data, "media");
const DB = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
const schema = `music_lib_${crypto.randomUUID().replaceAll("-", "").slice(0, 10)}`;
const pg = postgres(DB, { max: 1, onnotice: () => {} });
const lines: string[] = [];
let app: Awaited<ReturnType<typeof buildApp>>["app"];
let booted: Awaited<ReturnType<typeof buildApp>>["booted"];
let close: () => Promise<void>;
let token = "";

const call = async (path: string, init: { body?: unknown; auth?: string } = {}) => {
  const res = await app.request(path, {
    method: init.body === undefined ? "GET" : "POST",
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
  ({ app, booted, close } = await buildApp({ env, log: createLogger("warn", (l) => lines.push(l)) }));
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

/** An agent's tool calls over /mcp, with these scopes. */
async function agent(scopes: string[]) {
  const made = await call("/api/v1/agent-tokens", { body: { name: "claude", scopes, expiresInDays: 30 } });
  return async (name: string, args: unknown) => {
    const res = await app.request("/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${made.json.token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    });
    return JSON.parse(
      ((await res.json()) as { result: { content: { text: string }[] } }).result.content[0]?.text ?? "",
    );
  };
}

t("the library is scanned in the server and read over HTTP", async () => {
  expect((await call("/api/v1/tracks?limit=200")).json.items).toHaveLength(library.length);
  const albums = (await call("/api/v1/albums?sort=year&order=desc")).json;
  expect(albums.items[0].title).toBe("Hi-Res Sessions");
  const lr = albums.items.find((a: { title: string }) => a.title === "The Long Room");
  const detail = (await call(`/api/v1/albums/${lr.id}`)).json;
  expect(detail.tracks.map((x: { discNumber: number }) => x.discNumber)).toEqual([1, 1, 2, 2]);
  expect((await call("/api/v1/albums/al_aaaaaaaaaaaaaaaa")).json.code).toBe("music.not-found");
  expect((await call("/api/v1/albums", { auth: "nope" })).status).toBe(401);
  // The cover behind its signed URL; a wrong token is 404, with no body.
  const art = await app.request(`${lr.art.url}?w=160`);
  expect(art.status).toBe(200);
  expect(art.headers.get("content-type")).toBe("image/jpeg");
  expect((await app.request(lr.art.url.replace(/\/s\/[^/]+\//, "/s/x.y/"))).status).toBe(404);
});

t("search, credits, lyrics and the people lists", async () => {
  const s = (await call("/api/v1/search?q=harbour")).json;
  const hl = s.tracks[0];
  expect(hl.title).toBe("Harbour Lights");
  expect((await call(`/api/v1/tracks/${hl.id}/lyrics`)).json).toMatchObject({ source: "sidecar" });
  const ov = (await call("/api/v1/search?q=neon mile")).json.tracks[0];
  expect((await call(`/api/v1/tracks/${ov.id}/credits`)).json.credits).toHaveLength(3);
  expect((await call("/api/v1/people?role=composer")).json.items.map((p: { name: string }) => p.name)).toEqual([
    "Ada Vale",
  ]);
  expect((await call("/api/v1/soundtracks")).json.items).toHaveLength(1);
});

t("health for admins, and the music tools over /mcp", async () => {
  const h = (await call("/api/v1/music-health")).json;
  expect(h.counts).toMatchObject({ untagged: 1 });
  // Free space per library folder, the same line as video's Health.
  expect(h.folders).toHaveLength(1);
  expect(h.folders[0].totalBytes).toBeGreaterThan(0);
  expect(h.folders[0].freeBytes).toBeLessThanOrEqual(h.folders[0].totalBytes);
  const rpc = await agent(["read", "admin.read"]);
  const found = (await rpc("music_search", { q: "volt" })) as { artists: { name: string }[] };
  expect(found.artists.map((a) => a.name)).toEqual(["Volt/Amp"]);
  expect(await rpc("music_health", {})).toMatchObject({
    counts: { untagged: 1 },
    folders: [{ libraryId: h.folders[0].libraryId }],
  });
  // Rows are short: no cover URLs, no ReplayGain, the artists in one line.
  const song = ((await rpc("music_search", { q: "harbour" })) as { tracks: Record<string, unknown>[] }).tracks[0];
  expect(Object.keys(song ?? {}).sort()).toEqual(
    ["album", "albumId", "artist", "artistId", "durationS", "featured", "id", "n", "quality", "title"].sort(),
  );
});

/** Retags Bo Lind's song, scans, and answers how many songs a smart playlist of `genre` had before and has then. */
async function retagged(genre: string, changes: Record<string, string | null>) {
  // The genre exists before the retag: only the kept track facts can be behind.
  const genres = (await call("/api/v1/genres")).json.items as { id: string; name: string }[];
  const id = genres.find((g) => g.name === genre)?.id;
  const total = async () =>
    (
      await call("/api/v1/me/playlists/preview", {
        body: { match: "all", rules: [{ field: "genre", op: "is", value: id }] },
      })
    ).json.total;
  const before = await total();
  expect(before).toBeGreaterThan(0);
  retagFlac(join(media, "music", "Bo Lind/Rough Cut/01 - Loud Mouth.flac"), changes);
  const [lb] = (await call("/api/v1/libraries")).json.items;
  expect((await call(`/api/v1/libraries/${lb.id}/scans`, { body: {} })).status).toBeLessThan(300);
  let after = before;
  for (let i = 0; i < 50 && after === before; i++) {
    await Bun.sleep(100);
    after = await total();
  }
  return { before, after };
}

t("a file retagged after a smart playlist was read: the next scan's genre counts there too", async () => {
  const { before, after } = await retagged("Ambient", { GENRE: "Ambient" });
  expect(after).toBe(before + 1);
});

t("a song whose file has no genre any more counts under its artist's from MusicBrainz", async () => {
  await pg.unsafe(`insert into "${schema}".artist_info (artist_id, genres)
    select id, '{hip-hop}' from "${schema}".artist where name = 'Bo Lind'
    on conflict (artist_id) do update set genres = excluded.genres`);
  const { before, after } = await retagged("Hip Hop", { GENRE: null });
  expect(after).toBe(before + 1);
});

t("a duplicate goes to the trash and comes back, by an agent and over HTTP", async () => {
  const music = join(media, "music");
  const copy = "Volt_Amp/High Current (copy)";
  cpSync(join(music, "Volt_Amp/High Current/01 - Live Wire.mp3"), join(music, copy, "01 - Live Wire.mp3"));
  const [lb] = (await call("/api/v1/libraries")).json.items;
  await call(`/api/v1/libraries/${lb.id}/scans`, { body: {} });
  const rpc = await agent(["admin.read"]);
  let dups: { items: { id: string; stays: string; detail: string[]; files: { fileId: string; path: string }[] }[] };
  for (let i = 0; ; i++) {
    dups = await rpc("duplicates", {});
    if (dups.items.length || i > 50) break;
    await Bun.sleep(100);
  }
  // What music_health counts, the kept file first.
  expect((await call("/api/v1/music-health")).json.counts.duplicate).toBe(1);
  expect(dups.items[0]).toMatchObject({ detail: ["folder"], files: [{}, { path: `${copy}/01 - Live Wire.mp3` }] });
  expect(dups.items[0]?.stays).toBe(dups.items[0]?.files[0]?.fileId ?? "");

  // An agent asks the person first, and its yes is bound to the plan it showed.
  const tool = booted.mcpTools.get("library_files") as McpTool;
  const input = { action: "trash", duplicates: "all" } as never;
  const ask = await tool.tier?.(input, {} as never);
  expect(ask).toMatchObject({ tier: 1, summary: expect.stringContaining("Move 1 file"), preview: { files: 1 } });
  expect(existsSync(join(music, copy))).toBe(true);
  const as = { agent: "ag_1", person: "us_1", log: createLogger("error", () => {}) };
  const late = await Promise.resolve(tool.run(input, { ...as, plan: "another" })).catch((e) => e.def?.code);
  expect(late).toBe("files.plan-changed");
  expect(await tool.run(input, { ...as, plan: ask?.plan })).toMatchObject({ done: 1, failed: 0 });
  expect(existsSync(join(music, copy))).toBe(false);

  const change = { action: "restore", file: dups.items[0]?.files[1]?.fileId };
  expect((await call("/api/v1/trash")).json.items).toMatchObject([{ name: "High Current", files: [{}] }]);
  const plan = await call("/api/v1/library-files/plan", { body: { change } });
  expect(plan.json).toMatchObject({ files: 1, code: null });
  const done = await call("/api/v1/library-files/changes", { body: { change, plan: plan.json.id } });
  expect(done.json).toMatchObject({ action: "restore", state: "done", done: 1 });
  expect(existsSync(join(music, copy, "01 - Live Wire.mp3"))).toBe(true);
  expect((await call("/api/v1/library-files/changes")).json.items).toHaveLength(2);
  const purge = { action: "purge", file: change.file } as never;
  await expect((async () => booted.mcpTools.get("trash")?.tier?.(purge, {} as never))()).rejects.toThrow();
  // Two things at once are refused.
  const both = { action: "trash", duplicates: "all", track: "tr_aaaaaaaaaaaaaaaa" };
  expect((await call("/api/v1/library-files/plan", { body: { change: both } })).json.code).toBe("server.invalid-input");
  expect((await call("/api/v1/trash", { auth: "nope" })).status).toBe(401);
});
