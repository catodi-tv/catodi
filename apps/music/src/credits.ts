// A song's credits for the Credits page: grouped by role in a fixed order, each person once per role and detail.
import type { library } from "@catodi/contract/music";
import type { z } from "zod";

export type TrackCredit = z.output<typeof library.TrackCredit>;

/**
 * Who a track is by, wherever it is named (rows, the player, the lock screen, what a speaker shows): its main and
 * featured artists, each once. Composers, producers and the rest are credits, not artists (SONOS-1).
 */
export const trackArtists = (tr: { artists: readonly { name: string; role: string }[] }) =>
  [...new Set(tr.artists.filter((a) => a.role === "main" || a.role === "featured").map((a) => a.name))].join(", ");

const ORDER = [
  "performer",
  "composer",
  "lyricist",
  "arranger",
  "conductor",
  "producer",
  "engineer",
  "mixer",
  "remixer",
] as const;

export function creditGroups(credits: readonly TrackCredit[]) {
  return ORDER.flatMap((role) => {
    const seen = new Set<string>();
    const people = credits.filter((c) => {
      const k = `${c.artistId}:${c.detail ?? ""}`;
      if (c.role !== role || seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    return people.length ? [{ role, people }] : [];
  });
}
