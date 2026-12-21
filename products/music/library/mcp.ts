// The music shapes as the MCP tools answer them: a track, album or artist row in a few fields, so a search of 50 or a
// chart of 100 stays small. The apps' HTTP answers keep the full shapes (contract/music/library.ts); a row an agent
// wants in full it opens with music_browse.
import type { library as contract } from "@catodi/contract/music";
import type { z } from "zod";

type Track = z.infer<typeof contract.Track>;
type Album = z.infer<typeof contract.Album>;
type Credit = z.infer<typeof contract.Credit>;

const names = (cs: Credit[], role: Credit["role"]) =>
  cs
    .filter((c) => c.role === role)
    .map((c) => c.name)
    .join(", ");
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isTrack = (v: Record<string, unknown>): v is Track =>
  typeof v.id === "string" && v.id.startsWith("tr_") && isObject(v.quality);
const isAlbum = (v: Record<string, unknown>): v is Album =>
  typeof v.id === "string" && v.id.startsWith("al_") && typeof v.trackCount === "number";

export const trackRow = (t: Track) => {
  const q = t.quality;
  return {
    id: t.id,
    title: t.title,
    artist: names(t.artists, "main"),
    ...(t.artists.some((c) => c.role === "featured") ? { featured: names(t.artists, "featured") } : {}),
    artistId: t.artists.find((c) => c.role === "main")?.artistId ?? null,
    album: t.albumTitle,
    albumId: t.albumId,
    ...(t.discNumber > 1 ? { disc: t.discNumber } : {}),
    n: t.trackNumber,
    durationS: Math.round(t.durationMs / 1000),
    ...(t.explicit ? { explicit: true } : {}),
    quality: `${q.codec}${q.bitDepth ? ` ${q.bitDepth}/${q.sampleRate / 1000}` : q.bitrateKbps ? ` ${q.bitrateKbps}k` : ""}`,
  };
};

export const albumRow = (a: Album) => ({
  id: a.id,
  title: a.title,
  artist: a.artists.length ? names(a.artists, "main") || a.artists.map((c) => c.name).join(", ") : "Various",
  year: a.year,
  type: a.type,
  tracks: a.trackCount,
  durationS: Math.round(a.durationMs / 1000),
  ...(a.versions ? { versions: a.versions } : {}),
});

/**
 * Every track and album inside an answer in its row form, at any depth. An album with its tracks (music_browse)
 * keeps its genres and cover, and its tracks leave out what the album already says.
 */
export function compact(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(compact);
  if (!isObject(v)) return v;
  if (isTrack(v)) return trackRow(v);
  if (isAlbum(v)) {
    const tracks = (v as { tracks?: unknown }).tracks;
    if (!Array.isArray(tracks)) return albumRow(v);
    const row = albumRow(v);
    return {
      ...row,
      genres: v.genres.map((g) => g.name),
      art: v.art,
      tracks: (tracks as Track[]).map((t) => {
        const { album: _, albumId: _a, artist, artistId, ...r } = trackRow(t);
        return artist === row.artist ? r : { ...r, artist, artistId };
      }),
    };
  }
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, compact(x)]));
}
