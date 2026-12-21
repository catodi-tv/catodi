// `music.json` from the separate household-export tool (its README, format `catodi-music-extra` version 1): each
// person's favourite tracks, albums and artists, played tracks and playlists, as references by MusicBrainz ID, path
// and names. `planExtra` matches them against this server's scanned library and says what an import would write and
// what it could not match. Writing the plan goes through music.taste, music.playlists and music.queue (spec.md, "music.json").
import { z } from "zod";

export const EXTRA_FORMAT = "catodi-music-extra";

const Kind = z.enum(["track", "album", "artist"]);
const Ref = z.object({
  kind: Kind,
  name: z.string(),
  artist: z.string().nullish(),
  album: z.string().nullish(),
  musicbrainz: z.record(z.string(), z.string().nullish()).nullish(),
  path: z.string().nullish(),
});
export type Ref = z.infer<typeof Ref>;

const Extra = z.object({
  format: z.literal(EXTRA_FORMAT),
  version: z.literal(1),
  exportedAt: z.string(),
  people: z.array(
    z.object({
      person: z.string(),
      name: z.string(),
      favourites: z.object({ tracks: z.array(Ref), albums: z.array(Ref), artists: z.array(Ref) }),
      played: z.array(Ref.extend({ playCount: z.number().int().min(0), lastPlayedAt: z.string().nullish() })),
      playlists: z.array(z.object({ name: z.string(), entries: z.array(Ref) })),
    }),
  ),
});
export type Extra = z.infer<typeof Extra>;

export class ExtraError extends Error {}

/** Checks that `value` is a music.json this version reads, or says why not. */
export function readExtra(value: unknown): Extra {
  const v = value as { format?: unknown; version?: unknown } | null;
  if (v?.format !== EXTRA_FORMAT) throw new ExtraError("this file is not a music.json from household-export");
  if (v.version !== 1) throw new ExtraError(`this music.json has version ${String(v.version)}; this server reads 1`);
  const parsed = Extra.safeParse(value);
  if (!parsed.success)
    throw new ExtraError(`this music.json is damaged at ${parsed.error.issues[0]?.path.join(".") ?? "?"}`);
  return parsed.data;
}

/** One track, album or artist of the scanned library, with every MusicBrainz ID it carries. */
export type Entry = {
  id: string;
  kind: Ref["kind"];
  name: string;
  artist?: string | null;
  album?: string | null;
  path?: string | null;
  mbids: string[];
};

/** Which MusicBrainz IDs of a ref name the thing itself, strongest first. */
const OWN_IDS: Record<Ref["kind"], string[]> = {
  track: ["recording", "track"],
  album: ["releaseGroup", "release"],
  artist: ["artist", "albumArtist"],
};

/** Case, accents, punctuation and spacing do not count: "Beyoncé – Halo" and "beyonce halo" are one name. */
export const norm = (s: string | null | undefined) =>
  (s ?? "")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
const nameKey = (kind: string, name?: string | null, artist?: string | null, album?: string | null) =>
  [kind, norm(name), kind === "artist" ? "" : norm(artist), kind === "track" ? norm(album) : ""].join("|");

export type Via = "musicbrainz" | "path" | "name";

/** Finds a ref's library ID: by its own MusicBrainz IDs, then by path (tracks), then by names when exactly one fits. */
export function matcher(entries: Entry[]) {
  const byMbid = new Map<string, string>();
  const byPath = new Map<string, string>();
  const byName = new Map<string, string | null>();
  for (const e of entries) {
    for (const m of e.mbids) byMbid.set(`${e.kind}|${m}`, e.id);
    if (e.path) byPath.set(e.path, e.id);
    const k = nameKey(e.kind, e.name, e.artist, e.album);
    // Two library entries with one name: a name match would be a guess, so neither is matched by name.
    byName.set(k, byName.has(k) && byName.get(k) !== e.id ? null : e.id);
  }
  return (ref: Ref): { id: string; via: Via } | null => {
    for (const field of OWN_IDS[ref.kind]) {
      const m = ref.musicbrainz?.[field];
      const id = m && byMbid.get(`${ref.kind}|${m}`);
      if (id) return { id, via: "musicbrainz" };
    }
    const p = ref.kind === "track" && ref.path ? byPath.get(ref.path) : undefined;
    if (p) return { id: p, via: "path" };
    const n = byName.get(nameKey(ref.kind, ref.name, ref.artist, ref.album));
    return n ? { id: n, via: "name" } : null;
  };
}

export type ExtraPlan = {
  favourites: { person: string; kind: Ref["kind"]; id: string }[];
  plays: { person: string; trackId: string; playCount: number; lastPlayedAt: string | null }[];
  playlists: { person: string; name: string; trackIds: string[] }[];
  /** People of the file found on this server, by ID or else by name. */
  people: { name: string; person: string | null }[];
  unmatched: { name: string; what: "favourite" | "played" | "playlist"; ref: string }[];
  matchedBy: Record<Via, number>;
};

const label = (r: Ref) => [r.artist, r.album, r.name].filter(Boolean).join(" – ") + (r.path ? ` (${r.path})` : "");

/**
 * What an import of `extra` would write. `persons`: this server's people; a person of the file is found by ID (the
 * household bundle keeps them), else by name ignoring case. Refs counted twice (a track favourited and played) match
 * once each; a playlist keeps its matched entries in order and drops the rest.
 */
export function planExtra(extra: Extra, entries: Entry[], persons: { id: string; name: string }[]): ExtraPlan {
  const find = matcher(entries);
  const ids = new Set(persons.map((p) => p.id));
  const names = new Map(persons.map((p) => [p.name.toLowerCase(), p.id]));
  const plan: ExtraPlan = {
    favourites: [],
    plays: [],
    playlists: [],
    people: [],
    unmatched: [],
    matchedBy: { musicbrainz: 0, path: 0, name: 0 },
  };
  for (const p of extra.people) {
    const person = ids.has(p.person) ? p.person : (names.get(p.name.toLowerCase()) ?? null);
    plan.people.push({ name: p.name, person });
    if (!person) continue;
    const hit = (r: Ref, what: ExtraPlan["unmatched"][number]["what"]) => {
      // History and playlists hold tracks only.
      const m = what === "favourite" || r.kind === "track" ? find(r) : null;
      if (m) plan.matchedBy[m.via]++;
      else plan.unmatched.push({ name: p.name, what, ref: label(r) });
      return m?.id ?? null;
    };
    const { tracks, albums, artists } = p.favourites;
    const seen = new Set<string>();
    for (const r of [...tracks, ...albums, ...artists]) {
      const id = hit(r, "favourite");
      if (id && !seen.has(`${r.kind}|${id}`)) {
        seen.add(`${r.kind}|${id}`);
        plan.favourites.push({ person, kind: r.kind, id });
      }
    }
    const plays = new Map<string, ExtraPlan["plays"][number]>();
    for (const r of p.played) {
      const id = hit(r, "played");
      if (!id) continue;
      const at = r.lastPlayedAt ?? null;
      const was = plays.get(id);
      // Two copies of one track in the old library: their counts add up, the later last play wins.
      if (was) {
        was.playCount += r.playCount;
        if (at && (!was.lastPlayedAt || at > was.lastPlayedAt)) was.lastPlayedAt = at;
      } else plays.set(id, { person, trackId: id, playCount: r.playCount, lastPlayedAt: at });
    }
    plan.plays.push(...plays.values());
    for (const l of p.playlists)
      plan.playlists.push({
        person,
        name: l.name,
        trackIds: l.entries.flatMap((r) => hit(r, "playlist") ?? []),
      });
  }
  return plan;
}

/** The plan as lines for the CLI and the MCP answer. */
export function extraReportLines(plan: ExtraPlan): string[] {
  const matched = Object.values(plan.matchedBy).reduce((a, b) => a + b, 0);
  const all = matched + plan.unmatched.length;
  const out = [
    `People: ${plan.people.length} (${plan.people.filter((p) => p.person).length} found here)`,
    ...plan.people.filter((p) => !p.person).map((p) => `  not on this server, skipped: ${p.name}`),
    `Favourites ${plan.favourites.length}, played tracks ${plan.plays.length}, playlists ${plan.playlists.length}`,
    `Matched ${matched} of ${all}${all ? ` (${Math.round((matched / all) * 100)}%)` : ""}: by MusicBrainz ID ${plan.matchedBy.musicbrainz}, path ${plan.matchedBy.path}, name ${plan.matchedBy.name}`,
  ];
  if (plan.unmatched.length) {
    out.push(`Not found in this library (scan first, or fix the tags and export again): ${plan.unmatched.length}`);
    for (const u of plan.unmatched) out.push(`  ${u.name}, ${u.what}: ${u.ref}`);
  }
  return out;
}
