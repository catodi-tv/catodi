// The Discover page in one answer (spec.md, "Discover"): new releases, artists a profile might like, and albums the
// library lacks, from what it plays, likes and follows. Everything is read from what the jobs keep (music.enrich's
// discographies, the similar artists): no outside service is asked here, so the page never waits for one.

import type { Album } from "../library/query.ts";
import { coverOf, subjectOf } from "../requests/catalog.ts";
import type { Card, MusicSources, Release, Viewer } from "../taste/sources.ts";
import { normalize } from "./match.ts";
import type { Similar, SimilarArtists } from "./similar.ts";

const DAY = 86_400_000;
/** A release is new for this long. */
export const NEW_DAYS = 90;
/** The artists the page is about: the ones worth most to the profile (`MusicSources.affinity`), each at least about
 * three recent listens. */
const TOP = 100;
const MIN_POINTS = 2.5;
/** How many a shelf shows (artists: of each kind), how many of one artist, and how many names say why. */
const SHOWN = 20;
const NEW_PER_ARTIST = 3;
const MISSING_PER_ARTIST = 2;
const BECAUSE = 2;
/** Which of an artist's new ones come first. */
const RANK = { album: 0, ep: 1, single: 2 };

/** A release on a shelf: the library's `album`, else what can be requested (`subject`). */
export type Shown = {
  subject: string | null;
  name: string;
  artist: string;
  date: string;
  posterUrl: string | null;
  album: Card | null;
};
export type Suggested = { mbid: string; name: string; artist: Card | null; because: string[] };
export type DiscoverScreen = {
  state: "listen" | "off" | "ready";
  releases: Shown[];
  artists: Suggested[];
  missing: Shown[];
};

const lacking = (r: Release): Shown => ({
  subject: subjectOf(r.mbid),
  name: r.title,
  artist: r.artist,
  date: r.date,
  posterUrl: coverOf(r.mbid),
  album: null,
});

export function createDiscover(deps: {
  sources: () => MusicSources;
  similar: Pick<SimilarArtists, "kept" | "here">;
  /** Tells music.enrich whose new releases people look for. */
  refresh(artistIds: readonly string[]): Promise<void>;
  /** The household's "nothing leaves the server" switch (`enrich.enabled`). */
  enabled(): boolean;
  now?: () => number;
}) {
  const now = deps.now ?? Date.now;
  const src = () => deps.sources();
  const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);

  /** What came out in the last 90 days, newest first, then what is announced, soonest first. */
  async function newOnes(v: Viewer, artistIds: string[], all: readonly Release[]): Promise<Shown[]> {
    const from = now() - NEW_DAYS * DAY;
    const [today, since] = [dayOf(now()), dayOf(from)];
    const fresh = all.filter((r) => r.date >= since);
    // Albums that came in lately and are from this year by their tags, which MusicBrainz does not list (yet).
    const listed = new Set(all.flatMap((r) => r.albumIds));
    const arrived = (await src().newAlbums(artistIds, from)).filter((id) => !listed.has(id));
    const singles = fresh.filter((r) => r.type === "single" && !r.albumIds.length);
    const [cards, songs] = await Promise.all([
      src().cards("album", [...fresh.flatMap((r) => r.albumIds), ...arrived], v),
      src().songs([...new Set(singles.map((r) => r.artistId))]),
    ]);
    const byId = new Map(cards.map((c) => [c.id, c]));
    const song = (artistId: string, title: string) => `${artistId}:${normalize(title)}`;
    const have = new Set(songs.map((t) => song(t.artistId, t.title)));

    const taken = new Set<string>();
    const out: Shown[] = [];
    for (const list of Map.groupBy(fresh, (r) => r.artistId).values()) {
      let n = 0;
      for (const r of list.sort((a, b) => RANK[a.type] - RANK[b.type])) {
        const album = r.albumIds.flatMap((id) => byId.get(id) ?? [])[0];
        // In a library this person may not see: neither theirs to play nor to ask for. A kid asks for nothing.
        if (!album && (r.albumIds.length || v.kids || (r.type === "single" && have.has(song(r.artistId, r.title)))))
          continue;
        // One card for a single and the album of its name, for two editions, and for a release two artists share.
        const keys = [r.mbid, song(r.artistId, r.title), ...(album ? [album.id] : [])];
        if (n === NEW_PER_ARTIST || keys.some((k) => taken.has(k))) continue;
        for (const k of keys) taken.add(k);
        out.push(album ? { ...lacking(r), subject: null, posterUrl: null, album } : lacking(r));
        n++;
      }
    }
    for (const id of arrived) {
      const album = byId.get(id);
      if (!album) continue;
      const { title, year, artists, addedAt } = album as unknown as Album;
      if ((year ?? 0) < Number(since.slice(0, 4)) || !artists.some((a) => artistIds.includes(a.artistId))) continue;
      const artist = artists.map((a) => a.name).join(", ");
      out.push({ subject: null, name: title, artist, date: addedAt.slice(0, 10), posterUrl: null, album });
    }
    out.sort((a, b) => b.date.localeCompare(a.date));
    return [
      ...out.filter((r) => r.date <= today).slice(0, SHOWN),
      ...out
        .filter((r) => r.date > today)
        .reverse()
        .slice(0, SHOWN),
    ];
  }

  /** The newest studio albums the library lacks, one of each artist (most played first), then a second one. */
  function gaps(artistIds: readonly string[], all: readonly Release[], skip: ReadonlySet<string | null>): Shown[] {
    const today = dayOf(now());
    const of = Map.groupBy(
      all.filter((r) => r.type === "album" && !r.albumIds.length && r.date <= today && !skip.has(subjectOf(r.mbid))),
      (r) => r.artistId,
    );
    const rounds = Array.from({ length: MISSING_PER_ARTIST }, (_, i) => artistIds.flatMap((a) => of.get(a)?.[i] ?? []));
    return [...new Map(rounds.flat().map((r) => [r.mbid, lacking(r)])).values()].slice(0, SHOWN);
  }

  /** Who the same people listen to as the profile's artists, by how many of those point there and how strongly:
   * artists the library lacks, or has and the profile never played. */
  async function alike(v: Viewer, points: ReadonlyMap<string, number>, top: readonly string[]): Promise<Suggested[]> {
    const mbids = await src().mbids();
    const kept = await deps.similar.kept(top.flatMap((a) => mbids.get(a) ?? []));
    const found = new Map<string, { s: Similar; score: number; from: { id: string; n: number }[] }>();
    for (const id of top)
      for (const s of kept.get(mbids.get(id) ?? "") ?? []) {
        const f = found.get(s.mbid) ?? { s, score: 0, from: [] };
        const n = s.score * Math.log2(1 + (points.get(id) ?? 0));
        f.score += n;
        f.from.push({ id, n });
        found.set(s.mbid, f);
      }
    const ranked = [...found.values()].sort((a, b) => b.score - a.score || a.s.mbid.localeCompare(b.s.mbid));
    const have = await deps.similar.here(
      ranked.map((f) => f.s),
      mbids,
    );
    // Known to the profile already: played, liked, followed or disliked.
    const fresh = ranked.filter((f) => !have.get(f.s.mbid)?.some((id) => points.has(id)));
    const own = fresh.flatMap((f) => have.get(f.s.mbid)?.[0] ?? []);
    const [cards, names] = await Promise.all([
      src().cards("artist", own.slice(0, 3 * SHOWN), v),
      src().names("artist", top),
    ]);
    const byId = new Map(cards.slice(0, SHOWN).map((c) => [c.id, c]));
    let wanted = v.kids ? 0 : SHOWN;
    return fresh.flatMap((f) => {
      const id = have.get(f.s.mbid)?.[0];
      const artist = (id && byId.get(id)) || null;
      if (id ? !artist : wanted-- <= 0) return [];
      const because = f.from
        .sort((a, b) => b.n - a.n)
        .slice(0, BECAUSE)
        .flatMap((x) => names.get(x.id) ?? []);
      return [{ mbid: f.s.mbid, name: artist ? String(artist.name) : f.s.name, artist, because }];
    });
  }

  return {
    async screen(v: Viewer): Promise<DiscoverScreen> {
      const points = await src().affinity(v.profileId, now());
      const top = [...points].flatMap(([id, n]) => (n >= MIN_POINTS ? id : [])).slice(0, TOP);
      if (!top.length) return { state: "listen", releases: [], artists: [], missing: [] };
      const [all, artists] = await Promise.all([src().releases(top), alike(v, points, top), deps.refresh(top)]);
      const releases = await newOnes(v, top, all);
      return {
        state: deps.enabled() ? "ready" : "off",
        releases,
        artists,
        missing: v.kids ? [] : gaps(top, all, new Set(releases.map((r) => r.subject))),
      };
    },
  };
}
export type DiscoverPage = ReturnType<typeof createDiscover>;
