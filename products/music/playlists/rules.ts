// Smart playlist rules, evaluated in memory over the library's track facts for one profile: its plays (those that
// count as listens), ratings and favourites. Dislikes and the kids filter come from the autoplay rule afterwards.
import type { personal } from "@catodi/contract/music";
import type { z } from "zod";
import { isScrobble, type TrackFact } from "../taste/sources.ts";

export type SmartRules = z.infer<typeof personal.SmartRules>;
export type SmartRule = z.infer<typeof personal.SmartRule>;
const DAY_MS = 86_400_000;

/** What one profile did with the tracks: listens per track, ratings and favourite tracks. */
export type Own = { plays: Map<string, number>; rating: Map<string, number>; favourite: Set<string> };

export function countPlays(plays: { trackId: string; playedMs: number }[], tracks: Map<string, TrackFact>) {
  const out = new Map<string, number>();
  for (const p of plays) {
    const t = tracks.get(p.trackId);
    if (t && isScrobble(p.playedMs, t.durationMs)) out.set(p.trackId, (out.get(p.trackId) ?? 0) + 1);
  }
  return out;
}

const cmp = (left: number | null, op: "eq" | "gte" | "lte", value: number) =>
  left !== null && (op === "eq" ? left === value : op === "gte" ? left >= value : left <= value);

function holds(t: TrackFact, rule: SmartRule, own: Own, now: number): boolean {
  switch (rule.field) {
    case "genre":
      return t.genres.includes(rule.value) === (rule.op === "is");
    case "year":
      return cmp(t.year, rule.op, rule.value);
    case "plays":
      return cmp(own.plays.get(t.id) ?? 0, rule.op, rule.value);
    case "rating": {
      const r = own.rating.get(t.id);
      // An unrated track only matches `lte`.
      return rule.op === "lte" ? (r ?? 0) <= rule.value : cmp(r ?? null, rule.op, rule.value);
    }
    case "addedAt": {
      const since = now - rule.value * DAY_MS;
      return rule.op === "inLast" ? t.addedAt >= since : t.addedAt < since;
    }
    case "favourite":
      return own.favourite.has(t.id) === rule.value;
  }
}

/** Same seed, same order: a random playlist does not reshuffle between two pages. */
export function seededShuffle<T>(items: T[], seed: string): T[] {
  let h = 2166136261;
  for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    h = Math.imul(h ^ (h >>> 15), 2246822519) ^ Math.imul(h ^ (h >>> 13), 3266489917);
    const j = (h >>> 0) % (i + 1);
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

/** The matching track IDs in the rules' order (random: by id, shuffled by the caller after the autoplay rule). */
export function matchRules(tracks: TrackFact[], rules: SmartRules, own: Own, now: number): string[] {
  const ok = (t: TrackFact) =>
    rules.match === "all"
      ? rules.rules.every((r) => holds(t, r, own, now))
      : rules.rules.some((r) => holds(t, r, own, now));
  const key: Record<SmartRules["sort"], (t: TrackFact) => number | string | null> = {
    random: (t) => t.id,
    addedAt: (t) => t.addedAt,
    plays: (t) => own.plays.get(t.id) ?? 0,
    rating: (t) => own.rating.get(t.id) ?? null,
    title: (t) => t.title.toLocaleLowerCase(),
    year: (t) => t.year,
  };
  const k = key[rules.sort];
  const dir = rules.sort !== "random" && rules.order === "desc" ? -1 : 1;
  return tracks
    .filter(ok)
    .map((t) => ({ t, v: k(t) }))
    .sort((a, b) => {
      // Nulls last in either direction, then the ID.
      if (a.v === null || b.v === null) return a.v === b.v ? a.t.id.localeCompare(b.t.id) : a.v === null ? 1 : -1;
      return (a.v < b.v ? -dir : a.v > b.v ? dir : 0) || a.t.id.localeCompare(b.t.id);
    })
    .map((x) => x.t.id);
}
