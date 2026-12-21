// Catodi IDs, frozen by docs/specs/ids.md and the vectors in vectors.json. Changing any output here breaks every
// stored ID, share link and household bundle: change the spec first, never just the code.
import { createHash } from "node:crypto";

/** Every ID prefix (architecture §5). `pe` is a cast or crew person, `us` a person who signs in. */
export const PREFIXES = {
  ti: "title",
  se: "season",
  it: "item",
  cp: "copy",
  mf: "file",
  lb: "library",
  pe: "person",
  co: "collection",
  ls: "list",
  us: "user",
  pr: "profile",
  rq: "request",
  tg: "target",
  jb: "job",
  ps: "playback session",
  wk: "worker",
  sh: "share",
  rp: "playback report",
  dv: "device",
  iv: "invite",
  ag: "agent token",
  ap: "approval",
  ac: "activity entry",
  sv: "server",
  cr: "content report",
  oc: "OAuth client",
  dl: "download",
  // Catodi Music (W7.3).
  mx: "music mix",
  pc: "podcast",
  ep: "podcast episode",
} as const;
export type Prefix = keyof typeof PREFIXES;

/** Minted once from the strongest key and stored (spec §3). */
export const CATALOGUE = ["ti", "se", "it", "mf", "pe", "co"] as const satisfies readonly Prefix[];
export type CataloguePrefix = (typeof CATALOGUE)[number];
/** Random and time-ordered (spec §5): everything that is neither catalogue nor copy. */
export type TimePrefix = Exclude<Prefix, CataloguePrefix | "cp">;

/** Bearer secrets (spec §6): session, device, agent, refresh, personal, worker. */
export const SECRET_KINDS = {
  s: "session",
  d: "device",
  a: "agent",
  r: "refresh",
  p: "personal",
  w: "worker",
} as const;
export type SecretKind = keyof typeof SECRET_KINDS;

// Crockford's base32 (https://www.crockford.com/base32.html), written lowercase.
const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";

/** Big-endian base32 of `bytes`, left-padded with zero bits to a whole number of characters (as ULID does). */
export function base32(bytes: Uint8Array): string {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  const chars = Math.ceil((bytes.length * 8) / 5);
  let out = "";
  for (let i = 0; i < chars; i++) {
    out = ALPHABET[Number(n & 31n)] + out;
    n >>= 5n;
  }
  return out;
}

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest();
/** 80 bits of SHA-256 → 16 characters. */
const hashBody = (text: string) => base32(sha256(text).subarray(0, 10));

/** Catalogue ID from a canonical key (spec §3, keys from `keys`). The prefix is part of the hashed text. */
export function catalogueId(prefix: CataloguePrefix, key: string): string {
  if (!key) throw new Error("catalogueId: empty key");
  return `${prefix}_${hashBody(`${prefix}:${key}`)}`;
}

/** Name for a `name:` key (spec §4.3): NFKD, marks removed, lowercase, every run of other characters one space. */
export function normaliseName(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

const int = (n: number, what: string) => {
  if (!Number.isSafeInteger(n) || n < 0) throw new Error(`${what}: not a non-negative integer: ${n}`);
  return String(n);
};

/** Canonical keys (spec §4), strongest first. */
export const keys = {
  tmdb: (kind: "movie" | "tv" | "episode" | "person" | "collection", id: number) => `tmdb:${kind}:${int(id, "tmdb")}`,
  imdb: (id: string) => {
    const v = id.trim().toLowerCase();
    if (!/^(tt|nm)\d+$/.test(v)) throw new Error(`imdb: not an IMDb id: ${id}`);
    return `imdb:${v}`;
  },
  tvdb: (kind: "series" | "movie" | "person", id: number) => `tvdb:${kind}:${int(id, "tvdb")}`,
  fp: (fpQuick: string) => {
    const v = fpQuick.toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(v)) throw new Error("fp: fp_quick must be 64 hex characters");
    return `fp:${v}`;
  },
  name: (name: string, year?: number) => {
    const n = normaliseName(name);
    if (!n) throw new Error(`name: nothing left after normalising: ${name}`);
    return year === undefined ? `name:${n}` : `name:${n}:${int(year, "year")}`;
  },
  season: (titleId: string, season: number) => `${titleId}:s${int(season, "season")}`,
  episode: (titleId: string, season: number, episode: number) =>
    `${titleId}:s${int(season, "season")}:e${int(episode, "episode")}`,
};

/** Key classes, strongest first (spec §3): external IDs, then name or position, then the file fingerprint. */
const keyClass = (key: string) => (/^(tmdb|imdb|tvdb):/.test(key) ? 0 : key.startsWith("fp:") ? 2 : 1);

/** What `resolveId` needs from the append-only `id_key(kind, key, id)` table of one kind. */
export type IdKeys = {
  idOf(key: string): string | undefined | Promise<string | undefined>;
  keysOf(id: string): readonly string[] | Promise<readonly string[]>;
};

/**
 * The ID of a thing known by `known` keys, strongest first (spec §3). Keys are looked up strongest first; a hit on a
 * weaker key counts only while its ID has no stronger key, so a title or episode first seen unmatched keeps its ID
 * when it is matched later, but an episode TMDB moved never takes over the ID of the one that sat at its old season
 * and episode. Without a hit the ID is minted from the strongest key, with `#2`, `#3`… on a collision. `add` lists
 * the keys to append to `id_key` (keys another ID already owns stay with it).
 */
export async function resolveId(
  prefix: CataloguePrefix,
  known: readonly string[],
  idKeys: IdKeys,
): Promise<{ id: string; add: string[] }> {
  const sorted = [...known].sort((a, b) => keyClass(a) - keyClass(b));
  const [first] = sorted;
  if (first === undefined) throw new Error("resolveId: no keys");
  let id: string | undefined;
  const add: string[] = [];
  for (const key of sorted) {
    const hit = await idKeys.idOf(key);
    if (hit === undefined) add.push(key);
    else if (id === undefined && (await idKeys.keysOf(hit)).every((k) => keyClass(k) >= keyClass(key))) id = hit;
  }
  if (id === undefined) {
    id = catalogueId(prefix, first);
    for (let n = 2; (await idKeys.keysOf(id)).length > 0; n++) id = catalogueId(prefix, `${first}#${n}`);
  }
  return { id, add };
}

/** Copy ID (spec §7): item × edition × audio language, recomputed whenever needed. */
export function copyId(itemId: string, edition: string | null, audioLang: string | null): string {
  const ed = (edition ?? "").trim().toLowerCase();
  const lang = (audioLang ?? "").trim().toLowerCase();
  return `cp_${hashBody(`cp:${itemId}:${ed}:${lang}`)}`;
}

/** The newest default-random ID's millisecond and random part: a second ID in that millisecond counts up from it. */
let lastMs = -1;
const lastRandom = new Uint8Array(10);

/**
 * Time-ordered ID (spec §5): a lowercase ULID body, 48-bit milliseconds then 80 random bits. With the default
 * randomness, IDs made in the same millisecond in this process sort in the order they were made (ULID's monotonic
 * rule: the random part counts up), so a job queue or a list ordered by ID keeps its order; the markers and admin-jobs
 * tests flaked on it. A given `random` (test vectors) is used as it is.
 */
export function newId(prefix: TimePrefix, now: number = Date.now(), random?: (b: Uint8Array) => Uint8Array): string {
  if (!Number.isSafeInteger(now) || now < 0 || now >= 2 ** 48) throw new Error(`newId: bad time ${now}`);
  const bytes = new Uint8Array(16);
  if (random) bytes.set(random(new Uint8Array(10)), 6);
  else {
    if (now === lastMs) {
      for (let i = 9; i >= 0; i--) {
        lastRandom[i] = ((lastRandom[i] as number) + 1) & 255;
        if (lastRandom[i] !== 0) break; // no carry
      }
    } else {
      crypto.getRandomValues(lastRandom);
      lastRandom[0] = (lastRandom[0] as number) & 0x7f; // headroom: counting up never wraps in practice
      lastMs = now;
    }
    bytes.set(lastRandom, 6);
  }
  for (let i = 5, t = now; i >= 0; i--, t = Math.floor(t / 256)) bytes[i] = t % 256;
  return `${prefix}_${base32(bytes)}`;
}

/** A new bearer secret (spec §6): scannable prefix plus 256 random bits as base64url. Store only `hashSecret`. */
export function newSecret(kind: SecretKind, random: (b: Uint8Array) => Uint8Array = (b) => crypto.getRandomValues(b)) {
  return `ctk_${kind}_${Buffer.from(random(new Uint8Array(32))).toString("base64url")}`;
}

/** What is stored for a secret: SHA-256 of the whole token, hex. */
export const hashSecret = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");

const HASH_BODY = /^[0-9a-hjkmnp-tv-z]{16}$/;
const TIME_BODY = /^[0-7][0-9a-hjkmnp-tv-z]{25}$/;

const bodyOf = (prefix: string) =>
  prefix === "cp" || (CATALOGUE as readonly string[]).includes(prefix) ? HASH_BODY : TIME_BODY;

/** The prefix of a well-formed Catodi ID, or null. Accepts only the canonical lowercase form. */
export function parseId(id: string): Prefix | null {
  const [, prefix = "", body = ""] = /^([a-z]{2})_(.+)$/.exec(id) ?? [];
  if (!Object.hasOwn(PREFIXES, prefix)) return null;
  return bodyOf(prefix).test(body) ? (prefix as Prefix) : null;
}

/** Exactly the IDs of `prefix` this server issues (what `parseId` accepts): the pattern for every input schema. */
export const idPattern = (prefix: Prefix) => new RegExp(`^${prefix}_${bodyOf(prefix).source.slice(1)}`);

/** The secret kind of a well-formed bearer token, or null. */
export function parseSecret(token: string): SecretKind | null {
  const m = /^ctk_([sdarpw])_[A-Za-z0-9_-]{43}$/.exec(token);
  return m ? (m[1] as SecretKind) : null;
}
