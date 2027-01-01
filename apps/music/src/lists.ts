// Whole lists of songs (a playlist, the liked songs, the library) in the play queue: a list shows its loaded part,
// and the queue takes all of it, up to the queue's limit. What is loaded plays at once; the rest arrives as IDs (a few
// hundred KB less than the songs) and the player looks the songs up as they come near.
import type { playback } from "@catodi/contract/music";
import type { z } from "zod";
import { music, type Track } from "./api.ts";
import { type EpisodeTrack, episodeTrack, isEpisode } from "./podcasts.ts";
import { around } from "./queue.ts";

/** A list the server gives by ID (contract `TrackIds`): its route, without the page's own parameters. */
export type SongList = { path: string; query?: Record<string, string | undefined> };
type TrackIds = z.output<typeof playback.TrackIds>;

const LOOKUP_BATCH = 200;

/** A song known by its ID only: everything to show is empty until `lookup` answers. */
export const bare = (id: string): Track => ({
  id,
  title: "",
  albumId: "",
  albumTitle: "",
  artists: [],
  albumArtists: [],
  discNumber: 1,
  trackNumber: null,
  durationMs: 0,
  explicit: false,
  genres: [],
  quality: { codec: "", lossless: false, bitDepth: null, sampleRate: 0, bitrateKbps: null, channels: 2 },
  art: null,
  replayGain: null,
  loudness: null,
});
export const isBare = (tr: Pick<Track, "albumId">) => tr.albumId === "";

/** The songs and episodes behind these IDs; what is gone or hidden is not in the answer. */
export async function lookup(ids: readonly string[]): Promise<Map<string, Track>> {
  const out = new Map<string, Track>();
  const all = [...new Set(ids)];
  const batches = async (of: string[], ask: (ids: string[]) => Promise<Track[]>) => {
    for (let i = 0; i < of.length; i += LOOKUP_BATCH)
      for (const tr of await ask(of.slice(i, i + LOOKUP_BATCH))) out.set(tr.id, tr);
  };
  await batches(
    all.filter((id) => !isEpisode(id)),
    async (ids) => (await music<{ items: Track[] }>("POST", "/api/v1/tracks/lookup", { ids })).items,
  );
  await batches(all.filter(isEpisode), async (ids) =>
    (await music<{ items: EpisodeTrack[] }>("POST", "/api/v1/me/episodes/lookup", { ids })).items.map(episodeTrack),
  );
  return out;
}

/** The song behind one known by its ID only; gone in the meantime, it stays as it is. */
export const known = async (tr: Track) => (isBare(tr) ? ((await lookup([tr.id])).get(tr.id) ?? tr) : tr);

const idsOf = (l: SongList, q: { at?: number; shuffle?: boolean }) =>
  music<TrackIds>("GET", l.path, undefined, { ...l.query, ...q });

/** The whole list (of a longer one the first 5000, or with `shuffle` a random 5000), songs by ID only. */
export const allOf = async (l: SongList, shuffle = false) => (await idsOf(l, { shuffle })).ids.map(bare);

/** `tracks` with the one at `at` looked up, so it can start; gone in the meantime, it is left out. */
export async function ready(tracks: Track[], at: number): Promise<Track[]> {
  const tr = tracks[at];
  if (!tr || !isBare(tr)) return tracks;
  const got = (await lookup([tr.id])).get(tr.id);
  return tracks.flatMap((x, i) => (i === at ? (got ?? []) : x));
}

/** The list around `shown`, a part of it that starts at row `from` and plays from its song `first`. */
export async function restOf(l: SongList, shown: readonly Track[], first: number, from = 0) {
  const { before, after } = around(await idsOf(l, { at: from + first }), shown, first);
  return { before: before.map(bare), after: after.map(bare) };
}
