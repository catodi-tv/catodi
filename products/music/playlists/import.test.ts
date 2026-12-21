// Imported playlists on the generated fixture library: .m3u / .m3u8 files with relative, absolute, file:// and Latin-1
// entries, entries that match nothing (skipped, counted in library health), who sees them (library access, kids),
// read-only refusals, a duplicate, and a rescan that follows the file's changes and its removal.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import "../scan/testkit.ts"; // first: the contract loads in an order that works (see taste/bounded.test.ts)
import { mediaFile } from "@catodi/files";
import { Problem } from "@catodi/kernel";
import { eq } from "drizzle-orm";
import * as enrichSchema from "../enrich/schema.ts";
import { createHealth } from "../library/health.ts";
import { libraryQueries } from "../library/query.ts";
import * as librarySchema from "../library/schema.ts";
import { hasFfmpeg } from "../scan/fixtures.ts";
import { track } from "../scan/schema.ts";
import { type MusicKit, musicKit } from "../scan/testkit.ts";
import { librarySources } from "../taste/library.ts";
import * as tasteSchema from "../taste/schema.ts";
import { createTaste } from "../taste/taste.ts";
import { ADULT, KID, OTHER, PEOPLE_TABLES, seedPeople } from "../taste/testkit.ts";
import { createImporter, decode, parseM3u } from "./m3u.ts";
import { createPlaylists, type Playlists } from "./playlists.ts";
import * as playlistSchema from "./schema.ts";

const t = test.skipIf(!hasFfmpeg);
let k: MusicKit;
let p: Playlists;
let imp: ReturnType<typeof createImporter>;
const code = (x: Promise<unknown>) =>
  x.then(
    () => "ok",
    (e) => (e instanceof Problem ? e.def.code : String(e)),
  );
const LATIN = "Café/Déjà vu.flac";

beforeAll(async () => {
  if (!hasFfmpeg) return;
  k = await musicKit({
    schema: { ...PEOPLE_TABLES, ...librarySchema, ...enrichSchema, ...tasteSchema, ...playlistSchema },
  });
  mkdirSync(dirname(k.at(LATIN)), { recursive: true });
  await Bun.write(k.at(LATIN), Bun.file(k.at("Ada Vale/Hi-Res Sessions/01 - Ninety-Six.flac")));
  await k.scan();
  await seedPeople(k.db);
  // OTHER may only see a library the fixtures are not in.
  const librariesOf = async (id: string) => (id === OTHER.personId ? ["lb_other"] : null);
  const taste = createTaste({ db: k.db });
  taste.useSources(
    librarySources(
      k.db,
      libraryQueries(k.db, (id) => `/s/x/art/${id}`),
      librariesOf,
    ),
  );
  p = createPlaylists({ db: k.db, taste, librariesOf });
  imp = createImporter({ db: k.db });
}, 60_000);
afterAll(async () => {
  if (hasFfmpeg) await k.close();
});

const idOf = async (rel: string) =>
  (
    await k.db.db
      .select({ id: track.id })
      .from(track)
      .innerJoin(mediaFile, eq(mediaFile.id, track.fileId))
      .where(eq(mediaFile.path, k.at(rel)))
  )[0]?.id ?? "";

test("parse: name, comments, relative, Windows, file:// and stream entries; UTF-8 with BOM or Latin-1", () => {
  const l = parseM3u(
    "#EXTM3U\r\n#PLAYLIST: Mix \r\n#EXTINF:2,A - B\r\n../a b.flac\r\n\r\nsub\\c.flac\r\nfile:///m/x%20y.flac\r\nhttp://h/s\r\n",
    "/m/lists/mix.m3u8",
  );
  expect(l.name).toBe("Mix");
  expect(l.entries.map((e) => e.path)).toEqual(["/m/a b.flac", "/m/lists/sub/c.flac", "/m/x y.flac", null]);
  expect(parseM3u("a.flac", "/m/Night.m3u").name).toBe("Night");
  expect(decode(new Uint8Array([0xef, 0xbb, 0xbf, 0x63, 0xc3, 0xa9]))).toBe("cé");
  expect(decode(new Uint8Array([0x63, 0xe9]))).toBe("cé");
});

t("import: entries in order, unmatched skipped and counted in health; access, kids, read-only, duplicate", async () => {
  const road = k.at("m3u/playlist/Road.m3u");
  mkdirSync(dirname(road), { recursive: true });
  writeFileSync(
    road,
    [
      "#EXTM3U",
      "#PLAYLIST:Road Trip",
      "#EXTINF:2,Northwind - Harbour Lights",
      "../../Northwind/Paper Lanterns/01 - Harbour Lights.m4a",
      k.at("Various Artists/Night Drive Vol. 1/01 - Neon Mile.flac"),
      pathToFileURL(k.at("Bo Lind/Rough Cut/01 - Loud Mouth.flac")).href,
      "../../Nope/missing.flac",
      "http://radio.example/stream",
      "../../../../outside.flac",
      "../../Northwind/Paper Lanterns/01 - Harbour Lights.m4a",
    ].join("\n"),
  );
  // An old-style file in Latin-1.
  writeFileSync(k.at("m3u/Latin.m3u"), Buffer.from(`../${LATIN}\n`, "latin1"));
  expect(await imp.run(k.library.id)).toEqual({ playlists: 2, skipped: 3 });

  const harbour = await idOf("Northwind/Paper Lanterns/01 - Harbour Lights.m4a");
  const neon = await idOf("Various Artists/Night Drive Vol. 1/01 - Neon Mile.flac");
  const loud = await idOf("Bo Lind/Rough Cut/01 - Loud Mouth.flac");
  const lists = await p.list(ADULT);
  const pl = lists.find((x) => x.name === "Road Trip");
  expect(pl).toMatchObject({ kind: "imported", owner: null, canEdit: false, isOwner: false, trackCount: 4 });
  const ids = async (v: typeof ADULT, id: string) => (await p.items(v, id, { limit: 50 })).items.map((i) => i.track.id);
  expect(await ids(ADULT, pl?.id ?? "")).toEqual([harbour, neon, loud, harbour]);
  const latin = lists.find((x) => x.name === "Latin");
  expect(await ids(ADULT, latin?.id ?? "")).toEqual([await idOf(LATIN)]);

  // Kids: without the explicit track. OTHER may not see the library: not there at all.
  expect(await ids(KID, pl?.id ?? "")).toEqual([harbour, neon, harbour]);
  expect(await p.list(OTHER)).toEqual([]);
  expect(await code(p.get(OTHER, pl?.id ?? ""))).toBe("playlist.not-found");

  // Read-only for everyone, the API's stable code.
  const id = pl?.id ?? "";
  expect(await code(p.update(ADULT, id, { name: "Mine" }))).toBe("playlist.read-only");
  expect(await code(p.remove(ADULT, id))).toBe("playlist.read-only");
  expect(await code(p.edit(ADULT, id, { type: "remove", ids: [`${id}-0`] }))).toBe("playlist.read-only");
  // Duplicate to my playlists: a plain one of my own with the same tracks.
  const copy = await p.create(ADULT, {
    name: "Road Trip",
    kind: "plain",
    shared: false,
    collaborative: false,
    from: id,
  });
  expect([copy.kind, copy.isOwner, copy.canEdit]).toEqual(["plain", true, true]);
  expect(await ids(ADULT, copy.id)).toEqual([harbour, neon, loud, harbour]);

  // Health: the three entries without a track, under the playlist file.
  const h = createHealth(k.db);
  expect((await h.counts())["playlist-entry"]).toBe(3);
  const [issue] = (await h.page({ kind: "playlist-entry", limit: 10 })).items;
  expect(issue?.detail).toEqual([
    "m3u/playlist/Road.m3u",
    "../../Nope/missing.flac",
    "http://radio.example/stream",
    "../../../../outside.flac",
  ]);

  // The file changes: same playlist, new order; a rescan without changes writes nothing.
  writeFileSync(road, `#PLAYLIST:Road Trip 2\n${k.at("Various Artists/Night Drive Vol. 1/01 - Neon Mile.flac")}\n`);
  await imp.run(k.library.id);
  const after = await p.get(ADULT, id);
  expect([after.name, after.trackCount]).toEqual(["Road Trip 2", 1]);
  await imp.run(k.library.id);
  expect((await p.get(ADULT, id)).updatedAt).toBe(after.updatedAt);
  expect((await h.counts())["playlist-entry"]).toBe(0);

  // The file goes: so does the playlist; the duplicate stays.
  rmSync(road);
  expect(await imp.run(k.library.id)).toEqual({ playlists: 1, skipped: 0 });
  expect(await code(p.get(ADULT, id))).toBe("playlist.not-found");
  expect((await p.get(ADULT, copy.id)).trackCount).toBe(4);
});
