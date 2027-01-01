// Enrichment against fake MusicBrainz, Wikipedia and AcoustID on the scanned fixture library: what it learns, the
// one-call-a-second limit, edition grouping, the switch, and that no library row changes.
import { afterEach, expect, test } from "bun:test";
import { cpSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { createLogger } from "@catodi/kernel";
import { eq, sql } from "drizzle-orm";
import { libraryQueries } from "../library/query.ts";
import * as librarySchema from "../library/schema.ts";
import { hasFfmpeg, retagFlac } from "../scan/fixtures.ts";
import { album, artist } from "../scan/schema.ts";
import { type MusicKit, musicKit } from "../scan/testkit.ts";
import { createEnrich } from "./enrich.ts";
import { ACOUSTID, COMMONS_ADA, fakeClock, fakeServices, IDS, MB, PHOTO } from "./fake.ts";
import { editionOf, fitsArtist, pickArtist, releaseType } from "./match.ts";
import * as schema from "./schema.ts";
import { albumInfo, artistDiscography, artistInfo, enrichItem, trackInfo } from "./schema.ts";
import { commonsInfo, plainText } from "./sources.ts";

const t = test.skipIf(!hasFfmpeg);
let k: MusicKit | undefined;
afterEach(async () => {
  await k?.close();
  k = undefined;
});

async function setup(o: { on?: boolean; acoustid?: string; fpcalc?: string[] } = {}) {
  k = await musicKit({ schema: { ...schema, ...librarySchema } });
  // A deluxe edition of "The Long Room" with one more track.
  const dx = "Ada Vale/The Long Room (Deluxe)";
  mkdirSync(k.at(dx), { recursive: true });
  const files = ["CD1/1-01 - Room 1.1", "CD1/1-02 - Room 1.2", "CD2/2-01 - Room 2.1", "CD2/2-02 - Room 2.2"];
  files.forEach((f, i) => {
    cpSync(k?.at(`Ada Vale/The Long Room/${f}.flac`) ?? "", k?.at(`${dx}/${i}.flac`) ?? "");
    retagFlac(k?.at(`${dx}/${i}.flac`) ?? "", { ALBUM: "The Long Room (Deluxe Edition)" });
  });
  cpSync(k.at(`${dx}/0.flac`), k.at(`${dx}/9.flac`));
  retagFlac(k.at(`${dx}/9.flac`), { TITLE: "Bonus Room", DISCNUMBER: "2", TRACKNUMBER: "3" });
  await k.scan();
  const clock = fakeClock();
  const net = fakeServices(clock);
  let on = o.on ?? true;
  const enrich = createEnrich({
    db: k.db,
    log: createLogger("error", () => {}),
    enabled: () => on,
    acoustidKey: () => o.acoustid,
    contact: () => "https://music.example",
    version: "1.2.3",
    fetch: net.fetch,
    clock,
    baseUrls: { musicbrainz: MB, acoustid: ACOUSTID },
    fpcalc: o.fpcalc,
    photoDir: `${k.media}/../artist-photos`,
  });
  const dump = async () =>
    JSON.stringify(
      await Promise.all(
        [
          "artist",
          "album",
          "album_artist",
          "track",
          "track_artist",
          "genre",
          "track_genre",
          "track_credit",
          "music_key",
        ].map(async (tb) => [...((await k?.db.db.execute(sql.raw(`select * from ${tb} order by 1, 2`))) ?? [])]),
      ),
    );
  return { k, net, clock, enrich, dump, switchOff: () => (on = false) };
}

const gaps = (at: number[]) => at.slice(1).map((x, i) => x - (at[i] as number));

t("a run learns albums, artists and editions, keeps the limit, and changes no library row", async () => {
  const s = await setup();
  const before = await s.dump();
  const r = await s.enrich.run();
  expect(r.more).toBe(false);
  expect(await s.dump()).toBe(before);

  const mb = s.net.to(MB);
  expect(mb.length).toBeGreaterThan(5);
  expect(Math.min(...gaps(mb.map((c) => c.at)))).toBeGreaterThanOrEqual(1000);
  expect(new Set(mb.map((c) => c.userAgent))).toEqual(new Set(["CatodiMusic/1.2.3 ( https://music.example )"]));
  // A compilation without a release ID is never searched.
  expect(mb.some((c) => /Night|Various/.test(decodeURIComponent(c.url)))).toBe(false);

  const titleOf = async (id: string) => (await s.k.db.db.select().from(album).where(eq(album.id, id)))[0]?.title;
  const infos = await s.k.db.db.select().from(albumInfo);
  const lr = [];
  for (const i of infos) if ((await titleOf(i.albumId))?.startsWith("The Long Room")) lr.push(i);
  expect(lr).toHaveLength(2);
  expect(new Set(lr.map((i) => i.releaseGroupMbid))).toEqual(new Set([IDS.longRoom]));
  // The edition with more tracks is the primary; the label comes from the title.
  const deluxe = lr.find((i) => i.editionLabel === "Deluxe Edition");
  expect(deluxe?.primaryAlbumId).toBe(deluxe?.albumId);
  expect(lr.every((i) => i.primaryAlbumId === deluxe?.albumId)).toBe(true);

  const [ada] = await s.k.db.db.select().from(artistInfo).where(eq(artistInfo.mbid, IDS.ada));
  expect(ada?.bio).toBe("Ada Vale is a made-up ambient musician.");
  // Wikidata's image (P18) from Commons, with its credit; Wikidata asked once for the biography and the photo.
  expect(ada).toMatchObject({
    photoPath: join(s.k.media, "..", "artist-photos", `${ada?.artistId}.jpg`),
    photoAuthor: "Jane Roe & Ola Nord",
    photoLicense: "CC BY-SA 4.0",
    photoUrl: "https://commons.wikimedia.org/wiki/File:Ada_Vale_2023.jpg",
  });
  expect(new Uint8Array(await Bun.file(ada?.photoPath ?? "").arrayBuffer())).toEqual(PHOTO);
  expect(s.net.to("https://www.wikidata.org")).toHaveLength(1);
  const wiki = s.net.calls.filter((c) => /wikimedia\.org|wikidata\.org|wikipedia\.org/.test(c.url));
  expect(wiki).toHaveLength(4);
  expect(new Set(wiki.map((c) => c.userAgent))).toEqual(new Set(["CatodiMusic/1.2.3 ( https://music.example )"]));
  expect(Math.min(...gaps(wiki.map((c) => c.at)))).toBeGreaterThanOrEqual(1000);
  const [volt] = await s.k.db.db.select().from(artistInfo).where(eq(artistInfo.mbid, IDS.volt));
  expect(volt?.photoPath).toBeNull();
  const disc = await s.k.db.db
    .select()
    .from(artistDiscography)
    .where(eq(artistDiscography.artistId, ada?.artistId ?? ""));
  expect(disc.map((d) => d.title).sort()).toEqual(["Early Rooms", "Hi-Res Sessions", "The Long Room"]);

  // Lists show the release once, as the deluxe edition with two versions.
  const q = libraryQueries(s.k.db, (id) => id);
  const albums = (await q.albums({ libraries: null, kids: false }, { sort: "title", order: "asc", limit: 50 })).items;
  expect(albums.filter((a) => a.title.startsWith("The Long Room")).map((a) => [a.title, a.versions])).toEqual([
    ["The Long Room (Deluxe Edition)", 2],
  ]);
  // A second run asks nothing: everything is done until its refresh.
  const calls = s.net.calls.length;
  await s.enrich.run();
  expect(s.net.calls.length).toBe(calls);
  expect((await s.enrich.status()).queued).toBe(0);
});

t("off: no call leaves the server, and the status says so", async () => {
  const s = await setup({ on: false });
  expect(await s.enrich.run()).toEqual({ done: 0, more: false });
  expect(s.net.calls).toEqual([]);
  expect(await s.enrich.status()).toMatchObject({ enabled: false, acoustid: false });
  expect(await s.enrich.bump("artist", "ar_aaaaaaaaaaaaaaaa")).toBe(false);
});

t("MusicBrainz busy or away: the run stops, the items stay queued, the error is a stable code", async () => {
  const s = await setup();
  s.net.unplug();
  await s.enrich.run();
  const st = await s.enrich.status();
  expect(st.lastError).toBe("unreachable");
  expect(st.queued).toBeGreaterThan(0);
  s.net.unplug(false);
  await s.enrich.run();
  expect((await s.enrich.status()).lastError).toBeNull();
});

t("opening something moves it to the front; recently done stays done", async () => {
  const s = await setup();
  const [a] = await s.k.db.db.select().from(album).where(eq(album.title, "Rough Cut"));
  expect(await s.enrich.bump("album", a?.id ?? "")).toBe(true);
  const [row] = await s.k.db.db
    .select()
    .from(enrichItem)
    .where(eq(enrichItem.refId, a?.id ?? ""));
  expect(row?.priority).toBe(0);
  await s.enrich.run();
  expect(await s.enrich.bump("album", a?.id ?? "")).toBe(false);
  expect(await s.enrich.state("album", a?.id ?? "")).toBe("none");
});

t("an artist people play is asked about again after a week, the others after a month", async () => {
  const s = await setup();
  await s.enrich.run();
  const [ada] = await s.k.db.db.select().from(artistInfo).where(eq(artistInfo.mbid, IDS.ada));
  await s.enrich.weekly([ada?.artistId ?? ""]);
  const due = async (days: number) => {
    s.clock.advance(days * 24 * 3600_000);
    const before = s.net.calls.length;
    await s.enrich.run();
    return new Set(s.net.calls.slice(before).flatMap((c) => c.url.match(/artist[/=]([0-9a-f-]{36})/)?.[1] ?? []));
  };
  expect(await due(6)).toEqual(new Set());
  expect(await due(1.1)).toEqual(new Set([IDS.ada]));
  expect((await due(23)).has(IDS.volt)).toBe(true);
});

t("a remembered artist id that names someone else is dropped with what it brought (MUSIC-49)", async () => {
  const s = await setup();
  await s.enrich.run();
  const [bo] = await s.k.db.db.select().from(artist).where(eq(artist.name, "Bo Lind"));
  const boId = bo?.id ?? "";
  // As if an older scan had given "Bo Lind" Ada Vale's id from a wrong tag: enrichment remembered it.
  await s.k.db.db
    .insert(artistInfo)
    .values({ artistId: boId, mbid: IDS.ada, bio: "Ada Vale is a made-up ambient musician." })
    .onConflictDoUpdate({
      target: artistInfo.artistId,
      set: { mbid: IDS.ada, bio: "Ada Vale is a made-up ambient musician." },
    });
  await s.k.db.db.insert(artistDiscography).values({
    artistId: boId,
    releaseGroupMbid: IDS.longRoom,
    title: "The Long Room",
    type: "album",
    seenAt: new Date(),
  });
  await s.k.db.db
    .update(enrichItem)
    .set({ status: "queued", nextAt: new Date(0) })
    .where(eq(enrichItem.refId, boId));
  await s.enrich.run();
  expect(await s.k.db.db.select().from(artistInfo).where(eq(artistInfo.artistId, boId))).toEqual([]);
  expect(await s.k.db.db.select().from(artistDiscography).where(eq(artistDiscography.artistId, boId))).toEqual([]);
  // Ada Vale's own remembered id fits her name and stays.
  expect((await s.k.db.db.select().from(artistInfo).where(eq(artistInfo.mbid, IDS.ada))).length).toBe(1);
});

t("AcoustID only with a key, only for tracks without a MusicBrainz ID", async () => {
  // A stand-in fpcalc that prints a fixed fingerprint (sh takes the real arguments as $0, $1…).
  const s = await setup({
    acoustid: "secret-key",
    fpcalc: ["sh", "-c", `echo '{"duration": 2, "fingerprint": "AQAA"}'`],
  });
  await s.enrich.run();
  const matched = await s.k.db.db.select().from(trackInfo);
  expect(matched.length).toBeGreaterThan(0);
  expect(matched.every((m) => m.recordingMbid === IDS.recording)).toBe(true);
  const ac = s.net.to(ACOUSTID);
  expect(ac.every((c) => c.body.includes("client=secret-key") && !c.url.includes("secret-key"))).toBe(true);
});

test("match helpers: edition labels, release types, artist picks", () => {
  expect(fitsArtist({ name: "Koji Kondo", "sort-name": "Kondo, Koji" }, "Nintendo")).toBe(false);
  expect(fitsArtist({ name: "Koji Kondo", aliases: [{ name: "近藤浩治" }] }, "近藤浩治")).toBe(true);
  expect(fitsArtist({ name: "The Beatles", "sort-name": "Beatles, The" }, "Beatles")).toBe(true);
  expect(editionOf("The Long Room (Deluxe Edition)")).toEqual({ base: "The Long Room", label: "Deluxe Edition" });
  expect(releaseType("EP", ["Live"])).toBe("live");
  expect(releaseType("Album", ["Soundtrack"])).toBe("soundtrack");
  expect(pickArtist({ artists: [{ id: IDS.ada, name: "Ada Vale", score: 100 }] }, "ADA VALE")).toBe(IDS.ada);
});

test("Commons: the thumbnail and credit of an imageinfo answer, only on Wikimedia's own hosts", () => {
  expect(commonsInfo(COMMONS_ADA)).toEqual({
    imageUrl:
      "https://thumb.wikimedia.org/wikipedia/commons/thumb/a/ab/Ada_Vale_2023.jpg/960px-Ada_Vale_2023.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail",
    url: "https://commons.wikimedia.org/wiki/File:Ada_Vale_2023.jpg",
    author: "Jane Roe & Ola Nord",
    license: "CC BY-SA 4.0",
  });
  const page = COMMONS_ADA.query.pages[0];
  const with_ = (ii: Record<string, unknown>) => ({
    query: { pages: [{ ...page, imageinfo: [{ ...page?.imageinfo[0], ...ii }] }] },
  });
  expect(commonsInfo(with_({ thumburl: "https://evil.example/x.jpg" }))).toBeNull();
  // An original smaller than the width comes from upload.wikimedia.org.
  const small = "https://upload.wikimedia.org/wikipedia/commons/a/ab/Ada_Vale_2023.jpg";
  expect(commonsInfo(with_({ thumburl: undefined, url: small }))?.imageUrl).toBe(small);
  expect(commonsInfo(with_({ descriptionurl: "javascript:alert(1)" }))).toBeNull();
  expect(commonsInfo(with_({ extmetadata: {} }))).toMatchObject({ author: null, license: null });
  expect(commonsInfo({ query: { pages: [{ title: "File:Gone.jpg", missing: true }] } })).toBeNull();
  expect(plainText("<b>A&nbsp;B</b> &lt;c&gt; &#x263A;")).toBe("A B <c> \u263A");
});
