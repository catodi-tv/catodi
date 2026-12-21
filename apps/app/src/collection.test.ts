import { expect, test } from "bun:test";
import type { Schemas } from "@catodi/client";
import { translator } from "@catodi/i18n";
import { collectionLine, partsOf } from "./collection.ts";

type Detail = Schemas["CollectionDetail"];
const card = (id: string, year: number) => ({ id, name: id, year }) as Schemas["Card"];
const detail = (o: Partial<Detail>) =>
  ({ source: "tmdb", titles: 3, watched: 1, watchedIds: ["a"], missing: [], ...o }) as Detail;

test("missing films sit where their year puts them, numbered with the rest", () => {
  const c = detail({ missing: [{ subject: "tmdb:movie:9", name: "Kepler", year: 2023 }] });
  const parts = partsOf(c, [card("a", 2009), card("b", 2013), card("c", 2018)]);
  expect(parts.map((p) => ("card" in p ? `${p.n}:${p.card.id}${p.seen ? "*" : ""}` : `${p.n}:missing`))).toEqual([
    "1:a*",
    "2:b",
    "3:c",
    "4:missing",
  ]);
  const early = detail({ missing: [{ subject: "tmdb:movie:8", name: "Zero", year: 2000 }] });
  expect(partsOf(early, [card("a", 2009)])[0]).toMatchObject({ n: 1, missing: { name: "Zero" } });
});

test("a manual collection keeps its order and has no numbers", () => {
  const parts = partsOf(detail({ source: "manual" }), [card("z", 2020), card("a", 1999)]);
  expect(parts.map((p) => ("card" in p ? [p.card.id, p.n] : null))).toEqual([
    ["z", null],
    ["a", null],
  ]);
});

test("the summary line counts watched and missing", () => {
  const t = translator("de");
  expect(collectionLine(detail({ missing: [{ subject: "tmdb:movie:9", name: "K", year: 2023 }] }), t)).toBe(
    "1 von 3 gesehen · 1 fehlt",
  );
  expect(collectionLine(detail({}), t)).toBe("1 von 3 gesehen");
});

test("partsOf works without Array.prototype.toSorted (Hermes on Android has none)", () => {
  const proto = Array.prototype as { toSorted?: unknown };
  const had = proto.toSorted;
  delete proto.toSorted;
  try {
    const c = detail({ missing: [{ subject: "tmdb:movie:9", name: "K", year: 2000 }] });
    expect(partsOf(c, [card("a", 2009)]).map((p) => p.n)).toEqual([1, 2]);
  } finally {
    proto.toSorted = had;
  }
});
