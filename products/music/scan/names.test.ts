import { expect, test } from "bun:test";
import { isVarious, makeSplitter, norm, otherPerson, sortKey, splitGenres, unlabel } from "./names.ts";

const s = makeSplitter(["Zig & Zag"]);
const credits = (artist: string, title = "T", legacy = false, values = [artist]) =>
  s.credits(values, artist, title, legacy);

test("norm ignores case, accents and punctuation, and keeps punctuation-only names", () => {
  expect(norm("Beyoncé")).toBe(norm("BEYONCE"));
  expect(norm("Guns N' Roses")).toBe("guns n roses");
  expect(norm("  The   Long\tRoom ")).toBe("the long room");
  expect(norm("!!!")).toBe("!!!");
  expect(sortKey("The Beatles")).toBe("beatles");
  expect(sortKey("The")).toBe("the");
});

test("feat. in every spelling gives featured artists", () => {
  expect(credits("Northwind feat. Ada Vale")).toMatchObject({ main: ["Northwind"], featured: ["Ada Vale"] });
  expect(credits("Northwind ft. Bo Lind & Ada Vale")).toMatchObject({
    main: ["Northwind"],
    featured: ["Bo Lind", "Ada Vale"],
  });
  expect(credits("Northwind (Featuring Bo Lind, Ada Vale and Kit)")).toMatchObject({
    main: ["Northwind"],
    featured: ["Bo Lind", "Ada Vale", "Kit"],
  });
  expect(credits("Northwind", "Paper Boats (feat. Bo Lind)")).toMatchObject({
    main: ["Northwind"],
    featured: ["Bo Lind"],
  });
  expect(credits("Northwind", "Paper Boats [ft. Bo Lind] (Live)").featured).toEqual(["Bo Lind"]);
  expect(credits("Northwind", "Paper Boats feat. Bo Lind").featured).toEqual(["Bo Lind"]);
  // The same person in artist and title is credited once; a main artist is not also featured.
  expect(credits("A feat. B", "Song (feat. B & A)")).toMatchObject({ main: ["A"], featured: ["B"] });
  expect(credits("Daft Punk").featured).toEqual([]);
  expect(credits("Loft Party")).toMatchObject({ main: ["Loft Party"], featured: [] });
});

test("main artists are split on ';' and ' / ' (and ',' when the mapping says so)", () => {
  expect(credits("Volt/Amp").main).toEqual(["Volt/Amp"]);
  expect(credits("A; B / C").main).toEqual(["A", "B", "C"]);
  expect(credits("Kit & Caboodle").main).toEqual(["Kit & Caboodle"]);
  // The default splitter (the one behind the ID keys) leaves a comma alone; the mapping's own separators cut at it.
  expect(credits("Last, First").main).toEqual(["Last, First"]);
  const tidal = makeSplitter([], [";", " / ", ","]);
  expect(tidal.credits(["Arcane, League Of Legends"], undefined, "T", false).main).toEqual([
    "Arcane",
    "League Of Legends",
  ]);
  expect(tidal.credits(["Earth, Wind & Fire, Kit"], undefined, "T", false).main).toEqual(["Earth, Wind & Fire", "Kit"]);
  expect(tidal.list(["Ada Vale, Bo Lind"])).toEqual(["Ada Vale", "Bo Lind"]);
  expect(tidal.credits(["Tyler, The Creator"], undefined, "T", false).main).toEqual(["Tyler, The Creator"]);
});

test("exceptions stay whole, also after feat. and in ID3v2.3", () => {
  expect(credits("X feat. Simon & Garfunkel & Y").featured).toEqual(["Simon & Garfunkel", "Y"]);
  expect(credits("X feat. Earth, Wind & Fire").featured).toEqual(["Earth, Wind & Fire"]);
  expect(credits("X feat. Zig & Zag").featured).toEqual(["Zig & Zag"]);
  expect(credits("X feat. Echo & the Bunnymen").featured).toEqual(["Echo & the Bunnymen"]);
  expect(credits("Little Feat").main).toEqual(["Little Feat"]);
  expect(credits("Yusuf / Cat Stevens").main).toEqual(["Yusuf / Cat Stevens"]);
  // ID3v2.3: the tag reader has already cut at every slash.
  expect(credits("AC", "T", true, ["AC", "DC"]).main).toEqual(["AC/DC"]);
  expect(credits("A B", "T", true, ["A B", "C D"]).main).toEqual(["A B", "C D"]);
});

test("a multi-value tag is final; the display string says who is featured", () => {
  expect(s.credits(["Kit & Caboodle", "Bo Lind"], "Kit & Caboodle feat. Bo Lind", "T", false)).toMatchObject({
    main: ["Kit & Caboodle"],
    featured: ["Bo Lind"],
  });
  expect(s.credits(["A", "B"], "A", "T", false)).toMatchObject({ main: ["A", "B"], featured: [] });
});

test("lists, genres and various artists", () => {
  expect(s.list(["A; B", "AC/DC"])).toEqual(["A", "B", "AC/DC"]);
  expect(splitGenres(["Rock;Electronic", "rock", "Hip-Hop/Rap"])).toEqual(["Rock", "Electronic", "Hip-Hop", "Rap"]);
  expect(isVarious("Various Artists")).toBe(true);
  expect(isVarious("VA")).toBe(true);
  expect(isVarious("Artisti Vari")).toBe(true);
  expect(isVarious("Vario")).toBe(false);
});

test("a comma splits only before a space (MUSIC-49)", () => {
  const tidal = makeSplitter([], [";", " / ", ", "]);
  const main = (a: string) => tidal.credits([a], a, "T", false).main;
  expect(main("10,000 Maniacs")).toEqual(["10,000 Maniacs"]);
  expect(main("A,B")).toEqual(["A,B"]);
  expect(main("Chris Brown, Davido")).toEqual(["Chris Brown", "Davido"]);
  expect(tidal.list(["10,000 Maniacs; Ada Vale"])).toEqual(["10,000 Maniacs", "Ada Vale"]);
  expect(credits("X feat. 10,000 Maniacs").featured).toEqual(["10,000 Maniacs"]);
});

test("role labels leave the name; a labelled artist next to a plain one moves to its role", () => {
  const tidal = makeSplitter([], [";", " / ", ", "]);
  const c = (a: string) => tidal.credits([a], a, "T", false);
  expect(c("Evan Call, Performed by: Budapest Scoring Orchestra")).toEqual({
    main: ["Evan Call"],
    featured: [],
    roles: [{ name: "Budapest Scoring Orchestra", role: "performer", detail: "" }],
  });
  expect(c("Chorus: Evan Call")).toEqual({ main: ["Evan Call"], featured: [], roles: [] });
  expect(c("A, conductor: B, FEATURING: C").roles).toEqual([{ name: "B", role: "conductor", detail: "" }]);
  expect(c("A, Featuring: C").featured).toEqual(["C"]);
  expect(tidal.list(["Chorus: Evan Call"])).toEqual(["Evan Call"]);
  // Only a known label at the start, followed by a name.
  expect(unlabel("Choir: The Sixteen")).toEqual({ name: "The Sixteen", role: "performer", detail: "choir" });
  expect(unlabel("Re: Stacks").role).toBeUndefined();
  expect(unlabel("Chorus:").name).toBe("Chorus:");
  expect(unlabel("Orchestra Baobab").name).toBe("Orchestra Baobab");
});

test("a sort name of another person: no shared word, both in Latin script", () => {
  expect(otherPerson("Nintendo", "Kondo, Koji")).toBe(true);
  expect(otherPerson("Koji Kondo", "Kondo, Koji")).toBe(false);
  expect(otherPerson("The Beatles", "Beatles, The")).toBe(false);
  expect(otherPerson("Céline Dion", "Dion, Celine")).toBe(false);
  expect(otherPerson("宇多田ヒカル", "Utada, Hikaru")).toBe(false);
  // Stylised names are the same person as their plain sort name.
  expect(otherPerson("P!nk", "Pink")).toBe(false);
  expect(otherPerson("Ke$ha", "Kesha")).toBe(false);
  expect(otherPerson("MØ", "MO")).toBe(false);
  expect(otherPerson("Pink", "P!nk")).toBe(false);
  expect(otherPerson("Ke$ha", "Sebert, Kesha")).toBe(false);
});

test("an Oxford comma's & is not part of the last name; a name of its own may start with & or And", () => {
  const m = makeSplitter([], [";", " / ", ", "]);
  const main = (a: string) => m.credits([a], a, "T", false).main;
  expect(main("Hajime Wakai, Naoto Kubo, & Koji Kondo")).toEqual(["Hajime Wakai", "Naoto Kubo", "Koji Kondo"]);
  expect(main("Hajime Wakai; & Koji Kondo")).toEqual(["Hajime Wakai", "Koji Kondo"]);
  expect(main("& Juliet")).toEqual(["& Juliet"]);
  expect(main("Nitzer Ebb, And One")).toEqual(["Nitzer Ebb", "And One"]);
  expect(credits("A feat. B, & C").featured).toEqual(["B", "C"]);
  expect(m.list(["Wakai, Kubo, & Kondo"])).toEqual(["Wakai", "Kubo", "Kondo"]);
});
