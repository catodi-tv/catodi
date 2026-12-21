import { expect, test } from "bun:test";
import { clash, type Folders, folderChoices, inputs, picks, rootOf } from "./picker.ts";

const m = (rel: string) => `/srv/media/${rel}`;
const item = (rel: string, language: string | null = null, libraryId: string | null = null) => ({
  path: m(rel),
  language,
  libraryId,
});
const words = (s: { kind: string | null; language: string | null }) =>
  s.kind && s.language ? `${s.kind === "movies" ? "Filme" : "Serien"} · ${s.language.toUpperCase()}` : null;

/** The household, as the server answers it: twelve language folders grouped into six, plus trash and scripts. */
const household: Folders = {
  items: ["movies-nas", "tv-nas", "movies-one18T", "tv-one18T"].flatMap((r) => [
    item(r),
    ...["de", "en", "it"].map((l) => item(`${r}/${l}`, l)),
    item(`${r}/trash`),
    ...(r === "movies-nas" ? [item(`${r}/scripts`)] : []),
  ]),
  suggestions: (["movies", "tv"] as const).flatMap((kind) =>
    ["de", "en", "it"].map((l) => ({
      name: `${kind === "movies" ? "Movies" : "TV"} · ${l}`,
      kind,
      language: l,
      paths: [m(`${kind}-nas/${l}`), m(`${kind}-one18T/${l}`)],
    })),
  ),
};

test("the household: six suggestions ticked in the person's words; parents, trash and scripts offered unticked", () => {
  const list = picks(household, words);
  const on = list.filter((p) => p.on);
  expect(on.map((p) => p.name)).toEqual([
    "Filme · DE",
    "Filme · EN",
    "Filme · IT",
    "Serien · DE",
    "Serien · EN",
    "Serien · IT",
  ]);
  expect(on[0]?.shown).toEqual(["movies-nas/de", "movies-one18T/de"]);
  const off = list.filter((p) => !p.on).map((p) => p.shown[0]);
  expect(off).toContain("movies-nas");
  expect(off).toContain("movies-nas/trash");
  expect(off).toContain("movies-nas/scripts");
  expect(off).not.toContain("movies-nas/de"); // already in a suggestion
  expect(clash(list)).toBeNull();
  expect(inputs(list)).toHaveLength(6);
  expect(inputs(list)[0]).toEqual({
    name: "Filme · DE",
    language: "de",
    paths: [m("movies-nas/de"), m("movies-one18T/de")],
  });
});

test("names never start out clashing: four 'de' folders of unknown kind and an existing library's name", () => {
  const f: Folders = {
    items: ["a", "b"].flatMap((r) => [item(r), item(`${r}/de`, "de")]),
    suggestions: [{ name: "Filme · DE", kind: "movies", language: "de", paths: [m("a/de")] }],
  };
  const list = picks(f, words, ["filme · de"]);
  expect(list.map((p) => p.name)).toEqual(["Filme · DE 2", "a", "b", "b/de"]);
});

test("clash finds a name used twice, a blank one or an existing library's, among ticked picks only", () => {
  const list = picks(household, words);
  const renamed = list.map((p, i) => (i === 1 ? { ...p, name: " filme · de " } : p));
  expect(clash(renamed)).toBe("filme · de");
  expect(clash(list.map((p, i) => (i === 0 ? { ...p, name: "  " } : p)))).toBe("");
  expect(clash(list, ["Serien · IT"])).toBe("Serien · IT");
  // unticked picks never clash
  expect(clash(renamed.map((p, i) => (i === 1 ? { ...p, on: false } : p)))).toBeNull();
});

test("held folders are not offered; a library's change list ticks its own folders first", () => {
  const f: Folders = {
    items: [item("de", "de", "lb_1"), item("it", "it"), item("trash")],
    suggestions: [],
  };
  expect(picks(f, words).map((p) => p.shown[0])).toEqual(["it", "trash"]);
  expect(folderChoices([m("de")], f)).toEqual([
    { path: m("de"), shown: "de", on: true },
    { path: m("it"), shown: "it", on: false },
    { path: m("trash"), shown: "trash", on: false },
  ]);
  expect(rootOf([m("a/b"), m("a")])).toBe("/srv/media/");
});
