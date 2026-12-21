// Lyrics: the LRC reader, then sidecar, tags and a fake LRCLIB on the scanned fixture library.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createLogger } from "@catodi/kernel";
import * as enrichSchema from "../enrich/schema.ts";
import { libraryQueries, type Track } from "../library/query.ts";
import * as librarySchema from "../library/schema.ts";
import { hasFfmpeg, retagFlac } from "../scan/fixtures.ts";
import { type MusicKit, musicKit } from "../scan/testkit.ts";
import { parseLrc } from "./lrc.ts";
import { createLyrics, LRCLIB_BACKOFF_MS } from "./lyrics.ts";
import * as schema from "./schema.ts";

describe("parseLrc", () => {
  test("timed lines, repeated stamps, offset, language and word stamps", () => {
    const got = parseLrc("[ar:Someone]\n[la:de]\n[offset:+500]\n[00:01.00][00:03.5]Hey <00:01.20>you\n[00:02.250]Ho\n");
    expect(got).toEqual({
      synced: [
        { ms: 500, text: "Hey you" },
        { ms: 1750, text: "Ho" },
        { ms: 3000, text: "Hey you" },
      ],
      plain: "Hey you\nHo\nHey you",
      language: "de",
    });
  });
  test("no stamps is plain; nothing is null", () => {
    expect(parseLrc("[ti:x]\nLine one\n\nLine two\n")).toEqual({
      synced: null,
      plain: "Line one\n\nLine two",
      language: null,
    });
    expect(parseLrc("[ti:x]\n  \n")).toBeNull();
  });
});

const t = test.skipIf(!hasFfmpeg);
let k: MusicKit;
let byTitle: (title: string) => Promise<Track>;
const calls: string[] = [];
let answer: () => Response = () => new Response("{}", { status: 404 });
let lrclibOn = true;
let clock = 10 * LRCLIB_BACKOFF_MS;
const fakeFetch = (async (input: string | URL | Request) => {
  calls.push(String(input));
  return answer();
}) as typeof fetch;
let lyrics: ReturnType<typeof createLyrics>;

beforeAll(async () => {
  if (!hasFfmpeg) return;
  k = await musicKit({ schema: { ...schema, ...librarySchema, ...enrichSchema } });
  await k.scan();
  const q = libraryQueries(k.db, (id) => id);
  byTitle = async (title) => {
    const [x] = (await q.search({ libraries: null, kids: false }, title, 1)).tracks;
    if (!x) throw new Error(`no ${title}`);
    return x;
  };
  lyrics = createLyrics({
    db: k.db,
    log: createLogger("error", () => {}),
    lrclib: () => lrclibOn,
    fetch: fakeFetch,
    lrclibUrl: "https://lrclib.test",
    lrclibIntervalMs: 0,
    now: () => clock,
  });
}, 60_000);
afterAll(async () => {
  if (hasFfmpeg) await k.close();
});

t("a sidecar .lrc comes first, and is read again when it changes", async () => {
  const hl = await byTitle("Harbour Lights");
  expect(await lyrics.get(hl)).toMatchObject({
    source: "sidecar",
    synced: [
      { ms: 0, text: "La la la" },
      { ms: 1000, text: "Lights on the water" },
    ],
  });
  await Bun.sleep(5);
  await Bun.write(k.at("Northwind/Paper Lanterns/01 - Harbour Lights.lrc"), "Only words here\n");
  expect(await lyrics.get(hl)).toMatchObject({ source: "sidecar", synced: null, plain: "Only words here" });
  expect(calls).toEqual([]);
});

t("tags next: an LRC text in the LYRICS tag is synced", async () => {
  retagFlac(k.at("Bo Lind/Rough Cut/01 - Loud Mouth.flac"), { LYRICS: "[00:00.50]Loud\n[00:01.50]Mouth" });
  await k.scan();
  const lm = await byTitle("Loud Mouth");
  expect(await lyrics.get(lm)).toMatchObject({
    source: "embedded",
    synced: [
      { ms: 500, text: "Loud" },
      { ms: 1500, text: "Mouth" },
    ],
  });
  expect(calls).toEqual([]);
});

t("LRCLIB last: found, then cached; not found is asked again only after the back-off; off asks nothing", async () => {
  const ov = await byTitle("Overpass");
  answer = () => Response.json({ syncedLyrics: "[00:01.00]Over\n", plainLyrics: "Over" });
  expect(await lyrics.get(ov)).toMatchObject({ source: "lrclib", synced: [{ ms: 1000, text: "Over" }] });
  expect(calls).toHaveLength(1);
  expect(calls[0]).toContain("track_name=Overpass");
  expect(calls[0]).toContain("artist_name=Bo+Lind");
  await lyrics.get(ov);
  expect(calls).toHaveLength(1);

  const ex = await byTitle("Exit 9");
  answer = () => new Response("{}", { status: 404 });
  expect(await lyrics.get(ex)).toBeNull();
  expect(await lyrics.get(ex)).toBeNull();
  expect(calls).toHaveLength(2);
  clock += LRCLIB_BACKOFF_MS;
  answer = () => Response.json({ instrumental: true });
  expect(await lyrics.get(ex)).toMatchObject({ source: "lrclib", instrumental: true, synced: null });
  expect(calls).toHaveLength(3);

  // Busy (429) or down: nothing now and nothing cached; off: never asked.
  const nm = await byTitle("Neon Mile");
  answer = () => new Response("", { status: 429, headers: { "retry-after": "1" } });
  expect(await lyrics.get(nm)).toBeNull();
  lrclibOn = false;
  await Bun.sleep(1100);
  const before = calls.length;
  expect(await lyrics.get(nm)).toBeNull();
  expect(calls).toHaveLength(before);
});
