import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type DiscTitle, films, parsePlaylist, readDisc } from "./disc.ts";
import { clip, image, playlist } from "./disc-fixture.ts";

const dir = mkdtempSync(join(tmpdir(), "catodi-disc-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const write = (name: string, b: Buffer) => {
  writeFileSync(join(dir, name), b);
  return join(dir, name);
};
const code = (p: Promise<unknown>) =>
  p.then(
    () => "read",
    (e) => e.def?.code,
  );

const film = playlist({ items: [{ clip: "00002", seconds: 3600 }], audio: ["deu", "jpn"], subtitles: ["deu"] });
const files = {
  "BDMV/PLAYLIST/00001.mpls": playlist({ items: [{ clip: "00001", seconds: 60 }], audio: ["deu"] }),
  "BDMV/PLAYLIST/00800.mpls": film,
  "BDMV/PLAYLIST/01000.mpls": film,
  "BDMV/STREAM/00001.m2ts": clip(2),
  "BDMV/STREAM/00002.m2ts": clip(9),
};

test.each([false, true])(
  "reads the film, its length and its languages from an image (metadata partition: %p)",
  async (metadata) => {
    const got = await readDisc(write(`a${metadata}.iso`, image(files, metadata)));
    expect(got).toEqual([
      {
        playlist: 800,
        seconds: 3600,
        bytes: 9 * 6144,
        tracks: [
          { pid: 0x1011, kind: "video", lang: null, pcm: false },
          { pid: 0x1100, kind: "audio", lang: "deu", pcm: false },
          { pid: 0x1101, kind: "audio", lang: "jpn", pcm: false },
          { pid: 0x1200, kind: "subtitle", lang: "deu", pcm: false },
        ],
      },
    ]);
  },
);

test("says why an image has no film to give", async () => {
  expect(await code(readDisc(write("dvd.iso", image({ "VIDEO_TS/VIDEO_TS.IFO": Buffer.from("x") }, false))))).toBe(
    "disc.dvd",
  );
  expect(await code(readDisc(write("other.iso", image({ "readme.txt": Buffer.from("x") }, false))))).toBe(
    "disc.unreadable",
  );
  expect(await code(readDisc(write("cut.iso", image(files, true).subarray(0, 300 * 2048))))).toBe("disc.unreadable");
  expect(await code(readDisc(write("junk.iso", Buffer.alloc(600 * 2048, 7))))).toBe("disc.unreadable");
  expect(await code(readDisc(join(dir, "gone.iso")))).toBe("disc.unreadable");
  // A broken volume descriptor (tag 6) that claims four billion partition maps of no length.
  const broken = Buffer.from(image(files, false));
  for (let at = 0; at < broken.length; at += 2048)
    if (broken.readUInt16LE(at) === 6) {
      broken.writeUInt32LE(0xffffffff, at + 268);
      broken[at + 441] = 0;
    }
  expect(await code(readDisc(write("broken.iso", broken)))).toBe("disc.unreadable");
  const locked = { ...files, "BDMV/STREAM/00002.m2ts": clip(9, true) };
  expect(await code(readDisc(write("locked.iso", image(locked, true))))).toBe("disc.protected");
});

test("a playlist's length is the sum of its clips, its tracks those of the longest one, angles skipped", () => {
  const p = parsePlaylist(
    playlist({
      items: [
        { clip: "00001", seconds: 10 },
        { clip: "00002", seconds: 5000.5, angles: 3 },
      ],
      audio: ["eng", "???"],
      pcm: true,
    }),
  );
  expect(p?.seconds).toBe(5010.5);
  expect(p?.clips).toEqual(["00001", "00002"]);
  expect(p?.tracks.slice(1)).toEqual([
    { pid: 0x1100, kind: "audio", lang: "eng", pcm: true },
    { pid: 0x1101, kind: "audio", lang: null, pcm: true },
  ]);
  expect(parsePlaylist(Buffer.from("nothing"))).toBeNull();
});

test("one film per length, the longest first; extras and shorter doubles are left out", () => {
  const t = (n: number, seconds: number, tracks = 3): DiscTitle => ({
    playlist: n,
    seconds,
    bytes: 1,
    tracks: Array.from({ length: tracks }, (_, i) => ({ pid: i, kind: i ? "audio" : "video", lang: null, pcm: false })),
  });
  // Two cuts, each twice; the second playlist of a length has more tracks once, and lengths two seconds apart are one.
  expect(
    films([t(1, 800), t(800, 7024), t(801, 7220), t(802, 7024, 9), t(803, 7222), t(9, 9)]).map((x) => x.playlist),
  ).toEqual([801, 802]);
  expect(films([])).toEqual([]);
});
