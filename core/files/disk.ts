// Files on disk (spec.md "Changing files"): one file to a free path, also on another disk, never overwriting anything
// and never a half file under a real name. The database side is scanner.ts.
import { constants } from "node:fs";
import {
  access,
  chmod,
  chown,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  rmdir,
  stat,
  statfs,
  symlink,
  unlink,
  utimes,
} from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { defineError, Problem } from "@catodi/kernel";
import { parseSidecar } from "@catodi/parse-name";

/** Our own ending: `.part` may be a download someone else is making. A scan does not see it. */
export const PART = ".catodi-part";
/** Kept free on a disk beyond what is written to it. */
export const SPARE = 1024 ** 3;
const CHUNK = 8 * 1024 ** 2;
/** A copy is written out this often: a film's worth of unwritten data would hold up everything else on the disk. */
const SYNC_EVERY = 256 * 1024 ** 2;

const e = (code: string, status: number, title: string) => defineError({ code, status, title });
export const diskErrors = {
  exists: e("files.exists", 409, "Another file already has that name. Catodi never overwrites a file."),
  badName: e(
    "files.bad-name",
    400,
    'That name does not work for a file or folder: at most 200 bytes, no / \\ : * ? " < > |, no dot at the start, no dot or space at the end, and the same file ending as before.',
  ),
  noSpace: e("files.no-space", 409, "There is not enough free space on that disk."),
  noFolder: e("files.no-folder", 409, "That folder is not inside the library."),
};

export const isThere = (p: string) =>
  lstat(p).then(
    () => true,
    () => false,
  );
const codeOf = (err: unknown) => (err as { code?: string } | null)?.code;
export const freeBytes = async (dir: string) => {
  const fs = await statfs(dir);
  return fs.bavail * fs.bsize;
};

/** What a rename cannot leave: the mount a folder lies on (two mounts of one disk are two), else its disk. */
export async function mountOf(dir: string): Promise<string> {
  const h = await open(dir, "r");
  try {
    const info = await readFile(`/proc/self/fdinfo/${h.fd}`, "utf8").catch(() => "");
    return /^mnt_id:\s*(\d+)/m.exec(info)?.[1] ?? `disk ${(await h.stat()).dev}`;
  } finally {
    await h.close();
  }
}

/** Whether something other than `from` itself sits at `to` (`Film` → `film` on a disk that ignores case is free). */
export async function taken(from: string, to: string): Promise<boolean> {
  const there = await lstat(to).catch(() => null);
  if (!there) return false;
  const own = await lstat(from).catch(() => null);
  if (own?.ino !== there.ino || own.dev !== there.dev) return true;
  // The same file under two listed names: hardlinks, which rename(2) would silently leave as they are.
  return (await readdir(dirname(to))).includes(basename(to));
}

/**
 * Makes `dir` and what is missing above it, with the rights of the folder it goes in (other apps write there, too).
 * Returns the topmost folder it made, if any.
 */
export async function mkdirs(dir: string): Promise<string | undefined> {
  const first = await mkdir(dir, { recursive: true });
  if (!first) return;
  const like = await stat(dirname(first));
  for (let d = dir; d.length >= first.length; d = dirname(d)) {
    await chown(d, like.uid, like.gid).catch(() => {});
    await chmod(d, like.mode & 0o7777).catch(() => {});
  }
  return first;
}

export type CopyOptions = {
  signal?: AbortSignal;
  /** Asked about once a second; the copy goes on when it resolves and stops when it throws. */
  pause?: () => Promise<void>;
  onShare?: (share: number) => void;
};

/** Copies a file's bytes to `part` (made new) and has them on the disk when it returns. The caller renames it. */
export async function copyPart(from: string, part: string, o: CopyOptions & { pauseMs?: number } = {}) {
  const { size } = await stat(from);
  const src = await open(from, "r");
  try {
    const dst = await open(part, "w");
    try {
      const buf = Buffer.allocUnsafe(CHUNK);
      let looked = 0;
      for (let at = 0, unsynced = 0; at < size; ) {
        o.signal?.throwIfAborted();
        if (o.pause && Date.now() - looked >= (o.pauseMs ?? 1000)) {
          await o.pause();
          looked = Date.now();
        }
        const { bytesRead } = await src.read(buf, 0, CHUNK, at);
        if (!bytesRead) throw new Error("the file ends too early");
        for (let w = 0; w < bytesRead; ) w += (await dst.write(buf, w, bytesRead - w)).bytesWritten;
        at += bytesRead;
        unsynced += bytesRead;
        if (unsynced >= SYNC_EVERY || at >= size) {
          await dst.sync();
          unsynced = 0;
        }
        o.onShare?.(at / size);
      }
    } finally {
      await dst.close();
    }
  } finally {
    await src.close();
  }
}

/** One file at its new place, both ways open: `done` lets go of the old one, `undo` goes back. */
export type Moved = { done(): Promise<void>; undo(): Promise<void> };

/**
 * Brings one file from `from` to the free path `to`: a rename, or on another disk (EXDEV, which also two mounts of one
 * disk answer) a copy that gets its name only once it is whole; the source then stays until `done`. A symbolic link
 * moves as a link and still points where it did. `same`: whether two files hold the same bytes (the scanner's
 * fingerprint). `move`: rename, tests replace it.
 */
export async function bring(
  from: string,
  to: string,
  same: (a: string, b: string) => Promise<boolean>,
  o: CopyOptions = {},
  move: typeof rename = rename,
): Promise<Moved> {
  if (await taken(from, to)) throw new Problem(diskErrors.exists, { path: to });
  const copied = { done: () => unlink(from), undo: () => unlink(to) };
  const st = await lstat(from);
  if (st.isSymbolicLink()) {
    const target = await readlink(from);
    if (!isAbsolute(target) && dirname(from) !== dirname(to)) {
      const real = resolve(await realpath(dirname(from)), target);
      await symlink(relative(await realpath(dirname(to)), real), to);
      return copied;
    }
  }
  try {
    await move(from, to);
    return { done: async () => {}, undo: () => move(to, from) };
  } catch (err) {
    if (codeOf(err) !== "EXDEV") throw err;
  }
  if (st.isSymbolicLink()) {
    await symlink(await readlink(from), to);
    return copied;
  }
  // Copied first and only then not removable would leave the film twice.
  await access(dirname(from), constants.W_OK);
  if ((await freeBytes(dirname(to))) < st.size + SPARE) throw new Problem(diskErrors.noSpace);
  const part = `${to}${PART}`;
  try {
    await copyPart(from, part, o);
    if ((await stat(part)).size !== st.size || !(await same(from, part))) throw new Error("the copy differs");
    await chown(part, st.uid, st.gid).catch(() => {});
    await chmod(part, st.mode & 0o7777).catch(() => {});
    await utimes(part, st.atime, st.mtime).catch(() => {});
    if (await isThere(to)) throw new Problem(diskErrors.exists, { path: to });
    await move(part, to);
  } catch (err) {
    await unlink(part).catch(() => {});
    throw err;
  }
  // The new name on the disk before the old file goes.
  const dir = await open(dirname(to), "r").catch(() => null);
  await dir?.sync().catch(() => {});
  await dir?.close();
  return copied;
}

/** Every file below a folder (links as files, never followed), in path order. */
export async function filesBelow(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const x of (await readdir(dir, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const p = join(dir, x.name);
    if (x.isDirectory()) out.push(...(await filesBelow(p)));
    else out.push(p);
  }
  return out;
}

/** Removes a folder's empty folders and itself when nothing is left in it. */
export async function prune(dir: string): Promise<void> {
  for (const x of await readdir(dir, { withFileTypes: true }).catch(() => []))
    if (x.isDirectory()) await prune(join(dir, x.name));
  await rmdir(dir).catch(() => {});
}

const stemOf = (p: string) => basename(p, extname(p));
const endOf = (p: string) => extname(p).slice(1).toLowerCase();
const PICTURES = "jpg jpeg png webp gif bmp tbn".split(" ");
/** What says nothing without its film. Any other file may be somebody's: another film, music, a download. */
const ALONG = "nfo xml srt ass ssa vtt sup sub idx smi url sfv md5".split(" ");
/** What goes with a film when it carries the film's name. */
const AROUND = new Set([...ALONG, ...PICTURES, "txt"]);
/** The same for a song (Catodi Music): its lyrics, and what a CD ripper writes next to an album. */
const ALONG_MUSIC = [...ALONG, "lrc", "cue", "log", "accurip"];
/** A picture that media apps make or look for; any other one may be a photo of somebody's. */
const ARTWORK =
  /^(?:(?:.*[-.])?(?:poster|fanart|banner|landscape|(?:clear)?logo|clearart|discart|cdart|backdrop|background|thumb|keyart|characterart)|folder|cover|disc|movie|show|default|season[ -]?(?:\d+|all|specials)(?:-\w+)?)[-_ ]?\d*$/i;
const ARTWORK_DIR = /(?:^|\/)(?:extrafanart|extrathumbs|\.actors|metadata)\//i;
/** An album's covers and scans, and an artist's picture. */
const COVERS = /^(?:front|back|album|albumart\w*|booklet|inlay|inside|tray|cd|artist)[-_ ]?\d*$/i;
const COVERS_DIR = /(?:^|\/)(?:covers?|scans?|artwork|booklet)\//i;
/** A download or copy that is still being written. */
export const unfinished = (p: string) => /\.(?:part|partial~?|!qb|!ut|crdownload|aria2|tmp|catodi-part)$/i.test(p);
const picture = (rel: string) => PICTURES.includes(endOf(rel));
/**
 * Whether a file in a title's folder (path below it) may go to the trash with the title's last film, unasked. `music`:
 * of an album's folder, whose covers have more names.
 */
export const leftover = (rel: string, music = false) =>
  (music ? ALONG_MUSIC : ALONG).includes(endOf(rel)) ||
  (picture(rel) && (ARTWORK.test(stemOf(rel)) || ARTWORK_DIR.test(rel))) ||
  (music && picture(rel) && (COVERS.test(stemOf(rel)) || COVERS_DIR.test(rel))) ||
  /(?:^|\/)(?:samples?\/.*|[^/]*(?<![^/.-])sample\.\w+|theme\.\w+|\._[^/]*|\.DS_Store|Thumbs\.db|desktop\.ini|@eaDir\/.*)$/i.test(
    rel,
  );

/** A language or a flag, not the next word of a longer name (`Film II`: a number, no language). */
const marks = (word: string) => {
  const s = parseSidecar(word);
  return (!!s.language && !/^[ivx]+$/i.test(word)) || s.forced || s.hearingImpaired || s.default;
};
/**
 * Whether a name is the stem alone or the stem and something set apart from it (`Film.nfo`, `Film-thumb.jpg`,
 * `Film 2019.de.srt`, `S01E02v2.ass`), not a longer name of another film: a word after a space together with a year,
 * and among other films each of the two alone (`Film Two.srt`, `Film.Two.2003.srt` are not `Film`'s). A stem with its
 * year or episode is a whole name: what follows says more about it (`Show S01E01 The Pilot.en.srt`).
 */
export const belongs = (name: string, stem: string, among = false) => {
  const rest = name.slice(stem.length).replace(/^v\d(?![\p{L}\p{N}])/iu, "");
  if (!name.startsWith(stem) || /^[\p{L}\p{N}]/u.test(rest)) return false;
  if (/(?<!\d)(?:19|20)\d\d(?!\d)|(?<![a-z])s\d+[ ._-]*e\d+|(?<!\d)\d{1,2}x\d\d|- ?\d{2,4}$/i.test(stem)) return true;
  const after = rest.replace(/^[ ._([-]+(?:19|20)\d\d(?!\d)[)\]]?/, "");
  const year = /(?<!\d)(?:19|20)\d\d(?!\d)/.test(after);
  const word = /^\s+([\p{L}\p{N}]+)/u.exec(after)?.[1];
  const longer = !!word && !marks(word);
  return among ? !year && !longer : !(year && longer);
};

/** Whether another film next to it has the same name but for its ending: what carries the name is that one's, too. */
export const twin = async (path: string, isMedia: (name: string) => boolean) =>
  (await readdir(dirname(path)).catch(() => [])).some(
    (x) => x !== basename(path) && isMedia(x) && stemOf(x) === stemOf(path),
  );

/**
 * What lies next to a film and carries its name (`Film.nfo`, `Film-poster.jpg`, `Film.de.srt`), and nothing that
 * another film's longer name claims.
 */
export async function companions(path: string, isMedia: (name: string) => boolean, music = false): Promise<string[]> {
  const dir = dirname(path);
  const own = stemOf(path);
  const listed = (await readdir(dir, { withFileTypes: true }).catch(() => [])).filter(
    (x) => x.isFile() || x.isSymbolicLink(),
  );
  const others = listed.filter((x) => isMedia(x.name) && x.name !== basename(path)).map((x) => stemOf(x.name));
  const longer = others.filter((s) => s.length > own.length && s.startsWith(own));
  return listed
    .filter(
      (x) =>
        (AROUND.has(endOf(x.name)) || (music && endOf(x.name) === "lrc")) && belongs(x.name, own, others.length > 0),
    )
    .filter((x) => !/^\s+[\p{L}\p{N}]/u.test(x.name.slice(own.length)))
    .filter((x) => !longer.some((s) => belongs(x.name, s)))
    .map((x) => join(dir, x.name))
    .sort();
}

export const SUBS_DIR = /^(subs?|subtitles?)$/i;
/**
 * Where a film's sidecar or companion goes with it: the film's name in its path becomes the new one. A subtitle in a
 * `Subs` folder that does not name the film would belong to nobody next to other films, so in another folder it goes
 * below the film's own name.
 */
export function followTo(from: string, to: string, extra: string): string {
  const own = stemOf(from);
  const next = stemOf(to);
  const parts = relative(dirname(from), extra).split(sep);
  const subs = parts.length > 1 && SUBS_DIR.test(parts[0] ?? "") ? parts.splice(0, 1) : [];
  if (subs.length && parts.length === 1 && !parts[0]?.startsWith(own) && dirname(from) !== dirname(to))
    parts.unshift(own);
  return join(dirname(to), ...subs, ...parts.map((s) => (s.startsWith(own) ? next + s.slice(own.length) : s)));
}
