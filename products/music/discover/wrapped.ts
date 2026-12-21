// Wrapped (spec.md): one profile's year, computed from its own plays when asked. Only plays that count as a listen
// count, for every number, listening time included. Tracks the profile may not see, or that left the library, are
// not counted, nor are listens a user-state merge brought from another server (IDs `import:`, core/backup
// merge-spec.md): they were heard elsewhere. Years and days are in the server's time zone.
import { defineError, Problem } from "@catodi/kernel";
import { type Card, isScrobble, type MusicSources, type Play, type TrackFact, type Viewer } from "../taste/sources.ts";

export const wrappedErrors = {
  notReady: defineError({
    code: "wrapped.not-ready",
    status: 404,
    title: "That year is not ready: the running year opens in December.",
  }),
};

const yearStart = (year: number) => new Date(year, 0, 1).getTime();
const pad = (n: number) => String(n).padStart(2, "0");
type Counted = { play: Play; track: TrackFact };

export function createWrapped(deps: { sources: () => MusicSources; now?: () => number }) {
  const now = deps.now ?? Date.now;

  async function counted(v: Viewer, from: number, to: number): Promise<Counted[]> {
    const plays = await deps.sources().plays({ profileId: v.profileId, from, to });
    const facts = new Map(
      (await deps.sources().tracks([...new Set(plays.map((p) => p.trackId))])).map((t) => [t.id, t]),
    );
    return plays.flatMap((play) => {
      const track = facts.get(play.trackId);
      return track &&
        !play.id.startsWith("import:") &&
        !(v.kids && track.explicit) &&
        isScrobble(play.playedMs, track.durationMs)
        ? [{ play, track }]
        : [];
    });
  }

  /** The newest year that is ready: the running year only from December on. */
  function lastYear(): number {
    const today = new Date(now());
    return today.getMonth() === 11 ? today.getFullYear() : today.getFullYear() - 1;
  }

  async function years(v: Viewer): Promise<number[]> {
    const last = lastYear();
    const found = new Set(
      (await counted(v, 0, yearStart(last + 1))).map((c) => new Date(c.play.startedAt).getFullYear()),
    );
    return [...found].sort((a, b) => b - a);
  }

  async function wrapped(v: Viewer, year: number) {
    if (year > lastYear()) throw new Problem(wrappedErrors.notReady);
    const q = await counted(v, yearStart(year), yearStart(year + 1));
    type Tally = { plays: number; listenedMs: number };
    const tally = (keys: (c: Counted) => string[]) => {
      const m = new Map<string, Tally>();
      for (const c of q)
        for (const k of new Set(keys(c))) {
          const t = m.get(k) ?? { plays: 0, listenedMs: 0 };
          t.plays++;
          t.listenedMs += c.play.playedMs;
          m.set(k, t);
        }
      // Ties go to the longer listening time, then to the ID, so the answer is the same every time.
      return [...m].sort(
        ([ia, a], [ib, b]) => b.plays - a.plays || b.listenedMs - a.listenedMs || ia.localeCompare(ib),
      );
    };
    const tracks = tally((c) => [c.track.id]);
    // Main and featured count; an artist credited twice on one track counts once per play.
    const artists = tally((c) => [...c.track.main, ...c.track.featured]);
    const albums = tally((c) => [c.track.albumId]);
    const genres = tally((c) => c.track.genres);
    const pair = async <K extends "track" | "artist" | "album">(kind: K, rows: [string, Tally][], n: number) => {
      const top = rows.slice(0, n);
      const cards = new Map(
        (
          await deps.sources().cards(
            kind,
            top.map(([id]) => id),
            v,
          )
        ).map((c) => [c.id, c]),
      );
      return top.flatMap(([id, t]) => {
        const card = cards.get(id);
        return card ? [{ card, plays: t.plays, listenedMs: t.listenedMs }] : [];
      });
    };
    const genreNames = await deps.sources().names(
      "genre",
      genres.slice(0, 5).map(([id]) => id),
    );

    const months = Array<number>(12).fill(0);
    const days = new Map<string, number>();
    for (const { play } of q) {
      const dt = new Date(play.startedAt);
      months[dt.getMonth()] = (months[dt.getMonth()] ?? 0) + play.playedMs;
      const day = `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`;
      days.set(day, (days.get(day) ?? 0) + play.playedMs);
    }
    let topDay: { date: string; listenedMs: number } | null = null;
    // Ties go to the earlier day.
    for (const [date, listenedMs] of [...days].sort(([a], [b]) => a.localeCompare(b)))
      if (!topDay || listenedMs > topDay.listenedMs) topDay = { date, listenedMs };

    // Artists first heard this year: no counted listen before January. Most played first.
    const before = new Set(
      (await counted(v, 0, yearStart(year))).flatMap((c) => [...c.track.main, ...c.track.featured]),
    );
    const fresh = artists.filter(([id]) => !before.has(id));

    const strip = (rows: { card: Card; plays: number; listenedMs: number }[]) =>
      rows.map((r) => ({ card: r.card, plays: r.plays, listenedMs: r.listenedMs }));
    return {
      year,
      listenedMs: q.reduce((s, c) => s + c.play.playedMs, 0),
      plays: q.length,
      tracks: tracks.length,
      artists: artists.length,
      albums: albums.length,
      topTracks: strip(await pair("track", tracks, 50)),
      topArtists: strip(await pair("artist", artists, 10)),
      newArtists: strip(await pair("artist", fresh, 10)),
      peakMonth: q.length ? months.indexOf(Math.max(...months)) : null,
      topAlbums: strip(await pair("album", albums, 10)),
      topGenres: genres.slice(0, 5).map(([id, t]) => ({ id, name: genreNames.get(id) ?? id, plays: t.plays })),
      months,
      topDay,
    };
  }

  return { lastYear, years, wrapped };
}
