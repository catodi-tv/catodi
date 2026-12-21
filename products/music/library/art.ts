// Cover art: the album's cover (or the artist's own picture) resized to the thumbnail widths and cached on disk, plus
// one seed colour each (`album_art`, `artist_art`). Images go through Bun.Image; a picture embedded in an audio file is pulled out with ffmpeg (D21).
import { mkdir, readdir, rename, stat, unlink } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { extname, join } from "node:path";
import { library } from "@catodi/contract/music";
import type { Db } from "@catodi/kernel/db";
import { eq, sql } from "drizzle-orm";
import { album } from "../scan/schema.ts";
import { albumArt, artistArt } from "./schema.ts";

const ART_SIZES = library.ART_SIZES;
export type ArtSize = (typeof ART_SIZES)[number];
export const isArtSize = (w: number): w is ArtSize => (ART_SIZES as readonly number[]).includes(w);

const IMAGE_EXT = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp"]);
const MAX_PIXELS = 50_000_000;
const FFMPEG_TIMEOUT_MS = 10_000;
const MAX_PICTURE_BYTES = 20_000_000;

/** Runs at most `n` tasks at once, so a grid of 50 thumbnails does not start 50 decoders. */
export function limiter(n: number) {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async <T>(task: () => Promise<T>): Promise<T> => {
    // A finished task hands its slot straight to the next waiter, so a newcomer cannot slip in between.
    if (active >= n) await new Promise<void>((r) => waiting.push(r));
    else active++;
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}

/** The picture embedded in an audio file, or null. One frame only, killed after a timeout or past a size cap. */
export async function embeddedPicture(path: string, ffmpeg: string, timeoutMs = FFMPEG_TIMEOUT_MS) {
  const proc = Bun.spawn(
    [ffmpeg, "-v", "error", "-i", path, "-map", "0:v:0", "-frames:v", "1", "-c", "copy", "-f", "image2pipe", "-"],
    { stdout: "pipe", stderr: "ignore", stdin: "ignore" },
  );
  const timer = setTimeout(() => proc.kill(), timeoutMs);
  try {
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of proc.stdout) {
      size += chunk.length;
      if (size > MAX_PICTURE_BYTES) {
        proc.kill();
        return null;
      }
      chunks.push(chunk);
    }
    return (await proc.exited) === 0 && size > 0 ? Buffer.concat(chunks) : null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Average colour of an image as `#RRGGBB`: resized to one pixel and written as a palette PNG, whose PLTE chunk
 * holds that pixel. ponytail: the plain average can come out muddy; a dominant-colour pick if screens need it.
 */
export async function seedColor(image: Uint8Array): Promise<string | null> {
  const png = await new Bun.Image(image, { maxPixels: MAX_PIXELS })
    .resize(1, 1, { filter: "box" })
    .png({ palette: true, colors: 2 })
    .bytes();
  const at = Buffer.from(png).indexOf("PLTE");
  if (at < 0 || at + 7 > png.length) return null;
  return `#${Buffer.from(png.subarray(at + 4, at + 7))
    .toString("hex")
    .toUpperCase()}`;
}

/**
 * Files are `<cacheDir>/<id>/<version>-<width>.jpg`, the version a hash of the picture's path and mtime; a new
 * version deletes the album's (or artist's) older files. ponytail: files of a deleted album stay; sweep against `album` if that
 * ever adds up. No pre-warm after a scan: thumbnails are made on first request.
 */
export function createArt(opts: { db: Db; cacheDir: string; ffmpeg?: string }) {
  const { db, cacheDir, ffmpeg = "ffmpeg" } = opts;
  const run = limiter(Math.max(2, availableParallelism()));
  const inflight = new Map<string, Promise<boolean>>();

  const original = async (path: string) =>
    IMAGE_EXT.has(extname(path).toLowerCase())
      ? new Uint8Array(await Bun.file(path).arrayBuffer())
      : embeddedPicture(path, ffmpeg);

  /**
   * The picture of an album (`al_…`, its cover) or an artist (`ar_…`): its own file in the artist folder, else its
   * Commons photo (music.enrich), never both, so the credit the reads show is always the picture's.
   */
  async function sourceOf(id: string) {
    if (id.startsWith("ar_")) {
      const [row] = [
        ...(await db.db.execute(sql`select coalesce(r.image_path, i.photo_path) as path from artist r
          left join artist_info i on i.artist_id = r.id where r.id = ${id}`)),
      ] as { path: string | null }[];
      return row?.path ?? null;
    }
    const [row] = await db.db.select({ cover: album.coverPath }).from(album).where(eq(album.id, id));
    return row?.cover ?? null;
  }

  async function saveColor(id: string, version: string, seedColor: string | null) {
    if (id.startsWith("ar_"))
      await db.db
        .insert(artistArt)
        .values({ artistId: id, version, seedColor })
        .onConflictDoUpdate({ target: artistArt.artistId, set: { version, seedColor } });
    else
      await db.db
        .insert(albumArt)
        .values({ albumId: id, version, seedColor })
        .onConflictDoUpdate({ target: albumArt.albumId, set: { version, seedColor } });
  }

  async function render(id: string, cover: string, version: string, dir: string, file: string, width?: ArtSize) {
    try {
      const source = await original(cover);
      if (!source) return false;
      // Every cache miss rechecks the colour, so a replaced cover retints the screens.
      await saveColor(id, version, await seedColor(source).catch(() => null));
      await mkdir(dir, { recursive: true });
      const image = new Bun.Image(source, { maxPixels: MAX_PIXELS });
      if (width) image.resize(width, width, { fit: "inside", withoutEnlargement: true });
      const out = await image.jpeg({ quality: 82 }).bytes();
      // Temp name and rename: a crash never leaves half a file under the real key.
      const tmp = `${file}.${crypto.randomUUID()}.tmp`;
      await Bun.write(tmp, out);
      await rename(tmp, file);
      for (const name of await readdir(dir))
        if (!name.startsWith(`${version}-`)) await unlink(join(dir, name)).catch(() => {});
      return true;
    } catch {
      // Unreadable or undecodable cover: treat as none instead of failing the page of thumbnails.
      return false;
    }
  }

  return {
    /** The album's cover or the artist's picture at `width` (or full size) as a JPEG; null when it has none readable. */
    async open(id: string, width?: ArtSize): Promise<Response | null> {
      const cover = await sourceOf(id);
      if (!cover) return null;
      const info = await stat(cover).catch(() => null);
      if (!info?.isFile()) return null;
      const version = Bun.hash(`${cover}\0${info.mtimeMs}`).toString(36);
      const dir = join(cacheDir, id);
      const file = join(dir, `${version}-${width ?? "full"}.jpg`);
      if (!(await Bun.file(file).exists())) {
        // A second request for the same file waits for the first one.
        let p = inflight.get(file);
        if (!p) {
          p = run(() => render(id, cover, version, dir, file, width)).finally(() => inflight.delete(file));
          inflight.set(file, p);
        }
        if (!(await p)) return null;
      }
      // The URL changes every day, so the picture behind it never does.
      return new Response(Bun.file(file), {
        headers: { "content-type": "image/jpeg", "cache-control": "private, max-age=86400, immutable" },
      });
    },
  };
}
