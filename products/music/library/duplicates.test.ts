// Which files are the same recording at the same place of an album, and which of them stays (spec.md "Duplicates").
import { expect, test } from "bun:test";
import { better, type Copy, group } from "./duplicates.ts";

let n = 0;
const copy = (x: Partial<Copy> = {}): Copy => ({
  fileId: `mf_${++n}`,
  trackId: `tr_${n}`,
  libraryId: "lb_1",
  root: "/media/music",
  path: `Northwind/Paper Lanterns/${n}.mp3`,
  size: 1000,
  mtime: 1000,
  albumId: "al_1",
  album: "Paper Lanterns",
  title: "Tidewater",
  disc: 1,
  number: 2,
  durationMs: 200_000,
  explicit: false,
  codec: "mp3",
  lossless: false,
  bitDepth: null,
  sampleRate: 44_100,
  bitrateKbps: 320,
  channels: 2,
  audioSig: null,
  untagged: 0,
  mbid: false,
  picture: false,
  gain: false,
  beside: 1,
  ownFolder: false,
  ...x,
});
const flac = (x: Partial<Copy> = {}) =>
  copy({ codec: "flac", lossless: true, bitDepth: 16, bitrateKbps: 900, audioSig: `sig${n}`, ...x });
const first = (...c: Copy[]) => group(c)[0];

test("what stays: lossless, then depth and rate, then bitrate, then the tags, the folder, the older file", () => {
  // Each pair: the one that stays, the one that goes, why.
  const pairs: [Copy, Copy, string][] = [
    [flac({ bitrateKbps: 600 }), copy({ bitrateKbps: 2000, mbid: true, picture: true, gain: true, mtime: 1 }), "sound"],
    [flac({ bitDepth: 24 }), flac({ sampleRate: 96_000 }), "sound"],
    [
      flac({ bitDepth: 24, sampleRate: 96_000 }),
      flac({ bitDepth: 24, sampleRate: 48_000, bitrateKbps: 5000 }),
      "sound",
    ],
    // A lossy file's rate says nothing, and how well a lossless one is packed neither.
    [copy({ bitrateKbps: 320 }), copy({ bitrateKbps: 192, sampleRate: 48_000 }), "sound"],
    [flac({ bitrateKbps: 700, mbid: true }), flac({ bitrateKbps: 1400 }), "tags"],
    [copy(), copy({ untagged: 1, mbid: true, picture: true }), "tags"],
    [copy({ mbid: true }), copy({ picture: true, gain: true }), "tags"],
    [copy({ picture: true }), copy({ gain: true }), "tags"],
    [copy({ gain: true }), copy({ beside: 12 }), "tags"],
    [copy({ ownFolder: true }), copy({ beside: 2, mtime: 1 }), "folder"],
    [copy({ beside: 12 }), copy({ mtime: 1 }), "folder"],
    [copy({ mtime: 1 }), copy({ mtime: 2 }), "older"],
  ];
  for (const [stays, goes, why] of pairs)
    for (const files of [
      [stays, goes],
      [goes, stays],
    ])
      expect(first(...files)).toMatchObject({ copies: [stays, goes], why, differs: [] });
  // Nothing but the path tells them apart: always the same one, and no reason is made up.
  expect(better(copy({ path: "a" }), copy({ path: "b" }))).toEqual({ order: -1, why: null });
});

test("only files at one place of one album: the same song elsewhere is no duplicate", () => {
  const sig = { audioSig: "same" };
  const on = (x: Partial<Copy>) => group([flac(sig), flac({ ...sig, ...x })]).length;
  expect(on({})).toBe(1);
  for (const x of [{ albumId: "al_2" }, { disc: 2 }, { number: 3 }, { number: null }]) expect(on(x)).toBe(0);
  // The same audio under two titles is one song; another song that took its number is not.
  expect(on({ title: "Tidewater (Album Version)" })).toBe(1);
  expect(group([copy(), copy({ title: "Harbour Lights" })])).toEqual([]);
  expect(group([copy(), copy({ title: "\ttidewater " })])).toHaveLength(1);
  // Without numbers only title and audio together say so.
  expect(group([flac({ ...sig, number: null }), flac({ ...sig, number: null })])).toHaveLength(1);
  expect(group([copy({ number: null }), copy({ number: null })])).toEqual([]);
});

test("what differs is shown and never chosen", () => {
  const at = (path: string, x: Partial<Copy> = {}) => copy({ path, ...x });
  const how = (a: Copy, b: Copy) => first(a, b)?.differs;
  expect(how(copy(), copy({ durationMs: 201_900 }))).toEqual([]);
  expect(how(copy(), copy({ durationMs: 203_000 }))).toEqual(["length"]);
  expect(how(copy(), copy({ explicit: true }))).toEqual(["explicit"]);
  expect(how(copy(), copy({ channels: 6 }))).toEqual(["version"]);
  expect(how(copy(), copy({ libraryId: "lb_2" }))).toEqual(["library"]);
  expect(how(at("N/A/02 - Tidewater.mp3"), at("N/A/02 - Tidewater (Live).mp3"))).toEqual(["version"]);
  expect(how(at("N/A/02.mp3"), at("N/A (Remastered)/02.mp3"))).toEqual(["version"]);
  // A word the title or the album says is no secret, and the same audio is the same whatever its name.
  const live = { title: "Tidewater (Live)" };
  expect(how(at("N/A/02.mp3", live), at("N/A/02 - Tidewater (Live).mp3", live))).toEqual([]);
  expect(how(at("a.flac", { audioSig: "x" }), at("a (Remix).flac", { audioSig: "x", explicit: true }))).toEqual([]);
});

test("two editions of an album: neither gets holes, a whole second copy can go", () => {
  // The songs `numbers` of one album in the folder `name`.
  const album = (name: string, mtime: number, ...numbers: number[]) =>
    numbers.map((number) =>
      copy({
        path: `${name}/${number}.mp3`,
        number,
        title: `Song ${number}`,
        mtime,
        beside: numbers.length,
        ownFolder: true,
      }),
    );
  const how = (...files: Copy[]) => group(files).map((g) => g.differs.join());
  expect(how(...album("2005", 1, 1, 2), ...album("2022", 2, 1, 2))).toEqual(["", ""]);
  expect(how(...album("2005", 1, 1, 2, 3), ...album("2022", 2, 1, 2))).toEqual(["", ""]);
  expect(how(...album("2005", 1, 1, 2, 3), ...album("2022", 2, 1, 2, 4))).toEqual(["edition", "edition"]);
  // A song of a playlist's folder, or twice in one folder, is no edition.
  const [one, two] = album("2005", 1, 1, 2) as [Copy, Copy];
  expect(how(one, two, copy({ ...one, fileId: "p", path: "Hits/7.mp3", beside: 1, ownFolder: false }))).toEqual([""]);
  expect(how(one, two, copy({ ...one, fileId: "q", path: "2005/1 (1).mp3" }))).toEqual([""]);
});

test("three files, two recordings: the double can go, the other recording is asked about", () => {
  const [hi, lo, long] = [flac(), copy(), copy({ durationMs: 300_000 })];
  const groups = group([long, lo, hi]);
  expect(groups.map((g) => [g.copies, g.differs])).toEqual(
    expect.arrayContaining([
      [[hi, lo], []],
      [[hi, long], ["length"]],
    ]),
  );
  expect(groups).toHaveLength(2);
  // Stable while the files are the same, whatever their order.
  expect(group([hi, long, lo]).map((g) => g.id)).toEqual(groups.map((g) => g.id));
});

test("files somebody wants to keep both are not asked about again", () => {
  const [hi, lo, long] = [flac(), copy(), copy({ durationMs: 300_000 })];
  const both = (...ids: [Copy, Copy][]) => {
    return (a: string, b: string) => ids.some((p) => p.every((c) => c.fileId === a || c.fileId === b));
  };
  expect(group([hi, lo], both([hi, lo]))).toEqual([]);
  expect(group([hi, lo, long], both([hi, lo])).map((g) => g.copies)).toEqual([[hi, long]]);
  expect(group([hi, lo, long], both([hi, long])).map((g) => g.copies)).toEqual([[hi, lo]]);
});
