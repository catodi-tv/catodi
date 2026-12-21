import { describe, expect, test } from "bun:test";
import {
  base32,
  CATALOGUE,
  type CataloguePrefix,
  catalogueId,
  copyId,
  hashSecret,
  type IdKeys,
  keys,
  newId,
  newSecret,
  normaliseName,
  PREFIXES,
  parseId,
  parseSecret,
  resolveId,
  type SecretKind,
  type TimePrefix,
} from "./index.ts";
import vectors from "./vectors.json";

// The frozen vectors (docs/specs/ids.md §8). A failure here means stored IDs would change: fix the code, not the file.
const fill = (v: number) => (b: Uint8Array) => b.fill(v);

describe("frozen vectors", () => {
  test.each(vectors.catalogue)("catalogue $key", ({ prefix, key, id }) => {
    expect(catalogueId(prefix as CataloguePrefix, key)).toBe(id);
    expect(parseId(id)).toBe(prefix as CataloguePrefix);
  });
  test.each(vectors.copy)("copy $edition $audioLang", ({ itemId, edition, audioLang, id }) => {
    expect(copyId(itemId, edition, audioLang)).toBe(id);
    expect(parseId(id)).toBe("cp");
  });
  test.each(vectors.time)("time $prefix $time", ({ prefix, time, randomByte, id }) => {
    expect(newId(prefix as TimePrefix, time, fill(randomByte))).toBe(id);
    expect(parseId(id)).toBe(prefix as TimePrefix);
  });
  test.each(vectors.secret)("secret $kind", ({ kind, randomByte, token, hash }) => {
    expect(newSecret(kind as SecretKind, fill(randomByte))).toBe(token);
    expect(hashSecret(token)).toBe(hash);
    expect(parseSecret(token)).toBe(kind as SecretKind);
  });
});

test("the time part is a ULID timestamp (public ULID spec example)", () => {
  expect(newId("jb", 1469918176385).slice(3, 13)).toBe("01aryz6s41");
});

test("base32 is Crockford's alphabet, left-padded", () => {
  expect(base32(new Uint8Array([0xff]))).toBe("7z");
  expect(base32(new Uint8Array(10).fill(0xff))).toBe("z".repeat(16));
});

test("time IDs sort by creation", () => {
  const a = newId("rq", 1_000);
  const b = newId("rq", 1_001);
  expect(a < b).toBe(true);
});

test("names normalise across accents, case and punctuation", () => {
  expect(normaliseName("  Amélie!  ")).toBe("amelie");
  expect(keys.name("AMELIE")).toBe(keys.name("Amélie"));
  expect(normaliseName("Leon: The Professional")).toBe("leon the professional");
  expect(() => keys.name("!!!")).toThrow();
});

test("keys refuse malformed input", () => {
  expect(() => keys.imdb("0068646")).toThrow();
  expect(keys.imdb(" TT0068646 ")).toBe("imdb:tt0068646");
  expect(() => keys.fp("abc")).toThrow();
  expect(() => keys.tmdb("movie", -1)).toThrow();
  expect(() => keys.tmdb("movie", 1.5)).toThrow();
  expect(() => catalogueId("ti", "")).toThrow();
  expect(() => newId("jb", 2 ** 48)).toThrow();
});

test("the prefix is part of the hash", () => {
  expect(catalogueId("ti", "tmdb:movie:238").slice(3)).not.toBe(catalogueId("it", "tmdb:movie:238").slice(3));
});

test("parseId rejects unknown prefixes and wrong shapes", () => {
  expect(parseId("xx_00000000000000000000000000")).toBeNull();
  expect(parseId("jb_0000000000000000")).toBeNull(); // catalogue length on a time prefix
  expect(parseId("ti_00000000000000000000000000")).toBeNull();
  expect(parseId("TI_VQCPGMB1EWSQ2BBD")).toBeNull(); // only the canonical lowercase form
  expect(parseId("ti_vqcpgmb1ewsq2bbi")).toBeNull(); // i is not in the alphabet
  expect(parseId("constructor_x")).toBeNull();
  expect(parseSecret("ctk_x_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA")).toBeNull();
});

test("every prefix has a vector", () => {
  const covered = new Set([...vectors.catalogue, ...vectors.time].map((v) => v.prefix));
  covered.add("cp");
  expect(Object.keys(PREFIXES).filter((p) => !covered.has(p))).toEqual([]);
  expect(CATALOGUE.every((p) => covered.has(p))).toBe(true);
});

/** An in-memory id_key table of one kind. */
function table(rows: Record<string, string> = {}) {
  const map = new Map(Object.entries(rows));
  const idKeys: IdKeys = {
    idOf: (key) => map.get(key),
    keysOf: (id) => [...map].filter(([, v]) => v === id).map(([k]) => k),
  };
  const resolve = async (known: string[]) => {
    const r = await resolveId("it", known, idKeys);
    for (const k of r.add) map.set(k, r.id);
    return r;
  };
  return { map, resolve };
}

describe("resolveId (spec §3, D15)", () => {
  const show = catalogueId("ti", keys.tmdb("tv", 1399));
  const s1e1 = keys.episode(show, 1, 1);
  const s2e1 = keys.episode(show, 2, 1);

  test("mints from the strongest key and records every key", async () => {
    const t = table();
    const r = await t.resolve([s1e1, keys.tmdb("episode", 63056)]);
    expect(r.id).toBe("it_57sb378ytdkvjz60");
    expect(r.add.sort()).toEqual([s1e1, "tmdb:episode:63056"].sort());
  });

  test("an unmatched episode keeps its ID when it is matched later (alias rule)", async () => {
    const t = table();
    const first = await t.resolve([s1e1]);
    expect(first.id).toBe(catalogueId("it", s1e1));
    const matched = await t.resolve([keys.tmdb("episode", 63056), s1e1]);
    expect(matched).toEqual({ id: first.id, add: ["tmdb:episode:63056"] });
    // TMDB later moves it to season 2: found by its TMDB key, the new position becomes an alias.
    expect(await t.resolve([keys.tmdb("episode", 63056), s2e1])).toEqual({ id: first.id, add: [s2e1] });
  });

  test("an episode never takes over the ID of a matched one that sat at its position", async () => {
    const t = table();
    const a = await t.resolve([keys.tmdb("episode", 1), s1e1]);
    const b = await t.resolve([keys.tmdb("episode", 2), s1e1]);
    expect(b.id).not.toBe(a.id);
    expect(b.id).toBe(catalogueId("it", keys.tmdb("episode", 2)));
    expect(b.add).toEqual(["tmdb:episode:2"]); // the position stays with the first owner
  });

  test("a title first seen by name keeps its ID when matched", async () => {
    const t = table();
    const byName = await t.resolve([keys.name("The Godfather", 1972)]);
    const matched = await t.resolve([
      keys.tmdb("movie", 238),
      keys.imdb("tt0068646"),
      keys.name("The Godfather", 1972),
    ]);
    expect(matched.id).toBe(byName.id);
    expect(matched.add).toEqual(["tmdb:movie:238", "imdb:tt0068646"]);
  });

  test("a collision mints again from <key>#2", async () => {
    const t = table({ other: "it_xk3hgb4fe1ryfpyp" });
    expect((await t.resolve([keys.tmdb("movie", 238)])).id).toBe("it_w6hg5svkz8s5a64h");
  });

  test("refuses an empty key list", async () => {
    await expect(resolveId("it", [], { idOf: () => undefined, keysOf: () => [] })).rejects.toThrow();
  });
});

test("IDs made in the same millisecond sort in the order they were made (the job queue and its tests rely on it)", () => {
  const ids = Array.from({ length: 200 }, () => newId("jb", 1_700_000_000_000));
  expect(ids).toEqual([...ids].sort());
  expect(new Set(ids).size).toBe(200);
  // The next millisecond starts fresh and still sorts after.
  expect(newId("jb", 1_700_000_000_001) > (ids.at(-1) as string)).toBe(true);
});
