// What core.requests asks of Catodi Music's catalogue (spec.md; core/requests spec §8): album search and
// description from MusicBrainz, and whether the library has an album, by release-group ID or else by artist and
// title (downloads from Tidal rarely carry MusicBrainz tags); tracks and artists the same way. What a request
// service found in its own catalogue (`tidal:…`) has no MusicBrainz ID: it goes by the name and artist it has there.

import { ownSubject, subjectKind } from "@catodi/request";
import type { RequestCatalog } from "@catodi/requests";
import { normalize } from "../discover/match.ts";
import type { MusicSources, TrackFact } from "../taste/sources.ts";
import type { Entity, ListedTrack, MusicBrainz, ReleaseGroup } from "./musicbrainz.ts";

const PREFIX = "mbid:release-group:";
const TRACK = "mbid:recording:";
const ARTIST = "mbid:artist:";
/** A recording or artist subject: what to ask MusicBrainz for. */
const entityOf = (s: string) =>
  s.startsWith(TRACK)
    ? { kind: "recording" as const, mbid: s.slice(TRACK.length) }
    : s.startsWith(ARTIST)
      ? { kind: "artist" as const, mbid: s.slice(ARTIST.length) }
      : null;
export const subjectOf = (mbid: string) => `${PREFIX}${mbid}`;
const mbidOfSubject = (s: string) => (s.startsWith(PREFIX) ? s.slice(PREFIX.length) : null);
const yearOf = (g: ReleaseGroup) => (g.date ? Number(g.date.slice(0, 4)) : null);
/** Cover Art Archive's front cover; the client loads it, the server never does. */
export const coverOf = (mbid: string) => `https://coverartarchive.org/release-group/${mbid}/front-250`;

type Group = Pick<ReleaseGroup, "title" | "artist"> & { releaseGroupMbid: string | null };
/** A recording or artist, or one a target found (no MusicBrainz ID). */
type Known = Pick<Entity, "name" | "artist"> & { mbid: string | null };
/** The tracks `albumFor` can land on for these release groups (one bounded read for a whole page of hits). */
export const groupTracks = (sources: MusicSources, gs: readonly Group[]) =>
  sources.find({ releaseGroupMbids: gs.flatMap((g) => g.releaseGroupMbid ?? []), albums: gs.map((g) => g.title) });
/** The tracks `entityFor` can land on for these recordings or artists. */
export const entityTracks = (sources: MusicSources, kind: "recording" | "artist", es: readonly Known[]) => {
  const ids = es.flatMap((e) => e.mbid ?? []);
  return sources.find(
    kind === "recording"
      ? { recordingMbids: ids, titles: es.map((e) => e.name) }
      : { artistMbids: ids, artists: es.map((e) => e.artist) },
  );
};

/** Whether a credit ("Ada Vale & Bo Lind") names one of these artists. */
function credits(artist: string, names: readonly string[]) {
  const credit = ` ${normalize(artist)} `;
  return names.some((a) => normalize(a) && credit.includes(` ${normalize(a)} `));
}

/** The library album that is this release group: by ID first, else the same artist and title. `all`: at least
 * `groupTracks` of it. */
export async function albumFor(sources: MusicSources, g: Group, all?: TrackFact[]) {
  const tracks = all ?? (await groupTracks(sources, [g]));
  const exact = g.releaseGroupMbid && tracks.find((t) => t.releaseGroupMbid === g.releaseGroupMbid);
  if (exact) return exact.albumId;
  const title = normalize(g.title);
  if (!title) return null;
  return tracks.find((t) => normalize(t.album) === title && credits(g.artist, t.artists))?.albumId ?? null;
}

/** The listed tracks the library album lacks: by recording ID, else by the same title. Each is a requestable track. */
export function missingTracks(listed: readonly ListedTrack[], have: readonly TrackFact[]) {
  const ids = new Set(have.flatMap((t) => (t.recordingMbid ? [t.recordingMbid] : [])));
  const titles = new Set(have.map((t) => normalize(t.title)));
  return listed
    .filter((l) => !ids.has(l.recordingMbid) && !titles.has(normalize(l.title)))
    .map((l) => ({
      subject: `${TRACK}${l.recordingMbid}`,
      disc: l.disc,
      number: l.number,
      name: l.title,
      durationMs: l.durationMs,
    }));
}

/** The library track that is this recording (by ID, else the same title and main artist), or its artist. `all`: at
 * least `entityTracks` of it. */
export async function entityFor(sources: MusicSources, kind: "recording" | "artist", e: Known, all?: TrackFact[]) {
  const tracks = all ?? (await entityTracks(sources, kind, [e]));
  const name = normalize(kind === "recording" ? e.name : e.artist);
  if (kind === "recording") {
    const hit =
      tracks.find((t) => e.mbid && t.recordingMbid === e.mbid) ??
      tracks.find((t) => name && normalize(t.title) === name && credits(e.artist, t.artists));
    return hit?.id ?? null;
  }
  for (const t of tracks) {
    // "" stands for an artist without an ID in the library.
    const i = e.mbid ? t.artistMbids.indexOf(e.mbid) : -1;
    if (i >= 0 && t.main[i]) return t.main[i] as string;
  }
  for (const t of tracks) {
    const i = t.artists.findIndex((a) => name && normalize(a) === name);
    if (i >= 0 && t.main[i]) return t.main[i] as string;
  }
  return null;
}

/** The artist's MusicBrainz ID: from the library's tags, else the one artist search finds by this very name. */
export async function artistMbid(mb: MusicBrainz, sources: MusicSources, ar: string) {
  for (const t of await sources.find({ artist: ar })) {
    const id = t.artistMbids[t.main.indexOf(ar)];
    if (id) return id;
  }
  const name = (await sources.names("artist", [ar])).get(ar);
  if (!name) return null;
  const hits = await mb.searchEntities("artist", name, 20);
  return hits && (hits.find((h) => normalize(h.name) === normalize(name))?.mbid ?? null);
}

/** "Northern Lights (Deluxe)" without the version a download's tags may lack. */
const bare = (name: string) => name.replace(/\s*\([^()]*\)$/, "") || name;

export function musicCatalog(
  mb: MusicBrainz,
  sources: () => MusicSources,
  /** Whether a file of the track or album arrived or was written since (a request again); absent: never. */
  fresh: (id: string, since: Date) => Promise<boolean> = async () => false,
): RequestCatalog {
  const have: RequestCatalog["have"] = async (subject, _libraries, since, found) => {
    const ent = entityOf(subject);
    let id: string | null = null;
    if (found) {
      // A target's own item (Tidal's ID): only its name tells whether the library has it. What came after it was
      // asked for (`since`) may go by the shorter name.
      const kind = subjectKind(subject);
      const artist = found.artist ?? "";
      const named = (name: string) =>
        kind === "album"
          ? albumFor(sources(), { releaseGroupMbid: null, title: name, artist })
          : kind === "track"
            ? entityFor(sources(), "recording", { mbid: null, name, artist })
            : entityFor(sources(), "artist", { mbid: null, name, artist: name });
      id = await named(found.name);
      if (!id && since && kind !== "artist") id = await named(bare(found.name));
    } else if (ent) {
      const e = await mb.entity(ent.kind, ent.mbid);
      id = e ? await entityFor(sources(), ent.kind, e) : null;
    } else {
      const mbid = mbidOfSubject(subject);
      const g = mbid ? await mb.lookup(mbid) : null;
      id = g ? await albumFor(sources(), g) : null;
    }
    if (id && since && !(await fresh(id, since))) id = null;
    // Music has no languages: one copy of the album (track, some of the artist) is the whole of it.
    return { titleId: id, languages: id ? [{ lang: "und", items: 1, of: 1, seasons: [] }] : [] };
  };
  return {
    // Only across the two catalogues: within one, its IDs tell apart a single and its album, or two artists of a name.
    same: (a, b) =>
      ownSubject(a.subject) !== ownSubject(b.subject) &&
      normalize(a.name) !== "" &&
      normalize(a.name) === normalize(b.name) &&
      (subjectKind(a.subject) === "artist" ||
        credits(a.artist ?? "", [b.artist ?? ""]) ||
        credits(b.artist ?? "", [a.artist ?? ""])),
    async search(q, kind) {
      if (kind === "track" || kind === "artist") {
        const k = kind === "track" ? "recording" : "artist";
        const hits = await mb.searchEntities(k, q, 20);
        if (!hits) return null;
        const all = await entityTracks(sources(), k, hits);
        return Promise.all(
          hits.map(async (e) => ({
            subject: `${kind === "track" ? TRACK : ARTIST}${e.mbid}`,
            kind,
            name: kind === "track" && e.artist ? `${e.name} · ${e.artist}` : e.name,
            called: { name: e.name, artist: kind === "track" ? e.artist : null },
            year: e.year,
            posterUrl: null,
            titleId: await entityFor(sources(), k, e, all),
          })),
        );
      }
      if (kind && kind !== "album") return [];
      const groups = await mb.search(q, 20);
      if (!groups) return null;
      const all = await groupTracks(sources(), groups);
      return Promise.all(
        groups.map(async (g) => ({
          subject: subjectOf(g.releaseGroupMbid),
          kind: "album" as const,
          name: g.artist ? `${g.title} · ${g.artist}` : g.title,
          called: { name: g.title, artist: g.artist },
          year: yearOf(g),
          posterUrl: coverOf(g.releaseGroupMbid),
          titleId: await albumFor(sources(), g, all),
        })),
      );
    },
    async describe(subject, _lang, found) {
      if (found)
        return {
          name: found.name,
          year: found.year,
          overview: found.artist,
          posterUrl: found.posterUrl ?? null,
          seasons: [],
          alt: [],
        };
      const ent = entityOf(subject);
      if (ent) {
        const e = await mb.entity(ent.kind, ent.mbid);
        if (!e) return null;
        const artist = ent.kind === "recording" ? e.artist || null : null;
        return { name: e.name, artist, year: e.year, overview: artist, posterUrl: null, seasons: [], alt: [] };
      }
      const mbid = mbidOfSubject(subject);
      const g = mbid ? await mb.lookup(mbid) : null;
      if (!g) return null;
      return {
        name: g.title,
        artist: g.artist || null,
        year: yearOf(g),
        overview: g.artist || null,
        posterUrl: coverOf(g.releaseGroupMbid),
        seasons: [],
        alt: [],
      };
    },
    // ponytail: the target's libraries are not told apart (track facts carry none); music servers have one or two.
    have,
  };
}
