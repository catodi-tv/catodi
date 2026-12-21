import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { artistImage, folderCover } from "./read.ts";

const root = mkdtempSync(join(tmpdir(), "catodi-cover-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const folder = (name: string, files: string[]) => {
  const d = join(root, name);
  mkdirSync(d, { recursive: true });
  for (const f of files) writeFileSync(join(d, f), "");
  return join(d, "01 Song.flac");
};

test("a known cover name wins; else the folder's only image; two unknown images are no cover", async () => {
  expect(await folderCover(folder("a", ["01 Song.flac", "back.jpg", "Cover.JPG"]))).toBe(join(root, "a", "Cover.JPG"));
  // An album folder with one image named after the album (tour M4, "Fivelandia TV SIZE").
  expect(await folderCover(folder("b", ["01 Song.flac", "Fivelandia.jpg"]))).toBe(join(root, "b", "Fivelandia.jpg"));
  expect(await folderCover(folder("c", ["01 Song.flac", "back.jpg", "inlay.png"]))).toBeUndefined();
  expect(await folderCover(folder("d", ["01 Song.flac", "._Fivelandia.jpg"]))).toBeUndefined();
});

test("an artist's picture: artist.* before folder.* in the artist folder, above a disc folder too, never a library folder", async () => {
  const lib = join(root, "lib");
  const at = (dir: string, files: string[]) => {
    mkdirSync(join(lib, dir), { recursive: true });
    for (const f of files) writeFileSync(join(lib, dir, f), "");
    return join(lib, dir, "01 Song.flac");
  };
  at("Ada", ["folder.jpg", "Artist.PNG", "fanart.jpg"]);
  expect(await artistImage(at("Ada/Album", ["01 Song.flac"]), [lib])).toBe(join(lib, "Ada", "Artist.PNG"));
  expect(await artistImage(at("Ada/Box/CD2", ["01 Song.flac"]), [lib])).toBe(join(lib, "Ada", "Artist.PNG"));
  at("Bo", ["folder.webp"]);
  expect(await artistImage(at("Bo/Album", ["01 Song.flac"]), [lib])).toBe(join(lib, "Bo", "folder.webp"));
  // An album right in the library folder (or a disc of one): the library folder's own images are no one's picture.
  writeFileSync(join(lib, "artist.jpg"), "");
  expect(await artistImage(at("Loose", ["01 Song.flac"]), [lib])).toBeUndefined();
  expect(await artistImage(at("Loose2/CD1", ["01 Song.flac"]), [lib])).toBeUndefined();
  // A folder already read is not read again.
  const seen = new Set([join(lib, "Bo")]);
  expect(await artistImage(join(lib, "Bo/Album/01 Song.flac"), [lib], seen)).toBeUndefined();
});
