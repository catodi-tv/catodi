// The "Bester Treffer" of a search: an exact name wins (artist, then album, then song), else the first artist, album
// or song the server ranked. And the finding of playlists and podcasts, whose lists this app has anyway.
import type { SearchResult } from "./api.ts";

export type Top =
  | { kind: "artist"; item: SearchResult["artists"][number] }
  | { kind: "album"; item: SearchResult["albums"][number] }
  | { kind: "track"; item: SearchResult["tracks"][number] };

export function topResult(r: SearchResult, q: string): Top | null {
  const s = q.trim().toLowerCase();
  // Then a name that starts with the text beats one that only holds it ("Zelda: …" over "Luigi Albertelli & Zelda").
  const starts = (n: string) => n.toLowerCase().startsWith(s);
  const artist = r.artists.find((a) => a.name.toLowerCase() === s);
  if (artist) return { kind: "artist", item: artist };
  const album = r.albums.find((a) => a.title.toLowerCase() === s);
  if (album) return { kind: "album", item: album };
  const track = r.tracks.find((a) => a.title.toLowerCase() === s);
  if (track) return { kind: "track", item: track };
  const a = r.artists.find((x) => starts(x.name));
  if (a) return { kind: "artist", item: a };
  const al = r.albums.find((x) => starts(x.title));
  if (al) return { kind: "album", item: al };
  const tr = r.tracks.find((x) => starts(x.title));
  if (tr) return { kind: "track", item: tr };
  if (r.artists[0]) return { kind: "artist", item: r.artists[0] };
  if (r.albums[0]) return { kind: "album", item: r.albums[0] };
  if (r.tracks[0]) return { kind: "track", item: r.tracks[0] };
  return null;
}

const words = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/** As the server finds songs: every word typed starts a word of one of the names, accents and case aside. */
export function finds(q: string, names: readonly (string | null | undefined)[]) {
  const typed = words(q);
  const has = words(names.filter(Boolean).join(" "));
  return typed.length > 0 && typed.every((w) => has.some((x) => x.startsWith(w)));
}
