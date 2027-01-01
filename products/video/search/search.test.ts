import { afterAll, expect, test } from "bun:test";
import { normaliseName } from "@catodi/ids";
import { and, eq, isNull } from "drizzle-orm";
import type { Viewer } from "../catalog/index.ts";
import { alias, credit, personV, textI18n, title, titleLanguage } from "../catalog/schema.ts";
import { videoKit } from "../catalog/testkit.ts";
import { createSearch, fold, PLOTS, rrf, strongFirst, swaps, whyOf } from "./search.ts";

const kit = await videoKit({ token: false });
afterAll(() => kit.close());
// Someone here reads Italian and Spanish, a library is French; the viewer reads German and English.
const languages = async () => ["de", "en", "es", "fr", "it"];
const search = createSearch({ db: kit.db, catalog: { ...kit.catalog, languages } });

const at = new Date("2026-11-24T10:00:00Z");
let n = 0;
async function seed(t: {
  kind?: "movie" | "series";
  names: [lang: string | null, name: string][];
  overview?: [lang: string, text: string];
  langs: string[];
  ratings?: Record<string, string>;
  libraries?: string[];
  popularity?: number;
}) {
  const id = `ti_${String(++n).padStart(16, "0")}`;
  await kit.db.db.insert(title).values({
    id,
    kind: t.kind ?? "movie",
    year: 2000 + n,
    addedAt: at,
    libraries: t.libraries ?? ["lb_1"],
    ratings: t.ratings ?? {},
    popularity: t.popularity,
  });
  if (t.names.length)
    await kit.db.db.insert(alias).values(
      t.names.map(([lang, name], i) => ({
        titleId: id,
        lang,
        kind: i === 0 ? ("original" as const) : ("translation" as const),
        name,
        normalised: normaliseName(name),
      })),
    );
  const texts = new Map<string, { name?: string; overview?: string }>();
  for (const [l, name] of t.names) if (l) texts.set(l, { name });
  if (t.overview) texts.set(t.overview[0], { ...texts.get(t.overview[0]), overview: t.overview[1] });
  for (const [lang, x] of texts)
    await kit.db.db.insert(textI18n).values({ owner: id, lang, name: x.name, overview: x.overview, checked: at });
  if (t.langs.length)
    await kit.db.db.insert(titleLanguage).values(t.langs.map((lang) => ({ titleId: id, lang, items: 1 })));
  return id;
}

const papa = await seed({
  names: [
    ["de", "Plötzlich Papa"],
    ["fr", "Demain tout commence"],
  ],
  overview: [
    "de",
    "Ein Löwenbändiger wird über Nacht Vater einer Tochter und zieht mit ihr nach London. Papa sein lernt er.",
  ],
  langs: ["de"],
  ratings: { DE: "6" },
});
const papaJoe = await seed({ names: [["en", "Papa"]], langs: ["en"], ratings: { DE: "16" } });
const garden = await seed({
  names: [
    ["ja", "雨の庭園"],
    ["it", "Il Giardino della Pioggia"],
    ["en", "The Garden of Rain"],
  ],
  overview: ["it", "Un ragazzo che sogna di disegnare scarpe incontra una donna misteriosa nei giardini."],
  langs: ["it"],
  ratings: { DE: "0" },
});
const show = await seed({ kind: "series", names: [["en", "Garden Party"]], langs: [] });
const deerHunter = await seed({
  names: [
    ["en", "The Deer Tracker"],
    ["de", "Die Fährte im Schnee"],
  ],
  langs: ["en"],
  libraries: ["lb_2"],
});
const pate = await seed({
  names: [
    ["en", "The Patriarch Part II"],
    ["de", "Der Pate – Teil II"],
  ],
  langs: ["en"],
});
const bambi = await seed({
  names: [["en", "Bambi"]],
  overview: ["en", "A young deer grows up in the forest."],
  langs: ["en"],
});
const matrix = await seed({ names: [["en", "The Matrix"]], langs: ["en"] });
const reloaded = await seed({
  names: [["en", "The Matrix Reloaded"]],
  overview: ["en", "Neo and the rebels fight the machines of the Matrix."],
  langs: ["en"],
});
const legend = await seed({
  names: [["en", "The Ballad of 1912"]],
  overview: ["en", "A pianist plays a matrix of notes he found and never leaves the ship."],
  langs: ["en"],
});
const leben = await seed({ names: [["de", "Leben"]], langs: ["de"] });
const anderen = await seed({
  names: [
    ["de", "Das Leben ist schön"],
    ["it", "La vita è bella"],
  ],
  overview: ["de", "Ein Vater schützt das Leben seines Sohnes im Lager mit einem Spiel."],
  langs: ["de"],
});
const lenin = await seed({
  names: [["de", "Good Bye, Lenin!"]],
  overview: ["de", "Um das Leben seiner kranken Mutter zu schützen, lässt ein Sohn die DDR weiterleben."],
  langs: ["de"],
});

const summerhouse = await seed({ names: [["de", "Sommerhaus"]], langs: ["de"] });
const summerLake = await seed({
  names: [["de", "Sommerhaus am See"]],
  overview: ["de", "Eine Familie verbringt den Sommer im alten Sommerhaus."],
  langs: ["de"],
});
// A release file named like the other title: its file alias must not make this one an exact match.
await kit.db.db.insert(alias).values({
  titleId: summerLake,
  lang: null,
  kind: "file",
  name: "Sommerhaus",
  normalised: normaliseName("Sommerhaus"),
});

// LIB-13 (tour V9-V11): TMDB-like aliases. Many titles carry a foreign name with a word close to a typo of "dune".
const dune = await seed({
  names: [
    ["en", "Dune"],
    ["az", "Dune: Birinci Hissə"],
    ["tr", "Dune: Çöl Gezegeni"],
  ],
  langs: ["en"],
});
const duneTwo = await seed({
  names: [
    ["en", "Dune: Part Two"],
    ["az", "Dune: İkinci Hissə"],
  ],
  langs: ["en"],
});
const noise = [
  await seed({
    names: [
      ["en", "Thunder Weeks"],
      ["cs", "Bouřlivé dny"],
    ],
    langs: ["en"],
  }),
  await seed({
    names: [
      ["en", "The Outing"],
      ["pl", "Złe dni"],
    ],
    langs: ["en"],
  }),
  await seed({
    names: [
      ["en", "Upper 2 Lower"],
      ["cs", "Až na dno"],
    ],
    langs: ["en"],
  }),
  await seed({
    names: [
      ["en", "Wrath of Rivers"],
      ["hr", "Dnevi besa"],
    ],
    langs: ["en"],
  }),
];
const captain = await seed({
  names: [
    ["en", "Captain Phillips"],
    ["es", "Capitán Phillips"],
  ],
  langs: ["en"],
});
const kingdom = await seed({ names: [["en", "Harbour of Embers"]], langs: ["en"] });
const kingdon = await seed({
  names: [
    ["en", "Crusaders"],
    ["pl", "Harbous of Embern"],
  ],
  langs: ["en"],
});

// VAPP-6/7: a person with films whose names and plots never mention them, and TMDB-like loose aliases and plots.
const wolf = await seed({ names: [["en", "The Wolf of Wall Street"]], langs: ["en"], popularity: 50 });
const catchMe = await seed({ names: [["en", "Catch Me If You Can"]], langs: ["en"], popularity: 30 });
const gangs = await seed({ names: [["en", "Gangs of New York"]], langs: ["en"], popularity: 90 });
const heist = await seed({
  kind: "series",
  names: [
    ["en", "Money Heist"],
    ["en", "La casa di carta"],
  ],
  langs: ["es"],
});
const goat = await seed({
  names: [["en", "Goat"]],
  overview: ["it", "Una capra sale sul tetto di una casa a Capri."],
  langs: ["en"],
});
const edge = await seed({
  names: [
    ["en", "Edge of Tomorrow"],
    ["pt", "No Limite do Amanhã: Viva, Morra, Repita"],
  ],
  langs: ["en"],
});
const gomorrah = await seed({ kind: "series", names: [["it", "Gomorrah"]], langs: ["it"] });
await kit.db.db.insert(personV).values([
  { id: "pe_0000000000000leo", name: "Leonardo DiCaprio" },
  { id: "pe_0000000000000tom", name: "Tom Sizemore" },
]);
await kit.db.db.insert(credit).values([
  { titleId: wolf, personId: "pe_0000000000000leo", role: "cast", order: 0 },
  { titleId: catchMe, personId: "pe_0000000000000leo", role: "cast", order: 1 },
  { titleId: gangs, personId: "pe_0000000000000leo", role: "cast", order: 8 },
  { titleId: heist, personId: "pe_0000000000000tom", role: "cast", order: 0 },
]);

// AND-6: an unmatched series known only by its file name, among titles with a foreign alias starting with the query.
const pingu = await seed({ kind: "series", names: [], langs: ["it"] });
await kit.db.db
  .insert(alias)
  .values({ titleId: pingu, lang: null, kind: "file", name: "Pingu", normalised: normaliseName("Pingu") });
const penguins = [
  await seed({
    names: [
      ["en", "Penguin Island"],
      ["es", "El Pingüino"],
    ],
    langs: ["en"],
  }),
  await seed({
    names: [
      ["en", "Dancing Penguins"],
      ["es", "Happy Feet: El pingüino"],
    ],
    langs: ["en"],
  }),
];

// Names TMDB has in languages nobody here uses: Vietnamese, Turkish, and an alternative title without a language.
const tide = await seed({
  names: [
    ["en", "The Long Tide"],
    ["vi", "Máu và Muối"],
    ["tr", "Dünya Kıyısı"],
    [null, "Zqort Tides"],
  ],
  langs: ["en"],
});
await kit.db.db
  .update(alias)
  .set({ kind: "alternative" })
  .where(and(eq(alias.titleId, tide), isNull(alias.lang)));
const maude = await seed({ names: [["en", "Maude's Orchard"]], langs: ["en"] });
const dunmore = await seed({ names: [["en", "Dunmore Pier"]], langs: ["en"] });
const thanh = await seed({ names: [["vi", "Thành Phố Muối"]], langs: ["vi"] });
// Twelve films whose plot has the word a series is named after.
const buddies = await seed({ kind: "series", names: [["en", "Buddies"]], langs: ["en"] });
const plots: string[] = [];
for (let i = 0; i < 12; i++)
  plots.push(
    await seed({
      names: [["en", `Chapter ${String.fromCharCode(65 + i).repeat(5)}`]],
      overview: ["en", "Two buddies row to a lighthouse."],
      langs: ["en"],
    }),
  );

const viewer: Viewer = {
  personId: "us_1",
  libraries: null,
  kidsMaxAge: null,
  textLangs: ["de", "en"],
  audioLangs: ["de", "en"],
  chips: ["de", "en"],
  country: "DE",
  device: "web",
};
const ids = async (q: string, o: Partial<Parameters<typeof search.search>[2]> = {}, v = viewer) =>
  (await search.search(v, q, { langs: [], limit: 20, ...o })).items.map((c) => c.id);

test("fold matches the generated alias column", async () => {
  expect(fold(normaliseName("Plötzlich Straße"))).toBe(fold(normaliseName("Ploetzlich Strasse")));
  const rows = await kit.db.db.select({ n: alias.normalised, f: alias.folded }).from(alias);
  for (const r of rows) expect(r.f).toBe(fold(r.n));
});

test('"ploetzlich" finds "Plötzlich Papa"', async () => {
  expect((await ids("ploetzlich"))[0]).toBe(papa);
  expect((await ids("Plötzlich"))[0]).toBe(papa);
});

test("a title is found by a name in another language, with a typo too", async () => {
  expect((await ids("The Garden of Rain"))[0]).toBe(garden);
  expect((await ids("giardino"))[0]).toBe(garden);
  expect(await ids("Demain tout commence")).toContain(papa);
  expect((await ids("Plotzlik Papa"))[0]).toBe(papa);
});

test("an overview word finds its title, stemmed and unaccented in the overview's language", async () => {
  expect(await ids("Tochter")).toEqual([papa]);
  expect(await ids("Lowenbandiger")).toEqual([papa]);
  expect(await ids("giardino misterioso")).toEqual([garden]);
});

test("an exact name ranks above a name word that the overview also has", async () => {
  // "Plötzlich Papa" is found by both lists, but the exact "Papa" stays first (LIB-13).
  expect(await ids("papa")).toEqual([papaJoe, papa]);
  expect(rrf([["a", "b"], ["b"]])).toEqual(["b", "a"]);
});

test('LIB-13: "matrix" ranks The Matrix films above a title whose overview only mentions it', async () => {
  // Same tier: the fused order lifts Reloaded (name and overview) above The Matrix; the overview-only hit is last.
  expect(await ids("matrix")).toEqual([reloaded, matrix, legend]);
  // The exact name beats a longer name that the overview also has.
  expect(await ids("the matrix")).toEqual([matrix, reloaded, legend]);
});

test("LIB-13: German: exact name, then a name word, then the overview-only hit", async () => {
  expect(await ids("leben")).toEqual([leben, anderen, lenin]);
  expect((await ids("das leben ist schon"))[0]).toBe(anderen);
});

test("a file alias never counts as an exact name: the title's own exact name ranks first", async () => {
  expect(await ids("sommerhaus")).toEqual([summerhouse, summerLake]);
});

test("short queries match the start of a word", async () => {
  expect(await ids("pl")).toEqual([papa]);
  expect((await ids("ga")).toSorted()).toEqual([garden, show, gangs].toSorted());
});

test("kind filters; chips move hits into otherLanguages; language-unknown titles always show", async () => {
  expect(await ids("garden", { kind: "series" })).toEqual([show]);
  const r = await search.search(viewer, "garden", { langs: ["de"], limit: 20 });
  expect(r.items.map((c) => c.id)).toEqual([show]);
  expect(r.otherLanguages).toEqual({ count: 1, langs: ["it"] });
  const all = await search.search(viewer, "garden", { langs: [], limit: 20 });
  expect(all.otherLanguages.count).toBe(0);
  expect(all.items).toHaveLength(2);
});

test("kids profiles and library limits never see a hidden title", async () => {
  expect(await ids("papa", {}, { ...viewer, kidsMaxAge: 12 })).toEqual([papa]);
  expect(await ids("papa", {}, { ...viewer, libraries: ["lb_other"] })).toEqual([]);
});

test("limit caps items; nothing found is an empty list", async () => {
  expect(await ids("papa", { limit: 1 })).toEqual([papaJoe]);
  expect(await search.search(viewer, "zzzzqqq", { langs: [], limit: 20 })).toEqual({
    items: [],
    otherLanguages: { count: 0, langs: [] },
    people: [],
  });
  expect(await ids("!!!")).toEqual([]);
});

test('"deer" finds The Deer Tracker, then overview hits; "Der Pate" only when nothing better matches', async () => {
  expect(await ids("deer")).toEqual([deerHunter, bambi]);
  expect(await ids("Tracker")).toEqual([deerHunter]);
  // Without The Deer Tracker in view, the loose name hit is the best there is and stays.
  expect(await ids("deer", {}, { ...viewer, libraries: ["lb_1"] })).toEqual([pate, bambi]);
});

test("strongFirst keeps strong name hits in order, then overview hits, and drops weak name-only hits", () => {
  const cards = ["a", "b", "c", "d"].map((id) => ({ id }));
  const byName = [
    { id: "a", ws: 1 },
    { id: "b", ws: 0.5 },
    { id: "c", ws: 0.5 },
  ];
  expect(strongFirst(cards, byName, ["d", "c"]).map((c) => c.id)).toEqual(["a", "c", "d"]);
  expect(strongFirst(cards.slice(1), byName, []).map((c) => c.id)).toEqual(["b", "c"]);
  // Every card comes from a list; one with no name hit and no overview hit has nothing to show for.
  expect(strongFirst(cards, [], ["d"]).map((c) => c.id)).toEqual(["d"]);
  // Within the strong hits, the tier wins over the fused order: an exact name before a word match.
  const tiered = [
    { id: "a", ws: 1, tier: 1 },
    { id: "b", ws: 1, tier: 0 },
  ];
  expect(strongFirst(cards, tiered, ["d"]).map((c) => c.id)).toEqual(["b", "a", "d"]);
});

test("why it matched: another name of the title, or the plot words, never the card's own name", async () => {
  const hit = async (q: string, id: string) =>
    (await search.search(viewer, q, { langs: [], limit: 20 })).items.find((c) => c.id === id);
  // A name in another language than the card's: "Il Giardino della Pioggia" is not what the card (German/English) says.
  expect((await hit("giardino della pioggia", garden))?.why).toEqual({
    kind: "title",
    text: "Il Giardino della Pioggia",
  });
  // The card's own name is no reason.
  expect((await hit("plötzlich papa", papa))?.why).toBeNull();
  // Only the overview matched: a snippet with the words, the markers stripped.
  const why = (await hit("Löwenbändiger", papa))?.why;
  expect(why?.kind).toBe("overview");
  expect(why?.text).toContain("Löwenbändiger");
  expect(why?.text).not.toContain("<b>");
});

test("whyOf: same name is no reason; a snippet is cut and unmarked", () => {
  expect(whyOf("Der Pate", "Der Pate", undefined)).toBeNull();
  expect(whyOf("Der Pate", "Il padrino", undefined)).toEqual({ kind: "title", text: "Il padrino" });
  expect(whyOf("Der Pate", undefined, "… <b>Mafia</b> …")).toEqual({ kind: "overview", text: "… Mafia …" });
  expect(whyOf("Der Pate", undefined, undefined)).toBeNull();
});

test("the people come in the same answer as the titles (no second request whose row arrives late)", async () => {
  const asked: string[] = [];
  const withPeople = createSearch({
    db: kit.db,
    catalog: {
      cardsOf: kit.catalog.cardsOf,
      languages,
      people: async (_v, q, limit) => {
        asked.push(`${q}:${limit}`);
        return [{ id: "pe_0000000000000001", name: "Papa Smurf", photo: null, titles: 1 }];
      },
    },
  });
  const r = await withPeople.search(viewer, " papa ", { langs: [], limit: 20 });
  expect(r.people.map((p) => p.name)).toEqual(["Papa Smurf"]);
  expect(r.items.map((c) => c.id)).toContain(papa);
  expect(asked).toEqual(["papa:10"]);
});

test("LIB-13: swapped letters find the title; foreign aliases near the typo are dropped", async () => {
  expect(swaps("dnue")).toContain("dune");
  expect(swaps("teh")).toEqual([]);
  expect(await ids("Dnue")).toEqual([dune, duneTwo]);
  for (const id of noise) expect(await ids("Dnue")).not.toContain(id);
  expect((await ids("captian philips"))[0]).toBe(captain);
});

test("LIB-13: a fuzzy hit on a name in the viewer's languages ranks above a closer foreign alias", async () => {
  expect((await ids("harbous of embrs")).slice(0, 2)).toEqual([kingdom, kingdon]);
});

test('LIB-13: "Also known as" only when the hit came through another name', async () => {
  const why = async (q: string) =>
    Object.fromEntries((await search.search(viewer, q, { langs: [], limit: 20 })).items.map((c) => [c.id, c.why]));
  const exact = await why("Dune");
  expect(exact[dune]).toBeNull();
  expect(exact[duneTwo]).toBeNull();
  expect((await why("Dnue"))[dune]).toBeNull();
  expect((await why("captian philips"))[captain]).toBeNull();
  expect((await why("du"))[dune]).toBeNull();
  expect((await why("giardino"))[garden]).toEqual({ kind: "title", text: "Il Giardino della Pioggia" });
});

test("VAPP-6: a person's name finds their titles after real title matches, the starring ones first", async () => {
  for (const q of ["dicaprio", "di caprio", "Leonardo DiCaprio", "leonardo di-caprio"]) {
    const r = await search.search(viewer, q, { langs: [], limit: 20 });
    expect(r.people.map((p) => p.name)).toEqual(["Leonardo DiCaprio"]);
    // VAPP-7: no loose alias ("La casa di carta") or other-language plot ("capra", "Capri") next to them.
    expect(r.items.map((c) => c.id)).toEqual([wolf, catchMe, gangs]);
    expect(r.items[0]?.why).toEqual({ kind: "person", text: "Leonardo DiCaprio" });
  }
  // A first name alone does not name anyone: no one's titles.
  expect(await ids("leonardo")).toEqual([]);
  expect(await ids("tom")).not.toContain(heist);
  // A title named like the query still comes first.
  expect((await ids("wolf of wall street"))[0]).toBe(wolf);
});

test("VAPP-7: a fuzzy match on half the trigrams of a foreign alias is no hit", async () => {
  expect(await ids("gomorra")).toEqual([gomorrah]);
  expect(await ids("no limite do amanha viva morra repita")).toEqual([edge]);
});

test("AND-6: a title whose (file) name is the query comes first, and no chip hides it", async () => {
  expect(await ids("pingu")).toEqual([pingu, ...penguins]);
  const en = await search.search(viewer, "pingu", { langs: ["en"], limit: 20 });
  expect(en.items.map((c) => c.id)).toEqual([pingu, ...penguins]);
  // A real exact name still beats a file name that is the query (sommerhaus), and a chip still hides the rest.
  expect((await search.search(viewer, "garden", { langs: ["de"], limit: 20 })).otherLanguages.count).toBe(1);
  // Owner decision 12: a title's own name typed exactly shows with its language chip off (Leben is German only).
  expect((await search.search(viewer, "Leben", { langs: ["en"], limit: 20 })).items.map((c) => c.id)).toContain(leben);
});

test("one word of a name in a language nobody here uses is no hit; the whole name is, and never shown", async () => {
  expect(await ids("mau")).toEqual([maude]);
  expect(await ids("muoi")).toEqual([thanh]); // a film's original name always counts
  for (const q of ["ma", "zq", "zqort", "dunya", "birinci"]) expect(await ids(q)).not.toContain(tide);
  for (const q of ["Máu và Muối", "mau va mui", "dünya kıyısı", "zqort tides"]) {
    const [hit] = (await search.search(viewer, q, { langs: [], limit: 20 })).items;
    expect(hit).toMatchObject({ id: tide, why: null });
  }
  // Someone here reads Turkish: a word of that name counts, and is shown.
  const turkish = createSearch({ db: kit.db, catalog: { ...kit.catalog, languages: async () => ["en", "tr"] } });
  const [hit] = (await turkish.search(viewer, "dunya", { langs: [], limit: 20 })).items;
  expect(hit).toMatchObject({ id: tide, why: { kind: "title", text: "Dünya Kıyısı" } });
});

test('"dune" does not find every word that starts with "dun" (the swap "duen" folds to it)', async () => {
  expect(swaps("dune")).not.toContain("dun");
  expect(await ids("dune")).toEqual([dune, duneTwo]);
  expect(await ids("dunmore")).toEqual([dunmore]);
});

test("behind a clear name hit only the best plots follow; without one the plots are the answer", async () => {
  const named = await ids("buddies", { limit: 50 });
  expect(named[0]).toBe(buddies);
  expect(named).toHaveLength(1 + PLOTS);
  expect((await ids("lighthouse", { limit: 50 })).toSorted()).toEqual(plots.toSorted());
});
