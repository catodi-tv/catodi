// The selection behind radio and mixes, without a database (spec.md, "Radio" explains the numbers).
// A `Plan` says what the seed is and how well anything else fits; `pick` draws a batch from it.

/** One visible track as the picker sees it. `main` and `featured` are artist ids in credit order. */
export type Cand = {
  id: string;
  title: string;
  durationMs: number;
  albumId: string;
  year: number | null;
  addedAt: number;
  main: string[];
  featured: string[];
  genres: string[];
};

export type Vec = Map<string, number>;

export function cosine(a: Vec, b: Vec): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (const [k, v] of a) {
    na += v * v;
    dot += v * (b.get(k) ?? 0);
  }
  for (const v of b.values()) nb += v * v;
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/** 1 for the same year, 0.37 ten years apart; 0.5 when either is unknown. */
export const yearNear = (a: number | null, b: number | null) =>
  a === null || b === null ? 0.5 : Math.exp(-Math.abs(a - b) / 10);

/** The most the era alone gives an untagged seed: below `SIMILAR`, so it only orders what is left. */
export const ERA_ONLY = 0.1;

/**
 * How much a genre tells about a sound (inverse document frequency over the library's tracks): a genre on nearly
 * every track ("Pop") weighs little, a rare one ("K-Pop") a lot. Never 0, so a library of one genre still matches.
 */
export function genreWeights(tracks: readonly { genres: readonly string[] }[]): Vec {
  const df: Vec = new Map();
  for (const t of tracks) for (const g of t.genres) df.set(g, (df.get(g) ?? 0) + 1);
  return new Map([...df].map(([g, n]) => [g, Math.log(1 + tracks.length / n)]));
}

/** Plays of one profile closer than this belong to one listening session. */
const SESSION_GAP = 30 * 60_000;

/**
 * Which artists the household plays together: per artist, how many times each other artist was played right before or
 * after it in one profile's session (untagged music has no other way to find its neighbours).
 */
export function coListened(
  plays: readonly { profileId: string; trackId: string; startedAt: number }[],
  tracks: ReadonlyMap<string, { main: readonly string[] }>,
): Map<string, Vec> {
  const out = new Map<string, Vec>();
  const link = (a: string, b: string) => {
    const m = out.get(a) ?? new Map();
    out.set(a, m);
    m.set(b, (m.get(b) ?? 0) + 1);
  };
  const sorted = [...Map.groupBy(plays, (p) => p.profileId).values()].flatMap((own) =>
    own.sort((x, y) => x.startedAt - y.startedAt),
  );
  for (let i = 1; i < sorted.length; i++) {
    const p = sorted[i - 1] as (typeof sorted)[number];
    const q = sorted[i] as (typeof sorted)[number];
    if (p.profileId !== q.profileId || q.startedAt - p.startedAt > SESSION_GAP) continue;
    const a = tracks.get(p.trackId)?.main[0];
    const b = tracks.get(q.trackId)?.main[0];
    if (!a || !b || a === b) continue;
    link(a, b);
    link(b, a);
  }
  return out;
}

export type Plan = {
  /** The seed itself (the artist's own tracks, the decade, the genre): these fill `share` of a batch. */
  seed: (c: Cand) => boolean;
  share: number;
  /** 0..1: how well a track outside the seed fits. Under `SIMILAR` it plays only when nothing closer is left. */
  sim: (c: Cand) => number;
  /** Extra weight inside the seed (taste match for a decade, obscurity for deep cuts). */
  bias?: (c: Cand) => number;
  /** false: the radio ends when the seed runs dry instead of drifting away from it (deep cuts). */
  widen: boolean;
  /** Artists the seed is about: the two-per-batch limit on one artist does not count for them. */
  seedArtists?: Set<string>;
  /** Leads the batch when it may play and was not played lately (the track a track radio starts from). */
  first?: string;
};

export const SIMILAR = 0.15;
const PER_ARTIST = 2;
const PER_ALBUM = 2;
/** The same main artist comes back after at least this many other tracks, while the batch allows it. */
const ARTIST_GAP = 2;
/** Two tracks of one artist and title are the same song when their lengths differ by no more than this. */
const SAME_SONG_MS = 5000;

export type PickInput = {
  cands: readonly Cand[];
  /** What `AutoplayRule` let through. */
  allowed: ReadonlySet<string>;
  /** Played lately, newest last: never picked again. */
  recent: readonly string[];
  count: number;
  plan: Plan;
  /** The person's own factor for a track (favourites, ratings, skips, just heard): above 0. */
  weight: (c: Cand) => number;
  random: () => number;
};

/** The next `count` track ids in play order; fewer when the library has no more. */
export function pick({ cands, allowed, recent, count, plan, weight, random }: PickInput): string[] {
  const played = new Set(recent);
  // One song on its album, a compilation and as a second file is one song to who listens.
  const songs = new Map<string, number[]>();
  const songOf = (c: Cand) => `${c.main[0]} ${c.title.trim().toLowerCase()}`;
  const known = (c: Cand) => songs.get(songOf(c))?.some((ms) => Math.abs(ms - c.durationMs) <= SAME_SONG_MS);
  const note = (c: Cand) => songs.set(songOf(c), [...(songs.get(songOf(c)) ?? []), c.durationMs]);
  for (const c of cands) if (played.has(c.id)) note(c);
  const seed: [number, Cand][] = [];
  const similar: [number, Cand][] = [];
  const rest: [number, Cand][] = [];
  // Weighted order without replacement: the smallest of -ln(u)/w comes first, each track with odds of its weight.
  const key = (w: number) => -Math.log(1 - random()) / Math.max(w, 1e-9);
  let first: Cand | undefined;
  for (const c of cands) {
    if (!allowed.has(c.id) || known(c)) continue;
    if (c.id === plan.first) first = c;
    else if (plan.seed(c)) seed.push([key(weight(c) * (plan.bias?.(c) ?? 1)), c]);
    else {
      const s = plan.sim(c);
      // Squared, so a close match clearly beats a loose one.
      if (s >= SIMILAR) similar.push([key(s * s * weight(c)), c]);
      else rest.push([key((0.02 + s) * weight(c)), c]);
    }
  }
  const sorted = (pool: [number, Cand][]) => pool.sort((a, b) => a[0] - b[0]).map((p) => p[1]);
  const pools = { seed: sorted(seed), similar: sorted(similar), rest: plan.widen ? sorted(rest) : [] };

  const chosen: Cand[] = first ? [first] : [];
  for (const c of chosen) note(c);
  const perArtist = new Map<string, number>();
  const perAlbum = new Map<string, number>();
  const take = (pool: Cand[], upTo: number, caps: boolean) => {
    for (const c of pool) {
      if (chosen.length >= upTo) return;
      if (known(c)) continue;
      const artist = c.main[0] ?? "";
      if (caps) {
        if ((perAlbum.get(c.albumId) ?? 0) >= PER_ALBUM) continue;
        if (!plan.seedArtists?.has(artist) && (perArtist.get(artist) ?? 0) >= PER_ARTIST) continue;
      }
      perAlbum.set(c.albumId, (perAlbum.get(c.albumId) ?? 0) + 1);
      perArtist.set(artist, (perArtist.get(artist) ?? 0) + 1);
      note(c);
      chosen.push(c);
    }
  };
  // The seed's share, then what is like it, then more of the seed. The limits give way before the radio leaves
  // the seed, and a seed that takes the whole batch (a genre, a decade) is used up before anything else plays.
  const mixed = plan.share < 1;
  for (const caps of [true, false]) {
    take(pools.seed, Math.round(count * plan.share), caps);
    if (mixed) take(pools.similar, count, caps);
    take(pools.seed, count, caps);
  }
  for (const caps of [true, false]) {
    if (mixed || plan.widen) take(pools.similar, count, caps);
    take(pools.rest, count, caps);
  }

  // Play order: an artist waits `ARTIST_GAP` tracks before coming back (also across batches), and whoever has
  // the most tracks left goes first, so they are spread over the batch instead of piling up at its end.
  const byId = new Map(cands.map((c) => [c.id, c]));
  const last = recent.slice(-ARTIST_GAP).map((id) => byId.get(id)?.main[0]);
  const out: string[] = [];
  const queue = chosen.slice(0, count);
  const left = new Map<string | undefined, number>();
  for (const c of queue) left.set(c.main[0], (left.get(c.main[0]) ?? 0) + 1);
  while (queue.length) {
    let lead = 0;
    if (!(first && out.length === 0)) {
      let most = 0;
      queue.forEach((c, i) => {
        // Not among the last two is best; not the very last still beats a repeat.
        const free = last.includes(c.main[0]) ? (last.at(-1) === c.main[0] ? 0 : 1000) : 2000;
        const score = free + (left.get(c.main[0]) ?? 0);
        if (score > most) {
          most = score;
          lead = i;
        }
      });
    }
    const [c] = queue.splice(lead, 1) as [Cand];
    out.push(c.id);
    left.set(c.main[0], (left.get(c.main[0]) ?? 1) - 1);
    last.push(c.main[0]);
    if (last.length > ARTIST_GAP) last.shift();
  }
  return out;
}
