// What the personal modules (taste, playlists, discover, requests) read from the library and the play history.
// W7.3 was built next to W7.1 (music.library) and W7.2 (music.queue, which keeps the plays), so it reads them
// through this one port instead of their tables: whoever owns them registers it once at start with
// `taste.useSources(…)` (servers/music wiring, see spec.md). Until then the library reads as empty.

/** One track as the personal modules see it. Times in milliseconds since the epoch. */
export type TrackFact = {
  id: string;
  title: string;
  albumId: string;
  album: string;
  /** Main and featured artist IDs, in credit order. */
  main: string[];
  featured: string[];
  /** The main artists' names in credit order (scrobbles, chart matching). */
  artists: string[];
  /** Featured artists' names, for matching "feat." credits. */
  featuredNames: string[];
  /** Genre IDs. */
  genres: string[];
  year: number | null;
  /** When its album came into the library. */
  addedAt: number;
  durationMs: number;
  explicit: boolean;
  trackNumber: number | null;
  recordingMbid: string | null;
  releaseMbid: string | null;
  releaseGroupMbid: string | null;
  /** The main artists' MusicBrainz IDs in `main`'s order ("" where unknown), so `artistMbids[i]` is `main[i]`'s. */
  artistMbids: string[];
};

/** One listen, as music.queue stores it. `seq` grows with every stored play (a late one too). */
export type Play = {
  seq: number;
  id: string;
  profileId: string;
  trackId: string;
  startedAt: number;
  playedMs: number;
  completed: boolean;
};

/** What clients get for a track, album or artist: music.library's own card, passed through as it is. */
export type Card = { id: string } & Record<string, unknown>;
export type CardKind = "track" | "album" | "artist";

export type MusicSources = {
  /**
   * The tracks with these IDs (unknown ones left out), or every track. With `who`, only the libraries that person may
   * see (core.access); no kids filter.
   */
  tracks(ids?: readonly string[], who?: Pick<Viewer, "personId">): Promise<TrackFact[]>;
  /**
   * The tracks a catalogue or chart match can land on, in ID order, read through indexes: a superset of what the
   * caller's exact rule (`normalize`, credits) keeps, so the caller filters again. Use it instead of `tracks()` for
   * anything a request answers. Without a criterion: none.
   */
  find(q: TrackQuery, who?: Pick<Viewer, "personId">): Promise<TrackFact[]>;
  /** The MusicBrainz ID of every artist with a main credit that has one (the tags', else enrichment's), most tracks
   * first. */
  mbids(): Promise<Map<string, string>>;
  /** The artists (with a main credit) of these names, by `norm` of the name: the ones an ID from outside misses. */
  named(names: readonly string[]): Promise<Map<string, string[]>>;
  /** What each artist is worth to a profile, most first: a point per listen (main credits; half after a year) and
   * some for a like or follow (`LIKE_POINTS`). Every artist it ever heard or liked; a disliked one has 0. */
  affinity(profileId: string, at: number): Promise<Map<string, number>>;
  /** The dated albums, EPs and singles MusicBrainz lists of these artists (music.enrich's discographies), newest
   * first, each with the library's editions of it. */
  releases(artistIds: readonly string[]): Promise<Release[]>;
  /** The titles of every song of these artists (main credit) in the library. */
  songs(artistIds: readonly string[]): Promise<{ artistId: string; title: string }[]>;
  /** Display names of artists, genres or albums by ID. */
  names(kind: "artist" | "genre" | "album", ids: readonly string[]): Promise<Map<string, string>>;
  /** Cards in the order of `ids`; what does not exist, is in a library the person may not see or a kids profile may
   * not see is left out. */
  cards(kind: CardKind, ids: readonly string[], v: Pick<Viewer, "personId" | "kids">): Promise<Card[]>;
  /** Those of these tracks that `cards` would show the viewer, without reading them. */
  visible(ids: readonly string[], v: Pick<Viewer, "personId" | "kids">): Promise<Set<string>>;
  /** A profile's plays (or everyone's), `from` inclusive, `to` exclusive. */
  plays(q: { profileId?: string; from?: number; to?: number }): Promise<Play[]>;
  /** A profile's listens (the scrobble rule on each play's track length) in one count: at least what reading its
   * plays and tracks counts (that also drops tracks the profile may not see), so a cheap "too few" check. */
  listens(profileId: string): Promise<number>;
  /** The household's most completed tracks of an artist (main or featured) or a genre, most first, at most `limit`
   * IDs. Reads only that artist's or genre's plays, through indexes. */
  topPlayed(of: TopOf, limit: number): Promise<string[]>;
  /** Albums of these artists (main credit) that came into the library at or after `since`, newest first. */
  newAlbums(artistIds: readonly string[], since: number): Promise<string[]>;
  /** Plays with `seq` above this, oldest first (the scrobbler's cursor). */
  playsAfter(seq: number, limit: number): Promise<Play[]>;
  /** What favourites sort by, per ID (unknown ones left out): sort title, release year, this profile's plays (an
   * album's or artist's: of its tracks, an artist's by main credit) and everyone's listeners (music_popularity). */
  sortKeys(kind: CardKind, ids: readonly string[], profileId: string): Promise<Map<string, SortKey>>;
};

/** `albumIds`: the library's editions of it, the primary first, whoever may see them. `date`: "2026", "2026-11" or
 * "2026-11-20". */
export type Release = {
  mbid: string;
  artistId: string;
  artist: string;
  title: string;
  type: "album" | "ep" | "single";
  date: string;
  albumIds: string[];
};
/** How many listens a like stands for. */
export const LIKE_POINTS = { track: 2, album: 5, artist: 10 } as const;

export type SortKey = { title: string; year: number | null; plays: number; listeners: number | null };

/** Whose tracks `topPlayed` ranks. */
export type TopOf = { artist: string } | { genre: string };

/** Any of these: the album's tracks, the artist's (main or featured), these MusicBrainz IDs, or names whose
 * `normalize` form equals a track title, album title or main artist name. */
export type TrackQuery = {
  album?: string;
  artist?: string;
  recordingMbids?: readonly string[];
  releaseGroupMbids?: readonly string[];
  artistMbids?: readonly string[];
  titles?: readonly string[];
  albums?: readonly string[];
  artists?: readonly string[];
};

export const EMPTY_SOURCES: MusicSources = {
  tracks: async () => [],
  find: async () => [],
  mbids: async () => new Map(),
  named: async () => new Map(),
  affinity: async () => new Map(),
  releases: async () => [],
  songs: async () => [],
  names: async () => new Map(),
  cards: async () => [],
  visible: async () => new Set(),
  plays: async () => [],
  listens: async () => 0,
  topPlayed: async () => [],
  playsAfter: async () => [],
  newAlbums: async () => [],
  sortKeys: async () => new Map(),
};

/** Who asks: the active profile. `kids` hides explicit tracks and refuses outside accounts. */
export type Viewer = { personId: string; profileId: string; kids: boolean };

/** A play that counts as a listen everywhere (scrobbles, Wrapped, smart playlists, mixes): ListenBrainz' rule. */
export const SCROBBLE_RULE = { minTrackMs: 30_000, fraction: 0.5, ms: 240_000 } as const;
export const isScrobble = (playedMs: number, durationMs: number) =>
  durationMs >= SCROBBLE_RULE.minTrackMs && playedMs >= Math.min(durationMs * SCROBBLE_RULE.fraction, SCROBBLE_RULE.ms);

/**
 * A cursor page of `rows` (newest first, a track may repeat) with the card of each that the viewer may see: cards are
 * asked only for the stretch the page needs, so a long history or favourites list costs one page of lookups. The
 * cursor is an index into `rows`; rows without a card (hidden, gone) are skipped.
 */
export async function cardPage<T>(
  rows: readonly T[],
  idOf: (row: T) => string,
  cards: (ids: string[]) => Promise<Card[]>,
  page: { cursor?: string; limit: number },
): Promise<{ items: [T, Card][]; nextCursor: string | null }> {
  const found = new Map<string, Card>();
  const asked = new Set<string>();
  const items: [T, Card][] = [];
  for (let i = Math.max(0, Number(page.cursor ?? 0) || 0); i < rows.length; i += page.limit + 1) {
    const chunk = rows.slice(i, i + page.limit + 1);
    const want = [...new Set(chunk.map(idOf))].filter((id) => !asked.has(id));
    for (const id of want) asked.add(id);
    if (want.length) for (const c of await cards(want)) found.set(c.id, c);
    for (const [j, row] of chunk.entries()) {
      const card = found.get(idOf(row));
      if (!card) continue;
      if (items.length === page.limit) return { items, nextCursor: String(i + j) };
      items.push([row, card]);
    }
  }
  return { items, nextCursor: null };
}

/** A kids profile sees no explicit track. */
export const visible = (v: Pick<Viewer, "kids">, t: Pick<TrackFact, "explicit">) => !(v.kids && t.explicit);
