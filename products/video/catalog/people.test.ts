// Crew in enrich, the person route, people search and "Mehr wie das" against the fake TMDB (spec.md "People",
// "Related").
import { afterAll, expect, test } from "bun:test";
import { catalog as catalogRoutes, people as routes } from "@catodi/contract";
import { catalogueId, keys } from "@catodi/ids";
import { and, eq } from "drizzle-orm";
import { nameReach, otherCredits } from "./people.ts";
import { collection, collectionEntry, credit, externalId, textI18n, title } from "./schema.ts";
import { videoKit } from "./testkit.ts";

const k = await videoKit();
afterAll(() => k.close());

const GF = catalogueId("ti", keys.tmdb("movie", 238));
const AN = catalogueId("ti", keys.tmdb("movie", 28));
const INT = catalogueId("ti", keys.tmdb("movie", 77338));
const BRANDO = catalogueId("pe", keys.tmdb("person", 3084));
const COPPOLA = catalogueId("pe", keys.tmdb("person", 1776));

k.write(
  "de/Der Pate (1972) [tmdbid-238]/Der.Pate.1972.mkv",
  "de/Apocalypse Now (1979) [tmdbid-28]/Apocalypse.Now.1979.mkv",
  "de/Ziemlich beste Freunde (2011) [tmdbid-77338]/Ziemlich.beste.Freunde.2011.mkv",
  "it/Friends (1994) [tvdbid-79168]/Season 1/Friends.S01E01.mkv",
);
const de = await k.library("de", "de");
const it = await k.library("it", "it");
await k.scan(de.id);
await k.scan(it.id);
await k.refreshAll();
await k.catalog.daily(); // genre names
const viewer = await k.catalog.viewer(k.me());
const [friendsRow] = await k.db.db
  .select({ id: externalId.owner })
  .from(externalId)
  .where(and(eq(externalId.source, "tmdb"), eq(externalId.value, "tv:1668")));
const FRIENDS = friendsRow?.id ?? "";
const personCalls = () => k.fake.calls.filter((c) => c.includes("/3/person/")).length;

test("enrich keeps directors and writers (movies) and creators (series), nothing else of the crew", async () => {
  const gf = await k.catalog.title(viewer, GF);
  expect(gf?.crew.map((c) => `${c.job}:${c.name}`)).toEqual([
    "director:Francis Ford Coppola",
    "writer:Mario Puzo",
    "writer:Francis Ford Coppola",
  ]);
  expect(catalogRoutes.Title.parse(gf)).toBeTruthy();
  const friends = await k.catalog.title(viewer, FRIENDS);
  expect(friends?.crew.map((c) => `${c.job}:${c.name}`)).toEqual(["creator:David Crane", "creator:Marta Kauffman"]);
});

test("a person: details, bio in the viewer's language, library titles with roles, the rest to request", async () => {
  const p = await k.catalog.person(viewer, BRANDO);
  expect(p).toMatchObject({
    name: "Marlon Brando",
    department: "acting",
    birthday: "1924-04-03",
    deathday: "2004-07-01",
    birthplace: "Omaha, Nebraska, USA",
    bio: "Ein amerikanischer Schauspieler aus Omaha.",
    bioLanguage: "de",
    tmdb: 3084,
    credits: 4,
    photo: { url: "w185/brando.jpg" },
  });
  expect(p.inLibrary.map((c) => [c.title.id, c.character])).toEqual([
    [AN, "Colonel Walter E. Kurtz"],
    [GF, "Don Vito Corleone"],
  ]);
  expect(p.notInLibrary).toEqual([
    {
      subject: "tmdb:movie:702",
      kind: "movie",
      name: "A Streetcar Named Desire",
      year: 1951,
      poster: { url: "w342/streetcar.jpg", w: 342, h: 513 },
      character: "Stanley Kowalski",
      jobs: [],
      episodes: null,
    },
    expect.objectContaining({ subject: "tmdb:tv:9001", kind: "series", episodes: 1 }),
  ]);
  expect(routes.Person.parse(p)).toBeTruthy();
  const coppola = await k.catalog.person(viewer, COPPOLA);
  expect(coppola.inLibrary.map((c) => [c.title.id, c.jobs])).toEqual([
    [AN, ["director"]],
    [GF, ["director", "writer"]],
  ]);
  expect(coppola.notInLibrary.map((c) => [c.subject, c.jobs])).toEqual([["tmdb:movie:592", ["director"]]]);
  expect(coppola.bioLanguage).toBe("en");
});

test("TMDB is asked once per 14 days; a failed refetch keeps the cached details", async () => {
  const before = personCalls();
  await k.catalog.person(viewer, BRANDO);
  expect(personCalls()).toBe(before);
  k.tick(15 * 24 * 3600_000);
  k.fake.failNext(500);
  expect((await k.catalog.person(viewer, BRANDO)).birthday).toBe("1924-04-03");
  expect(personCalls()).toBe(before + 1);
  await k.catalog.person(viewer, BRANDO);
  expect(personCalls()).toBe(before + 2);
  await k.catalog.person(viewer, BRANDO);
  expect(personCalls()).toBe(before + 2);
});

test("a person the viewer sees no title of is not found; kids profiles get no titles to request", async () => {
  await expect(k.catalog.person({ ...viewer, libraries: [it.id] }, BRANDO)).rejects.toMatchObject({
    message: "catalog.not-found",
  });
  await expect(k.catalog.person({ ...viewer, kidsMaxAge: 12 }, BRANDO)).rejects.toMatchObject({
    message: "catalog.not-found",
  });
  const kids = await k.catalog.person({ ...viewer, kidsMaxAge: 16 }, BRANDO);
  expect(kids.inLibrary).toHaveLength(2);
  expect(kids.notInLibrary).toEqual([]);
  await expect(k.catalog.person(viewer, catalogueId("pe", keys.tmdb("person", 42)))).rejects.toMatchObject({
    message: "catalog.not-found",
  });
});

test("people search: visible credits only, a name word starting with the query first, then fame", async () => {
  expect(await k.catalog.people(viewer, "brando", 10)).toEqual([
    { id: BRANDO, name: "Marlon Brando", photo: { url: "w185/brando.jpg", w: 185, h: 278 }, titles: 2 },
  ]);
  expect((await k.catalog.people(viewer, "co", 10)).map((p) => p.name)).toEqual([
    // Both have a word starting with "co"; the director of the library's films is better known there than the cast member.
    "Francis Ford Coppola",
    "Courteney Cox",
  ]);
  for (const x of await k.catalog.people(viewer, "o", 20)) expect(routes.PersonSummary.parse(x)).toBeTruthy();
  expect(await k.catalog.people({ ...viewer, libraries: [it.id] }, "brando", 10)).toEqual([]);
  expect(await k.catalog.people(viewer, "100%_", 10)).toEqual([]);
  // One or two letters: a name word's start only, never the middle of a word ("ra" is in Brando and Francis).
  expect(await k.catalog.people(viewer, "ra", 10)).toEqual([]);
  expect((await k.catalog.people(viewer, "rand", 10)).map((p) => p.name)).toEqual(["Marlon Brando"]);
  expect((await k.catalog.people(viewer, "Fo", 10)).map((p) => p.name)).toEqual(["Francis Ford Coppola"]);
  // VAPP-7: spaces, punctuation and accents do not count ("di caprio" finds DiCaprio).
  for (const q of ["marlonbrando", "Mar-lon Brandó", "lon bran"])
    expect((await k.catalog.people(viewer, q, 10)).map((p) => p.name)).toEqual(["Marlon Brando"]);
});

test("nameReach: the query starts a name word; 2 when it reaches the last word (it names the person)", () => {
  expect(nameReach("Leonardo DiCaprio", "di caprio")).toBe(2);
  expect(nameReach("Leonardo DiCaprio", "dicaprio")).toBe(2);
  expect(nameReach("Tom Hanks", "tom hanks")).toBe(2);
  expect(nameReach("Brad Pitt", "brad pit")).toBe(2);
  expect(nameReach("Zoë Saldaña", "saldana")).toBe(2);
  expect(nameReach("Tom Hanks", "tom")).toBe(1);
  expect(nameReach("Leonardo DiCaprio", "leonardo")).toBe(1);
  expect(nameReach("Tom Hanks", "anks")).toBe(0);
  expect(nameReach("Tom Hanks", "")).toBe(0);
});

test("people search counts the library titles of the cached TMDB credits, as the person page does", async () => {
  // A title whose own cast list lacks him (a guest role): the person page finds it through his TMDB credits.
  const [gone] = await k.db.db
    .delete(credit)
    .where(and(eq(credit.personId, BRANDO), eq(credit.titleId, AN)))
    .returning();
  try {
    expect((await k.catalog.person(viewer, BRANDO)).inLibrary).toHaveLength(2);
    expect((await k.catalog.people(viewer, "brando", 10))[0]?.titles).toBe(2);
  } finally {
    if (gone) await k.db.db.insert(credit).values(gone);
  }
});

test('"Mehr wie das": collection, then cast, then director, then genre, each with its reason', async () => {
  await k.db.db.insert(collection).values({ id: "co_manual0000000001", source: "manual" });
  await k.db.db
    .insert(textI18n)
    .values({ owner: "co_manual0000000001", lang: "en", name: "Abend", checked: new Date() });
  await k.db.db.insert(collectionEntry).values([
    { collectionId: "co_manual0000000001", titleId: GF, order: 0, position: 1024 },
    { collectionId: "co_manual0000000001", titleId: FRIENDS, order: 0, position: 2048 },
  ]);
  const r = await k.catalog.related(viewer, GF);
  expect(r.map((x) => [x.title.id, x.why])).toEqual([
    [FRIENDS, { kind: "collection", name: "Abend" }],
    [AN, { kind: "cast", name: "Marlon Brando" }],
    [INT, { kind: "genre", name: "Drama" }],
  ]);
  for (const x of r) expect(routes.RelatedCard.parse(x)).toBeTruthy();
  const an = await k.catalog.related(viewer, AN);
  expect(an.map((x) => [x.title.id, x.why.kind])).toEqual([
    [GF, "cast"],
    [INT, "genre"],
  ]);
  expect((await k.catalog.related({ ...viewer, libraries: [de.id] }, GF)).map((x) => x.title.id)).toEqual([AN, INT]);
  await expect(k.catalog.related({ ...viewer, libraries: [it.id] }, GF)).rejects.toMatchObject({
    message: "catalog.not-found",
  });
});

test("not in the library: no appearances as themselves, guest roles after the films and real roles", () => {
  const c = (name: string, kind: "movie" | "tv", character: string | null, popularity: number, episodes = 0) => ({
    kind,
    tmdb: popularity,
    name,
    year: 2000,
    poster: null,
    character,
    jobs: [] as ("director" | "writer" | "creator")[],
    episodes: episodes || null,
    popularity,
  });
  const credits = [
    c("Late Show", "tv", "Self - Guest", 90, 3),
    c("Sitcom", "tv", "Bob", 80, 1),
    c("Film", "movie", "Jim", 10),
    c("Docu", "movie", "Himself", 50),
    c("Drama", "tv", "Ann", 20, 10),
    { ...c("Own show", "tv", null, 5), jobs: ["creator" as const] },
  ];
  expect(otherCredits(credits).map((x) => x.name)).toEqual(["Drama", "Film", "Own show", "Sitcom"]);
});

test("VAPP-8: shared cast counts for the top-billed only, in a title of a shared genre", async () => {
  const kinds = async () => (await k.catalog.related(viewer, GF)).map((x) => [x.title.id, x.why.kind]);
  const before = await kinds();
  expect(before).toContainEqual([AN, "cast"]);
  const [an] = await k.db.db.select().from(title).where(eq(title.id, AN));
  // No genre in common: the shared actor alone does not make it alike (the same director still does).
  await k.db.db
    .update(title)
    .set({ genreIds: [99999] })
    .where(eq(title.id, AN));
  expect(await kinds()).not.toContainEqual([AN, "cast"]);
  await k.db.db
    .update(title)
    .set({ genreIds: an?.genreIds ?? [] })
    .where(eq(title.id, AN));
  // Billed below the top 5 in this title: no reason either.
  const brando = and(eq(credit.titleId, GF), eq(credit.personId, BRANDO), eq(credit.role, "cast"));
  const [c] = await k.db.db.select().from(credit).where(brando);
  await k.db.db.update(credit).set({ order: 7 }).where(brando);
  expect(await kinds()).not.toContainEqual([AN, "cast"]);
  await k.db.db
    .update(credit)
    .set({ order: c?.order ?? 0 })
    .where(brando);
  expect(await kinds()).toEqual(before);
});
