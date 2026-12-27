// What core.requests asks of Catodi Music's catalogue (spec.md; core/requests spec §8): album search and
// description from MusicBrainz, and whether the library has an album, by release-group ID or else by artist and
// title (downloads from Tidal rarely carry MusicBrainz tags). Also the name a release group has, for the Tidarr
// connector, which only knows names, and tracks and artists with the Tidal IDs MusicBrainz links to them.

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
/** The tracks `albumFor` can land on for these release groups (one bounded read for a whole page of hits). */
export const groupTracks = (sources: MusicSources, gs: readonly Group[]) =>
  sources.find({ releaseGroupMbids: gs.flatMap((g) => g.releaseGroupMbid ?? []), albums: gs.map((g) => g.title) });
/** The tracks `entityFor` can land on for these recordings or artists. */
export const entityTracks = (sources: MusicSources, kind: "recording" | "artist", es: readonly Entity[]) =>
  sources.find(
    kind === "recording"
      ? { recordingMbids: es.map((e) => e.mbid), titles: es.map((e) => e.name) }
      : { artistMbids: es.map((e) => e.mbid), artists: es.map((e) => e.artist) },
  );

/** The library album that is this release group: by ID first, else the same artist and title. `all`: at least
 * `groupTracks` of it. */
export async function albumFor(sources: MusicSources, g: Group, all?: TrackFact[]) {
  const tracks = all ?? (await groupTracks(sources, [g]));
  const exact = g.releaseGroupMbid && tracks.find((t) => t.releaseGroupMbid === g.releaseGroupMbid);
  if (exact) return exact.albumId;
  const title = normalize(g.title);
  const credit = ` ${normalize(g.artist)} `;
  if (!title) return null;
  const hit = tracks.find(
    (t) => normalize(t.album) === title && t.artists.some((a) => normalize(a) && credit.includes(` ${normalize(a)} `)),
  );
  return hit?.albumId ?? null;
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
export async function entityFor(sources: MusicSources, kind: "recording" | "artist", e: Entity, all?: TrackFact[]) {
  const tracks = all ?? (await entityTracks(sources, kind, [e]));
  const name = normalize(kind === "recording" ? e.name : e.artist);
  const credit = ` ${normalize(e.artist)} `;
  if (kind === "recording") {
    const hit =
      tracks.find((t) => t.recordingMbid === e.mbid) ??
      tracks.find(
        (t) =>
          name &&
          normalize(t.title) === name &&
          t.artists.some((a) => normalize(a) && credit.includes(` ${normalize(a)} `)),
      );
    return hit?.id ?? null;
  }
  for (const t of tracks) {
    const i = t.artistMbids.indexOf(e.mbid);
    if (i >= 0 && t.main[i]) return t.main[i] as string;
  }
  for (const t of tracks) {
    const i = t.artists.findIndex((a) => name && normalize(a) === name);
    if (i >= 0 && t.main[i]) return t.main[i] as string;
  }
  return null;
}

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
      // A target's own album (Tidal's ID): only its name tells whether the library has it.
      id = await albumFor(sources(), { releaseGroupMbid: null, title: found.name, artist: found.artist ?? "" });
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
          year: yearOf(g),
          posterUrl: coverOf(g.releaseGroupMbid),
          titleId: await albumFor(sources(), g, all),
        })),
      );
    },
    async describe(subject, _lang, found) {
      if (found)
        return { name: found.name, year: found.year, overview: found.artist, posterUrl: null, seasons: [], alt: [] };
      const ent = entityOf(subject);
      if (ent) {
        const e = await mb.entity(ent.kind, ent.mbid);
        if (!e) return null;
        const overview = ent.kind === "recording" ? e.artist || null : null;
        return { name: e.name, year: e.year, overview, posterUrl: null, seasons: [], alt: [] };
      }
      const mbid = mbidOfSubject(subject);
      const g = mbid ? await mb.lookup(mbid) : null;
      if (!g) return null;
      return {
        name: g.title,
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
