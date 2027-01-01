// Radio and mixes (spec.md, "Radio"): the library's tags, the profile's own history and, for what is near, the similar
// artists music.discover keeps (similar.ts). "May this play" is the autoplay rule alone (music.taste): nothing here decides it.
import { newId } from "@catodi/ids";
import { defineError, Problem } from "@catodi/kernel";
import type { Db } from "@catodi/kernel/db";
import { and, eq, sql } from "drizzle-orm";
import { isScrobble, type TrackFact, type Viewer } from "../taste/sources.ts";
import type { TasteCore } from "../taste/taste.ts";
import { type Cand, coListened, cosine, ERA_ONLY, genreWeights, type Plan, pick, type Vec, yearNear } from "./pick.ts";
import { musicMix, musicRadioState } from "./schema.ts";

const DAY = 86_400_000;
/** A radio never repeats inside its last 100 tracks, or half of what may play in a small library. */
export const RADIO_MEMORY = 100;
/** Listens a profile needs before mixes are made. */
export const MIX_MIN_LISTENS = 10;
const MIX_SIZE = 30;
const MIX_MIN_TRACKS = 10;
/** An album of more main artists than this is about its tracks, not about everything its artists ever made. */
const COMPILATION = 3;

export type RadioSeed =
  | { kind: "track" | "album" | "artist" | "genre"; id: string }
  | { kind: "decade"; year: number }
  | { kind: "deepCuts"; id?: string };
export type MixKind = "daily" | "genre" | "rediscover" | "new";
type TitleParts = { artists?: string[]; genre?: string; n?: number };

export const radioErrors = {
  seedNotFound: defineError({
    code: "radio.seed-not-found",
    status: 404,
    title: "No such track, album, artist or genre.",
  }),
  mixNotFound: defineError({ code: "mix.not-found", status: 404, title: "No such mix." }),
};

type Stat = { listens: number; skips: number; last: number };
type ArtistProfile = { genres: Vec; year: number | null; tracks: number };

export const seedKey = (seed: RadioSeed) =>
  seed.kind === "decade" ? `decade:${seed.year}` : "id" in seed && seed.id ? `${seed.kind}:${seed.id}` : seed.kind;

const add = (v: Vec, k: string, n = 1) => v.set(k, (v.get(k) ?? 0) + n);
const RATING = [0.2, 0.4, 0.7, 1, 1.4, 1.8];

export function createRadio(deps: {
  db: Db;
  taste: TasteCore;
  /** The library's artists near each of these (similar.ts); without it tags and the household's plays decide. */
  near?: (artistIds: readonly string[]) => Promise<Map<string, Vec>>;
  now?: () => number;
  random?: () => number;
}) {
  const d = deps.db.db;
  const now = deps.now ?? Date.now;
  const random = deps.random ?? Math.random;
  const src = () => deps.taste.sources();

  /**
   * What one request works on: every track the profile may see, and what it did with them.
   * shortcut: weighs every track and reads every play per call (0.7 s at 100 000 of each), count the plays in SQL once
   * that shows.
   */
  async function load(v: Viewer) {
    const [facts, everyone, likedRows] = await Promise.all([
      src().tracks(undefined, v),
      src().plays({}),
      deps.taste.liked(v.profileId),
    ]);
    const plays = everyone.filter((p) => p.profileId === v.profileId);
    // How much each genre tells (pick.ts): "Pop" on half the library says little, "K-Pop" a lot.
    const idf = genreWeights(facts);
    const gw = (g: string) => idf.get(g) ?? 1;
    const byId = new Map(facts.filter((t) => !v.kids || !t.explicit).map((t) => [t.id, t]));
    const cands: Map<string, Cand> = byId;

    // An artist's sound, as far as tags tell: its genres by track count and its middle year.
    const artists = new Map<string, ArtistProfile & { years: number }>();
    for (const c of cands.values())
      for (const a of c.main) {
        const p = artists.get(a) ?? { genres: new Map(), year: null, tracks: 0, years: 0 };
        artists.set(a, p);
        p.tracks++;
        for (const g of c.genres) add(p.genres, g, gw(g));
        if (c.year !== null) {
          p.year = ((p.year ?? 0) * p.years + c.year) / (p.years + 1);
          p.years++;
        }
      }

    // A listen is what a scrobble is; a skip is a track left inside half a minute.
    const stats = new Map<string, Stat>();
    for (const p of plays) {
      const t = byId.get(p.trackId);
      if (!t) continue;
      const s = stats.get(p.trackId) ?? { listens: 0, skips: 0, last: 0 };
      stats.set(p.trackId, s);
      s.last = Math.max(s.last, p.startedAt);
      if (isScrobble(p.playedMs, t.durationMs)) s.listens++;
      if (!p.completed && p.playedMs >= 2000 && p.playedMs < 30_000) s.skips++;
    }
    // How much the household plays a track: the only popularity there is without an outside service.
    const household = new Map<string, number>();
    let top = 0;
    for (const p of everyone)
      if (p.completed) {
        const n = (household.get(p.trackId) ?? 0) + 1;
        household.set(p.trackId, n);
        top = Math.max(top, n);
      }
    const liked = new Map(likedRows.map((l) => [`${l.kind}:${l.refId}`, l]));
    const together = coListened(everyone, byId);

    const at = now();
    /** The profile's taste as genres, and how much it plays each artist; old listens fade (half in 60 days). */
    const taste: Vec = new Map();
    const artistPlays: Vec = new Map();
    let listens = 0;
    for (const [id, s] of stats) {
      const c = cands.get(id);
      if (!c || !s.listens) continue;
      listens += s.listens;
      const w = s.listens * 0.5 ** ((at - s.last) / (60 * DAY));
      for (const g of c.genres) add(taste, g, w * gw(g));
      for (const a of c.main) add(artistPlays, a, w);
    }

    const stat = (c: Cand) => stats.get(c.id) ?? { listens: 0, skips: 0, last: 0 };
    /** The profile's own factor for a track; a dislike is not here, the autoplay rule takes it out altogether. */
    const weight = (c: Cand) => {
      const s = stat(c);
      const own = liked.get(`track:${c.id}`);
      let w = (s.listens + 1) / (s.listens + 2 * s.skips + 1); // skipped more than heard: rarely again
      w *= 1 + 0.1 * Math.min(s.listens, 5); // a little pull towards what they know
      if (own?.favourite) w *= 1.6;
      if (own && own.rating !== null) w *= RATING[own.rating] ?? 1;
      if (c.main.some((a) => liked.get(`artist:${a}`)?.favourite)) w *= 1.3;
      if (liked.get(`album:${c.albumId}`)?.favourite) w *= 1.2;
      if (at - s.last < 2 * 3_600_000)
        w *= 0.1; // just heard, anywhere
      else if (at - s.last < DAY) w *= 0.5;
      if (top) w *= 1 + (0.25 * Math.log1p(household.get(c.id) ?? 0)) / Math.log1p(top);
      return w;
    };

    /** How well a track fits a sound: its artist counts more than its own tags, the era bends both. */
    const simTo = (p: { genres: Vec; year: number | null; near?: Vec }) => (c: Cand) => {
      const artist = artists.get(c.main[0] ?? "");
      const near = Math.max(0, ...c.main.map((a) => p.near?.get(a) ?? 0));
      // Untagged: the era alone orders what is left but never makes a track "similar" (a BTS radio of an untagged
      // album drifted to anything from the same years, 1 Dec).
      if (p.genres.size === 0) return Math.max(near, p.year === null ? 0 : ERA_ONLY * yearNear(c.year, p.year));
      const own = cosine(new Map(c.genres.map((g) => [g, gw(g)])), p.genres) * (0.5 + 0.5 * yearNear(c.year, p.year));
      const theirs = artist ? cosine(artist.genres, p.genres) * (0.5 + 0.5 * yearNear(artist.year, p.year)) : 0;
      return Math.max(0.6 * theirs + 0.4 * own, near);
    };
    const tasteSim = (c: Cand) => 0.3 + cosine(artists.get(c.main[0] ?? "")?.genres ?? new Map(), taste);
    const credited = (c: Cand, artist: string) => c.main.includes(artist) || c.featured.includes(artist);
    // The facts are read already: the rule takes them instead of reading the whole library a second time.
    const allowed = new Set(await deps.taste.autoplay(v, [...cands.keys()], byId));

    return {
      cands,
      artists,
      stat,
      household,
      liked,
      gw,
      together,
      taste,
      artistPlays,
      listens,
      weight,
      simTo,
      tasteSim,
      credited,
      at,
      allowed,
    };
  }
  type Loaded = Awaited<ReturnType<typeof load>>;
  type Lib = Loaded & { alike: Map<string, Vec> };
  const withNear = async (lib: Loaded, artists: readonly string[]): Promise<Lib> => ({
    ...lib,
    alike: (artists.length && (await deps.near?.(artists))) || new Map(),
  });

  /** The artists a seed is about; none for a genre, a decade or a compilation of many. */
  function seedArtists(lib: Loaded, seed: RadioSeed): string[] {
    if (seed.kind === "artist") return [seed.id];
    if (seed.kind === "track") return lib.cands.get(seed.id)?.main ?? [];
    if (seed.kind !== "album") return [];
    const of = new Set([...lib.cands.values()].flatMap((c) => (c.albumId === seed.id ? c.main : [])));
    return of.size > COMPILATION ? [] : [...of];
  }

  /**
   * The sound of some tracks, and the artists near `of`: who shares a track with them, who the household plays right
   * before or after them, and who the same people listen to (they fit although tags may differ or be missing).
   */
  function soundOf(lib: Lib, tracks: Cand[], of: Set<string>) {
    const genres: Vec = new Map();
    const near: Vec = new Map();
    const years: number[] = [];
    const closer = (b: string, n: number) => {
      if (!of.has(b)) near.set(b, Math.max(near.get(b) ?? 0, n));
    };
    for (const a of of) {
      for (const [b, n] of lib.together.get(a) ?? []) closer(b, 0.3 + 0.1 * Math.min(n, 3));
      for (const [b, n] of lib.alike.get(a) ?? []) closer(b, n);
    }
    for (const c of tracks) {
      for (const g of c.genres) add(genres, g, lib.gw(g));
      if (c.year !== null) years.push(c.year);
      if ([...c.main, ...c.featured].some((a) => of.has(a))) for (const a of [...c.main, ...c.featured]) closer(a, 0.6);
    }
    const year = years.length ? years.reduce((a, b) => a + b, 0) / years.length : null;
    return { genres, year, near };
  }

  function planFor(lib: Lib, seed: RadioSeed): Plan {
    const all = [...lib.cands.values()];
    switch (seed.kind) {
      case "artist": {
        const of = new Set([seed.id]);
        const own = all.filter((c) => lib.credited(c, seed.id));
        return {
          seed: (c) => lib.credited(c, seed.id),
          share: 0.35,
          sim: lib.simTo(soundOf(lib, own, of)),
          widen: true,
          seedArtists: of,
        };
      }
      case "track": {
        const track = lib.cands.get(seed.id);
        const of = new Set(track?.main);
        const own = all.filter((c) => c.main.some((a) => of.has(a)));
        const sound = soundOf(lib, own, of);
        // The track's own tags count before its artist's: a ballad of a metal band starts a ballad radio.
        if (track?.genres.length) sound.genres = new Map(track.genres.map((g) => [g, lib.gw(g)]));
        if (track && track.year !== null) sound.year = track.year;
        return {
          seed: (c) => c.main.some((a) => of.has(a)),
          share: 0.25,
          sim: lib.simTo(sound),
          widen: true,
          seedArtists: of,
          first: seed.id,
        };
      }
      case "album": {
        const tracks = all.filter((c) => c.albumId === seed.id);
        const of = new Set(tracks.flatMap((c) => c.main));
        const compilation = of.size > COMPILATION;
        return {
          seed: compilation ? (c) => c.albumId === seed.id : (c) => c.main.some((a) => of.has(a)),
          share: compilation ? 0.2 : 0.3,
          sim: lib.simTo(soundOf(lib, tracks, compilation ? new Set() : of)),
          widen: true,
          seedArtists: compilation ? undefined : of,
        };
      }
      case "genre": {
        // The genre and what is tagged together with it, so a small genre widens to its neighbours first.
        const sound = soundOf(
          lib,
          all.filter((c) => c.genres.includes(seed.id)),
          new Set(),
        );
        return { seed: (c) => c.genres.includes(seed.id), share: 1, sim: lib.simTo(sound), widen: true };
      }
      case "decade":
        return {
          seed: (c) => c.year !== null && c.year >= seed.year && c.year < seed.year + 10,
          share: 1,
          // Out of the decade only when it is used up, and then the nearest years in the profile's taste.
          sim: lib.simTo({ genres: lib.taste, year: seed.year + 4.5 }),
          bias: lib.tasteSim,
          widen: true,
        };
      case "deepCuts": {
        const artist = seed.id;
        const known = (c: Cand) =>
          lib.artistPlays.size === 0 ||
          c.main.some((a) => lib.artistPlays.has(a) || lib.liked.get(`artist:${a}`)?.favourite);
        const rarely = (c: Cand) => {
          const s = lib.stat(c);
          return s.listens === 0 || (s.listens === 1 && lib.at - s.last > 180 * DAY);
        };
        return {
          // Of one artist; else the unheard tracks of the artists the profile already plays.
          seed: (c) => rarely(c) && (artist ? lib.credited(c, artist) : known(c)),
          share: 1,
          sim: () => 0,
          bias: (c) => lib.tasteSim(c) / (1 + (lib.household.get(c.id) ?? 0)),
          widen: false,
          seedArtists: artist ? new Set([artist]) : undefined,
        };
      }
    }
  }

  /** The seed's name; undefined when the profile cannot see it (null: a decade or deep cuts without an artist). */
  async function seedName(v: Viewer, seed: RadioSeed, lib: Loaded): Promise<string | null | undefined> {
    if (seed.kind === "decade") return null;
    if (seed.kind === "deepCuts" && !seed.id) return null;
    const id = (seed as { id: string }).id;
    if (seed.kind === "genre") {
      if (![...lib.cands.values()].some((c) => c.genres.includes(id))) return undefined;
      return (await src().names("genre", [id])).get(id) ?? id;
    }
    const kind = seed.kind === "deepCuts" ? "artist" : seed.kind;
    const [card] = await src().cards(kind, [id], v);
    if (!card) return undefined;
    if (kind === "track") return String(card.title ?? "");
    return (await src().names(kind, [id])).get(id) ?? String(card.title ?? card.name ?? "");
  }

  // ---------------------------------------------------------------------------------------------- mixes

  async function mixRows(profileId: string) {
    return d.select().from(musicMix).where(eq(musicMix.profileId, profileId)).orderBy(musicMix.position);
  }
  const sameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString();

  /**
   * Makes the profile's mixes anew and replaces the old ones as a whole. `listens`: the cheap count
   * (`sources.listens`); below the minimum the library is not read at all. `seen`: the first row's ID when the
   * visit decided to build; another visit that replaced it meanwhile wins (its mix IDs are already out).
   */
  /** The build running per profile in this process (`mixes`); the advisory lock still guards other processes. */
  const building = new Map<string, Promise<void>>();

  async function rebuild(v: Viewer, listens: number, seen: string | null) {
    const loaded = listens >= MIX_MIN_LISTENS ? await load(v) : null;
    const top = [...(loaded?.artistPlays ?? [])].sort((a, b) => b[1] - a[1]).slice(0, 30);
    const lib =
      loaded &&
      (await withNear(
        loaded,
        top.map(([a]) => a),
      ));
    const rows: (typeof musicMix.$inferInsert)[] = [];
    if (lib && lib.listens >= MIX_MIN_LISTENS) {
      const all = [...lib.cands.values()];
      const artistIds = [...new Set(all.flatMap((c) => c.main))];
      const names = await src().names("artist", artistIds);
      const used: string[] = []; // one track, one mix
      const make = (kind: MixKind, plan: Plan, parts: TitleParts = {}, min = MIX_MIN_TRACKS) => {
        const ids = pick({
          cands: all,
          allowed: lib.allowed,
          recent: used,
          count: MIX_SIZE,
          plan,
          weight: lib.weight,
          random,
        });
        if (ids.length < min) return false;
        used.push(...ids);
        // The subtitle names the artists with the most tracks in it.
        const counts: Vec = new Map();
        for (const id of ids) add(counts, lib.cands.get(id)?.main[0] ?? "");
        const artists = [...counts]
          .sort((a, b) => b[1] - a[1])
          .flatMap(([a]) => names.get(a) ?? [])
          .slice(0, 3);
        rows.push({
          id: newId("mx", lib.at),
          profileId: v.profileId,
          kind,
          titleParts: { artists, ...parts },
          trackIds: ids,
          position: rows.length,
          generatedAt: new Date(lib.at),
        });
        return true;
      };

      // Daily mixes: the artists played most, grouped by sound; each group is one mix with what is like it.
      const grouped = new Set<string>();
      let n = 0;
      for (const [centre] of top) {
        if (n >= 3) break;
        if (grouped.has(centre)) continue;
        const sound = lib.artists.get(centre)?.genres ?? new Map();
        const group = new Set(
          top.flatMap(([a]) =>
            !grouped.has(a) &&
            (a === centre ||
              cosine(lib.artists.get(a)?.genres ?? new Map(), sound) >= 0.5 ||
              (lib.alike.get(centre)?.get(a) ?? 0) >= 0.7)
              ? a
              : [],
          ),
        );
        for (const a of group) grouped.add(a);
        const own = all.filter((c) => c.main.some((a) => group.has(a)));
        const plan: Plan = {
          seed: (c) => c.main.some((a) => group.has(a)),
          share: 0.7,
          sim: lib.simTo(soundOf(lib, own, group)),
          widen: false,
        };
        if (make("daily", plan, { n: n + 1 })) n++;
      }

      // The two genres played most.
      const topGenres = [...lib.taste].sort((a, b) => b[1] - a[1]).slice(0, 2);
      const genreNames = await src().names(
        "genre",
        topGenres.map(([g]) => g),
      );
      for (const [genre] of topGenres)
        make(
          "genre",
          { seed: (c) => c.genres.includes(genre), share: 1, sim: () => 0, widen: false },
          { genre: genreNames.get(genre) ?? "" },
        );

      // Rediscover: heard more than once, not for three months; the more it was played, the likelier.
      make("rediscover", {
        seed: (c) => lib.stat(c).listens >= 2 && lib.at - lib.stat(c).last > 90 * DAY,
        share: 1,
        sim: () => 0,
        bias: (c) => lib.stat(c).listens,
        widen: false,
      });

      // New: what came into the library in the last 30 days, nearest the profile's taste, unheard first.
      make("new", {
        seed: (c) => lib.at - c.addedAt < 30 * DAY,
        share: 1,
        sim: () => 0,
        bias: (c) => lib.tasteSim(c) * (lib.stat(c).listens ? 0.5 : 1),
        widen: false,
      });
    }
    // Nothing to make today: one empty row (never shown) marks the day, with the listen count it was decided at
    // (`n`), so the next visit builds again only once there are more listens than that.
    const at = lib?.at ?? now();
    if (!rows.length)
      rows.push({
        id: newId("mx", at),
        profileId: v.profileId,
        kind: "daily",
        titleParts: { n: listens },
        trackIds: [],
        position: 0,
        generatedAt: new Date(at),
      });
    await d.transaction(async (tx) => {
      // One build at a time per profile: two at once would leave both sets side by side.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`catodi.music.mix:${v.profileId}`}))`);
      const [first] = await tx
        .select({ id: musicMix.id })
        .from(musicMix)
        .where(eq(musicMix.profileId, v.profileId))
        .orderBy(musicMix.position)
        .limit(1);
      if ((first?.id ?? null) !== seen) return;
      await tx.delete(musicMix).where(eq(musicMix.profileId, v.profileId));
      await tx.insert(musicMix).values(rows);
    });
  }

  /**
   * Mixes as read: the autoplay rule again, so a dislike since this morning counts at once. One autoplay and one
   * facts read for all the rows together, whatever their number.
   */
  async function toMixes(v: Viewer, rows: (typeof musicMix.$inferSelect)[]) {
    const allowed = new Set(await deps.taste.autoplay(v, [...new Set(rows.flatMap((r) => r.trackIds))]));
    const facts = new Map((allowed.size ? await src().tracks([...allowed]) : []).map((t) => [t.id, t]));
    return rows.map((row) => {
      const trackIds = row.trackIds.filter((id) => allowed.has(id));
      const albumIds = [...new Set(trackIds.flatMap((id) => facts.get(id)?.albumId ?? []))].slice(0, 4);
      return {
        mix: {
          id: row.id,
          kind: row.kind,
          titleParts: row.titleParts,
          albumIds,
          trackCount: trackIds.length,
          generatedAt: row.generatedAt.toISOString(),
        },
        trackIds,
      };
    });
  }

  return {
    async radio(v: Viewer, seed: RadioSeed, count: number) {
      const loaded = await load(v);
      const name = await seedName(v, seed, loaded);
      if (name === undefined) throw new Problem(radioErrors.seedNotFound);
      const lib = await withNear(loaded, seedArtists(loaded, seed));
      const key = seedKey(seed);
      const ids = await d.transaction(async (tx) => {
        // The row lock keeps two requests of one profile from picking the same tracks.
        await tx
          .insert(musicRadioState)
          .values({ profileId: v.profileId, seed: key, recent: [], updatedAt: new Date(lib.at) })
          .onConflictDoNothing();
        const [state] = await tx
          .select()
          .from(musicRadioState)
          .where(and(eq(musicRadioState.profileId, v.profileId), eq(musicRadioState.seed, key)))
          .for("update");
        // All of them remembered, a library of 100 tracks would run dry for good.
        const memory = Math.min(RADIO_MEMORY, Math.floor(lib.allowed.size / 2));
        const recent = memory ? (state?.recent ?? []).slice(-memory) : [];
        const picked = pick({
          cands: [...lib.cands.values()],
          allowed: lib.allowed,
          recent,
          count,
          plan: planFor(lib, seed),
          weight: lib.weight,
          random,
        });
        if (picked.length)
          await tx
            .update(musicRadioState)
            .set({ recent: [...recent, ...picked].slice(-RADIO_MEMORY), updatedAt: new Date(lib.at) })
            .where(and(eq(musicRadioState.profileId, v.profileId), eq(musicRadioState.seed, key)));
        return picked;
      });
      return { seed, name, trackIds: ids, tracks: await src().cards("track", ids, v) };
    },

    /**
     * The profile's mixes; made anew on the first read of a day, and as soon as a profile without mixes today has
     * enough listens (more than when the day's "nothing to make" was decided). Without enough listens no library
     * is read: one count decides it.
     */
    async mixes(v: Viewer) {
      let rows = await mixRows(v.profileId);
      // ponytail: made on the first read of a day instead of by a nightly job, so nobody's mixes are built unread.
      const today = !!rows[0] && sameDay(rows[0].generatedAt.getTime(), now());
      const none = today && rows.length === 1 && !rows[0]?.trackIds.length ? rows[0] : null;
      if (!today || none) {
        const listens = await src().listens(v.profileId);
        const more = listens >= MIX_MIN_LISTENS && listens > (none?.titleParts.n ?? -1);
        if (!today || more) {
          // Visits at the same moment share one build: each would read the whole library (1.2 s for 20000
          // tracks) only for the lock to keep one set, and six at once outlasted 5 s on a busy machine (28 Nov).
          let build = building.get(v.profileId);
          if (!build) {
            build = rebuild(v, listens, rows[0]?.id ?? null).finally(() => building.delete(v.profileId));
            building.set(v.profileId, build);
          }
          await build;
          rows = await mixRows(v.profileId);
        }
      }
      if (rows.every((r) => !r.trackIds.length)) return [];
      return (await toMixes(v, rows)).map((m) => m.mix).filter((m) => m.trackCount > 0);
    },

    async mix(v: Viewer, id: string) {
      const [row] = await d
        .select()
        .from(musicMix)
        .where(and(eq(musicMix.profileId, v.profileId), eq(musicMix.id, id)));
      if (!row) throw new Problem(radioErrors.mixNotFound);
      const { mix, trackIds } = (await toMixes(v, [row]))[0] as Awaited<ReturnType<typeof toMixes>>[number];
      return { ...mix, tracks: await src().cards("track", trackIds, v) };
    },
  };
}

export type Radio = ReturnType<typeof createRadio>;
