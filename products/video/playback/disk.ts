// The disk side of playback: the transcode cache's LRU and byte-range answers for direct play (RFC 9110 §14).
import { statfsSync } from "node:fs";
import { readdir, readFile, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";

/**
 * Bytes under `dir`, those of them that deleting it frees (a file hard linked elsewhere, as job outputs are into the
 * analysis cache, frees none), and the newest mtime of anything in it (the folder's own included). A file that goes away during
 * the walk (a running job renames and deletes its own files) is left out; null when the folder cannot be read.
 */
async function usage(dir: string): Promise<{ bytes: number; frees: number; used: number } | null> {
  try {
    const files = (await readdir(dir, { withFileTypes: true, recursive: true })).filter((e) => e.isFile());
    let used = (await stat(dir)).mtimeMs;
    let bytes = 0;
    let frees = 0;
    for (const s of await Promise.all(files.map((e) => stat(join(e.parentPath, e.name)).catch(() => null)))) {
      if (!s) continue;
      bytes += s.size;
      if (s.nlink === 1) frees += s.size;
      used = Math.max(used, s.mtimeMs);
    }
    return { bytes, frees, used };
  } catch {
    return null;
  }
}

/** The child folders of `root` with their usage; a folder the walk cannot read is left out. */
async function folders(root: string) {
  const out: { id: string; bytes: number; frees: number; used: number }[] = [];
  for (const e of await readdir(root, { withFileTypes: true }).catch(() => [])) {
    // A folder the walk cannot read is left for the next run: counted as unused, it would go first.
    const u = e.isDirectory() ? await usage(join(root, e.name)) : null;
    if (u) out.push({ id: e.name, ...u });
  }
  return out;
}

/**
 * Whether the file an analysis entry belongs to is gone for good: it does not exist, and its nearest existing folder
 * is not empty. A missing or empty mount point (an unmounted NAS) keeps every entry under it.
 */
async function sourceGone(entry: string): Promise<boolean> {
  let path: string;
  try {
    path = (JSON.parse(await readFile(join(entry, "analysis.json"), "utf8")) as { path: string }).path;
  } catch {
    return false; // half written, or no entry yet: store() replaces it
  }
  if (await stat(path).catch(() => null)) return false;
  for (let dir = dirname(path); dir !== dirname(dir); dir = dirname(dir)) {
    const names = await readdir(dir).catch(() => null);
    if (names) return names.length > 0;
  }
  return false;
}

/**
 * Trims the cache to `limit` bytes, counting `<cache>/jobs/` and `<cache>/analysis/`. Over the limit, analysis
 * entries whose file is gone go first, then whole job folders, least recently used first. Live analysis entries stay
 * (a reset database must not send the workers over every file again, spec.md "Analysis cache").
 * Folders in `keep` (open sessions, running jobs) are never deleted, even when the cache stays over the limit. `keep`
 * is asked right before each deletion, not before the walk: the walk takes seconds on a big cache, and a session that
 * starts meanwhile on an existing folder (a prepared version, a download) must not lose it. Returns the evicted job
 * IDs. Asynchronous: a cache full of analysis outputs is tens of thousands of files, and the synchronous walk held
 * the server's event loop for 0.6 to 5 s every 30 s on staging (28 Nov), every request with it.
 */
export async function evict(cache: string, limit: number, keep: () => Promise<ReadonlySet<string>>): Promise<string[]> {
  const root = join(cache, "jobs");
  const dirs = await folders(root);
  const analysis = await folders(join(cache, "analysis"));
  let total = [...dirs, ...analysis].reduce((s, d) => s + d.bytes, 0);
  // shortcut: dead entries are looked for only over the limit, then on every sweep (a stat per entry on the NAS);
  // move this to a daily job if that load shows.
  for (const a of analysis) {
    if (total <= limit) break;
    const dir = join(cache, "analysis", a.id);
    if (!(await sourceGone(dir))) continue;
    await rm(dir, { recursive: true, force: true });
    total -= a.bytes;
  }
  const out: string[] = [];
  for (const d of dirs.toSorted((a, b) => a.used - b.used)) {
    if (total <= limit) break;
    if ((await keep()).has(d.id)) continue;
    await rm(join(root, d.id), { recursive: true, force: true });
    total -= d.bytes;
    out.push(d.id);
  }
  return out;
}

/**
 * Frees `bytes` on the cache's disk whatever the cache's limit: unused job folders, least recently used first, `keep`
 * as in `evict`. True when that much was deleted. It counts what it deletes instead of asking the disk again: btrfs
 * and ZFS report the space only seconds later, and every folder would go meanwhile.
 */
export async function freeUp(cache: string, bytes: number, keep: () => Promise<ReadonlySet<string>>): Promise<boolean> {
  const root = join(cache, "jobs");
  let left = bytes;
  for (const d of (await folders(root)).toSorted((a, b) => a.used - b.used)) {
    if (left <= 0) break;
    if (!d.frees || (await keep()).has(d.id)) continue;
    await rm(join(root, d.id), { recursive: true, force: true });
    left -= d.frees;
  }
  return left <= 0;
}

/** The setting's value in bytes: `auto` is 5 % of the disk that holds the cache. */
export function cacheLimit(cache: string, setting: "auto" | number): number {
  if (setting !== "auto") return setting * 1024 ** 3;
  try {
    const s = statfsSync(cache);
    return Math.floor(s.blocks * s.bsize * 0.05);
  } catch {
    return 10 * 1024 ** 3;
  }
}

/** The most that must stay free on the cache's disk for a new conversion; a small disk needs 5 % of its size. */
const MIN_FREE_BYTES = 5 * 1024 ** 3;

/**
 * Bytes missing on the cache's disk, which often is the database's too, before a new conversion may start; 0 when
 * there is room or the disk does not say.
 * shortcut: conversions already running write on below it; size it by their films if disks still fill.
 */
export function missingBytes(cache: string, statfs: (path: string) => DiskFacts = statfsSync): number {
  try {
    const s = statfs(cache);
    return Math.max(0, Math.min(MIN_FREE_BYTES, s.blocks * s.bsize * 0.05) - s.bavail * s.bsize);
  } catch {
    return 0;
  }
}
export type DiskFacts = { blocks: number; bavail: number; bsize: number };

const TYPES: Record<string, string> = {
  mp4: "video/mp4",
  mov: "video/quicktime",
  matroska: "video/x-matroska",
  webm: "video/webm",
  mpegts: "video/mp2t",
  avi: "video/x-msvideo",
  asf: "video/x-ms-asf",
  flv: "video/x-flv",
  ogg: "video/ogg",
};
/**
 * The Content-Type of a file by its container: ffprobe's format name, a list for one family ("mov,mp4,m4a,3gp,3g2,mj2",
 * "matroska,webm"), so the first of TYPES the list names. An AirPlay receiver loads the extension-less direct-play URL
 * itself and refuses `application/octet-stream` (AVFoundation -11828 "Cannot Open"), where the iPad's own player sniffs.
 */
export const mimeOf = (container: string | null) => {
  const names = (container ?? "").split(",");
  const hit = Object.keys(TYPES).find((k) => names.includes(k));
  return hit ? (TYPES[hit] as string) : "application/octet-stream";
};

/** One byte range (`bytes=a-b`, `bytes=a-`, `bytes=-n`) of a file; several ranges are answered with the whole file. */
export function rangeResponse(path: string, range: string | null | undefined, type: string): Response {
  const file = Bun.file(path);
  const size = file.size;
  const head = { "Content-Type": type, "Accept-Ranges": "bytes", "Cache-Control": "private, no-store" };
  const m = range?.match(/^bytes=(\d*)-(\d*)$/);
  if (!m || (m[1] === "" && m[2] === ""))
    return new Response(file, { headers: { ...head, "Content-Length": String(size) } });
  let start: number;
  let end: number;
  if (m[1] === "") {
    start = Math.max(0, size - Number(m[2]));
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start >= size || start > end)
    return new Response(null, { status: 416, headers: { ...head, "Content-Range": `bytes */${size}` } });
  return new Response(file.slice(start, end + 1), {
    status: 206,
    headers: { ...head, "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": String(end - start + 1) },
  });
}
