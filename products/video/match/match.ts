// The matcher (spec.md "Pipeline", "Identify and fix"): decides what a file is and hands the decision to the
// catalogue, which writes it. Reads catalogue tables (one product, one schema), writes none.
import { basename, extname } from "node:path";
import { type Audit, defineActivity } from "@catodi/audit";
import type { catalog as contract } from "@catodi/contract";
import type { Files, Library, Version } from "@catodi/files";
import { normaliseName } from "@catodi/ids";
import { defineError, type Logger, Problem } from "@catodi/kernel";
import type { Db } from "@catodi/kernel/db";
import * as lang from "@catodi/lang";
import { parse } from "@catodi/parse-name";
import { and, desc, eq, inArray, isNull, like, notExists, sql } from "drizzle-orm";
import { z } from "zod";
import {
  alias,
  type Catalog,
  catalogErrors,
  externalId,
  item,
  title,
  tmdbValue,
  type Viewer,
} from "../catalog/index.ts";
import type { TmdbHit } from "../catalog/tmdb.ts";
import type { AniList } from "./anilist.ts";

export type Candidate = z.infer<typeof contract.Candidate>;
export type Unmatched = z.infer<typeof contract.Unmatched>;
type Ref = { kind: "movie" | "tv"; id: number };

const CACHE_MS = 10 * 60_000;
const CANDIDATES = 20;
const SIMILAR = 0.75;
const RETRY_MS = 24 * 3600_000;

const NUMBERS: Record<string, string> = {};
for (const [d, words] of [
  ["1", "one ein eins eine einen uno una un une"],
  ["2", "two zwei due deux dos"],
  ["3", "three drei tre trois tres"],
  ["4", "four vier quattro quatre cuatro"],
  ["5", "five funf cinque cinq cinco"],
  ["6", "six sechs sei seis"],
  ["7", "seven sieben sette sept siete"],
  ["8", "eight acht otto huit ocho"],
  ["9", "nine neun nove neuf nueve"],
  ["10", "ten zehn dieci dix diez"],
] as const)
  for (const w of words.split(" ")) NUMBERS[w] = d;

/**
 * What two titles must share to be the same (spec.md "Search"): normalised, number words as digits (4 ↔ Four),
 * ½ and "einhalb" as "half", ß as ss, "movie", "film" and "the movie" left out (Q7 The Movie ↔ Q7), no spaces (4:10 ↔ 410).
 */
export function titleKey(s: string): string {
  const n = normaliseName(s.replace(/½/g, " half ").replace(/ß/g, "ss"))
    .replace(/\b(?:ein ?einhalb|anderthalb|one and a half)\b/g, "1 half")
    .replace(/\beinhalb\b/g, "half");
  const words = n.split(" ").filter(Boolean);
  const kept = n
    .replace(/\b(?:the )?(?:movie|film)\b/g, " ")
    .split(" ")
    .filter(Boolean);
  return (kept.length ? kept : words).map((w) => NUMBERS[w] ?? w).join("");
}

/** A title's name and its main part before a subtitle (`Snow Lanterns – Ain't No Cloud…` → `Snow Lanterns`). */
const withMain = (s: string) => [s, s.split(/\s*[:–—]\s*|\s+-\s+/)[0] ?? s];
/** The keys a file's name stands for: the whole name and the part after its last " - " (`Blue - Going Blue`). */
const nameKeys = (name: string) =>
  new Set([name, name.split(/\s+[-–]\s+/).at(-1) ?? name].map(titleKey).filter(Boolean));
const matches = (names: string[], want: Set<string>) =>
  names.some((x) => x && withMain(x).some((m) => want.has(titleKey(m))));

/**
 * What to ask TMDB for a file's name, in order (TMDB's search wants its words): the name, the part after " - ", number
 * words as digits (`Ein Einhalb Schneider` → `1½ Schneider`), without "movie"/"film", without bare numbers (`410 to Mesa`
 * → `to Mesa`), and the first three words of a long name.
 */
export function queries(name: string): string[] {
  const words = name.split(/\s+/).filter(Boolean);
  const digits = name
    .replace(/\b(?:ein ?einhalb|eineinhalb)\b/gi, "1½")
    .replace(/[\p{L}]+/gu, (w) => NUMBERS[normaliseName(w)] ?? w);
  const plain = name.replace(/\b(?:the )?(?:movie|film)\b/gi, " ");
  return [
    ...new Set(
      [
        name,
        name.split(/\s+[-–]\s+/).at(-1) ?? "",
        digits,
        plain,
        words.filter((w) => !/^\d+$/.test(w)).join(" "),
        words.length >= 5 ? words.slice(0, 3).join(" ") : "",
      ]
        .map((q) =>
          q
            .replace(/\s+-\s*$|^\s*-\s+/g, "")
            .replace(/\s+/g, " ")
            .trim(),
        )
        .filter((q) => normaliseName(q).length > 1),
    ),
  ];
}

export const matchErrors = {
  kindMismatch: defineError({
    code: "match.kind-mismatch",
    status: 400,
    title: "A series can only be matched to a TMDB show, and a movie to a TMDB movie.",
  }),
  notAnEpisode: defineError({
    code: "match.not-an-episode",
    status: 400,
    title: "Only a file of a series can be put on an episode; identify a movie's title instead.",
  }),
  noToken: defineError({
    code: "match.no-token",
    status: 409,
    title: "TMDB is not set up: the server has no CATODI_TMDB_TOKEN, so titles are known by file name only.",
  }),
};

export const matchActivities = {
  identified: defineActivity("title.identified", z.object({ tmdb: z.number().int() })),
  edited: defineActivity("title.edited", z.object({ lang: z.string(), fields: z.string() })),
  refreshRequested: defineActivity("title.refresh-requested", z.object({})),
  episodeFixed: defineActivity("episode.fixed", z.object({ season: z.number().int(), episode: z.number().int() })),
};

/** Every library, no kids limit, English text: what admin tools and MCP answers are resolved for. */
export const systemViewer = (textLangs: string[] = ["en"]): Viewer => ({
  personId: "system",
  libraries: null,
  kidsMaxAge: null,
  textLangs,
  audioLangs: [],
  chips: [],
  country: "US",
  device: "web",
});

/** pg_trgm-style similarity: shared trigrams of the padded words over all trigrams of both. */
export function similarity(a: string, b: string): number {
  const grams = (s: string) => {
    const out = new Set<string>();
    for (const w of normaliseName(s).split(" ").filter(Boolean)) {
      const p = `  ${w} `;
      for (let i = 0; i + 3 <= p.length; i++) out.add(p.slice(i, i + 3));
    }
    return out;
  };
  const x = grams(a);
  const y = grams(b);
  if (!x.size || !y.size) return 0;
  let shared = 0;
  for (const g of x) if (y.has(g)) shared++;
  return shared / (x.size + y.size - shared);
}

export type MatchDeps = {
  db: Db;
  files: Files;
  catalog: Catalog;
  audit: Pick<Audit, "record">;
  anilist: AniList | null;
  now?: () => number;
  log?: Logger;
};

export function createMatch(deps: MatchDeps) {
  const { db, files, catalog, audit } = deps;
  const d = db.db;
  const now = deps.now ?? Date.now;
  const cache = new Map<string, { at: number; value: Promise<unknown> }>();

  /** ponytail: an in-process cache of TMDB and AniList answers for 10 minutes, so one scan of a show's 200 files asks
   *  once; a second server process would ask again (harmless). */
  function cached<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const hit = cache.get(key);
    if (hit && hit.at > now() - CACHE_MS) return hit.value as Promise<T>;
    const value = fn();
    cache.set(key, { at: now(), value });
    value.catch(() => cache.delete(key));
    return value;
  }

  const tmdbOrThrow = () => {
    if (!catalog.tmdb) throw new Problem(matchErrors.noToken);
    return catalog.tmdb;
  };

  async function titleByTmdb(ref: Ref) {
    const [r] = await d
      .select({ owner: externalId.owner })
      .from(externalId)
      .where(
        and(
          eq(externalId.source, "tmdb"),
          eq(externalId.value, tmdbValue(ref.kind, ref.id)),
          like(externalId.owner, "ti_%"),
        ),
      );
    return r?.owner ?? null;
  }

  /** A title placed before under the same file name and a near year (a sibling episode, the same movie in another library). */
  async function known(name: string, kind: "movie" | "series", year: number | null) {
    const rows = await d
      .select({ id: title.id, year: title.year, ext: externalId.value })
      .from(alias)
      .innerJoin(title, eq(title.id, alias.titleId))
      .leftJoin(externalId, and(eq(externalId.owner, title.id), eq(externalId.source, "tmdb")))
      .where(and(eq(alias.kind, "file"), eq(alias.normalised, normaliseName(name)), eq(title.kind, kind)));
    // Same rule for movies and series (Doctor Who 1963 vs 2005): a null year or ±1 joins, the exact year wins.
    const near = rows.filter((r) => year === null || r.year === null || Math.abs(r.year - year) <= 1);
    const hit = near.find((r) => r.year === year) ?? near[0];
    if (!hit) return undefined;
    const m = hit.ext?.match(/^(movie|tv):(\d+)$/);
    return { id: hit.id, ref: m ? ({ kind: m[1], id: Number(m[2]) } as Ref) : null };
  }

  const hitName = (h: TmdbHit) => h.title ?? h.name ?? "";
  const namesOf = (h: TmdbHit) => [hitName(h), h.original_title ?? h.original_name ?? ""];
  const hitYear = (h: TmdbHit) => Number((h.release_date ?? h.first_air_date ?? "").slice(0, 4)) || null;

  const near = (h: TmdbHit, year: number | null) =>
    year === null || hitYear(h) === null || Math.abs((hitYear(h) ?? 0) - year) <= 1;
  /** The full title (not just its main part) has the key: `Alien` beats `Alien: Romulus` for the file `Alien`. */
  const isExact = (h: TmdbHit, want: Set<string>) => namesOf(h).some((x) => x && want.has(titleKey(x)));
  /** The name as written, before `titleKey` makes them alike: `Nine` is not `9`. */
  const isLiteral = (h: TmdbHit, name: string) => namesOf(h).some((x) => normaliseName(x) === normaliseName(name));
  /** TMDB often dates a film a year later than its folder (a festival, another country), so the exact year only counts
   *  as twenty times the votes: a short film nobody voted for doesn't beat the one everybody knows. */
  const weight = (h: TmdbHit, year: number | null) => ((h.vote_count ?? 0) + 1) * (hitYear(h) === year ? 20 : 1);
  const byPopularity = (a: TmdbHit, b: TmdbHit) => (b.popularity ?? 0) - (a.popularity ?? 0);

  /**
   * TMDB search (spec.md "Search"): every query of `queries(name)` in the library language, then en, the plain name
   * also with the year (a common name drowns on the first page). A hit counts when one of its names has the same
   * `titleKey` as the name; then the alternative titles and translations of the nearest five hits; last, the one hit
   * of the exact year with a similar name.
   */
  async function search(kind: "movie" | "tv", name: string, year: number | null, libLang: string | null) {
    const tmdb = catalog.tmdb;
    if (!tmdb) return null;
    const want = nameKeys(name);
    const hits = new Map<number, TmdbHit>();
    for (const q of queries(name)) {
      const n = normaliseName(q);
      const asks = [...new Set([libLang ?? "en", "en"])].flatMap((l) =>
        (q === name && year !== null ? [null, year] : [null]).map((y) =>
          cached(`search:${kind}:${l}:${n}:${y ?? ""}`, () => tmdb.search(kind, q, y, l)),
        ),
      );
      // Every language's answer before one is taken: the right film may have this name only in English, and another
      // film of that name would win in the library's language (a folder `Night Call (2020)` with a German film in it).
      const found = (await Promise.all(asks)).flat().filter((h) => near(h, year));
      for (const h of found) hits.set(h.id, h);
      const ok = found
        .filter((h) => matches(namesOf(h), want))
        .toSorted(
          (a, b) =>
            Number(isExact(b, want)) - Number(isExact(a, want)) ||
            Number(isLiteral(b, name)) - Number(isLiteral(a, name)) ||
            weight(b, year) - weight(a, year) ||
            byPopularity(a, b),
        );
      if (ok[0]) return { kind, id: ok[0].id };
    }
    const nearest = [...hits.values()].toSorted(byPopularity);
    /** Whether one of the hit's alternative titles or translations has the name's key (one details call, cached). */
    const altMatch = async (h: TmdbHit) => {
      const d =
        kind === "movie"
          ? await cached(`movie:${h.id}`, () => tmdb.movie(h.id, []))
          : await cached(`tv:${h.id}`, () => tmdb.tv(h.id, []));
      if (!d) return false;
      const alt = "title" in d ? d.alternative_titles?.titles : d.alternative_titles?.results;
      const names = [
        ...(alt ?? []).map((a) => a.title),
        ...(d.translations?.translations ?? []).map((t) => t.data.title ?? t.data.name ?? ""),
      ];
      return matches(names, want);
    };
    for (const h of nearest.slice(0, 5)) if (await altMatch(h)) return { kind, id: h.id };
    // A less popular hit of exactly the year, past the first five (a franchise's other films crowd them out): its
    // alternative titles count when it is the only such hit that has them (LIB-1, Star Harbor 3D: Kamidako Chase).
    // ponytail: at most five more details calls; widen if a real miss needs it.
    if (year !== null) {
      const same = nearest
        .slice(5)
        .filter((h) => hitYear(h) === year)
        .slice(0, 5);
      const ok: TmdbHit[] = [];
      for (const h of same) if (await altMatch(h)) ok.push(h);
      if (ok.length === 1 && ok[0]) return { kind, id: ok[0].id };
    }
    // ponytail: a similar name of the exact year, only when it is the one such hit; tune SIMILAR on real misses.
    const close =
      year === null ? [] : nearest.filter((h) => hitYear(h) === year && similarity(name, hitName(h)) >= SIMILAR);
    return close.length === 1 && close[0] ? { kind, id: close[0].id } : null;
  }

  async function fromIds(ids: { tmdb?: number; imdb?: string; tvdb?: number }, tv: boolean): Promise<Ref | null> {
    if (ids.tmdb) return { kind: tv ? "tv" : "movie", id: ids.tmdb };
    const tmdb = catalog.tmdb;
    if (!tmdb) return null;
    const ext = ids.imdb
      ? ([ids.imdb, "imdb_id"] as const)
      : ids.tvdb
        ? ([String(ids.tvdb), "tvdb_id"] as const)
        : null;
    if (!ext) return null;
    const found = await cached(`find:${ext[1]}:${ext[0]}`, () => tmdb.find(ext[0], ext[1]));
    const first = (tv ? found.tv : found.movie)[0] ?? (tv ? found.movie : found.tv)[0];
    if (!first) return null;
    return { kind: found.tv.includes(first) ? "tv" : "movie", id: first.id };
  }

  /**
   * An absolute episode number (anime `0576`) as TMDB season, episode and episode ID: TMDB's "Absolute" episode
   * group when the show has one, else AniList's season lengths when they line up with TMDB's seasons, else TMDB's
   * own season lengths in order. The episode is then the n-th of that TMDB season (TMDB may number on across seasons).
   */
  async function absolute(tvId: number, n: number) {
    const tmdb = catalog.tmdb;
    if (!tmdb || n < 1) return null;
    const show = await cached(`tv:${tvId}`, () => tmdb.tv(tvId, []));
    if (!show) return null;
    const groups = (show.episode_groups?.results ?? []).filter((g) => g.type === 2);
    const g = groups.find((x) => /no specials/i.test(x.name)) ?? groups[0];
    if (g) {
      const eg = await cached(`group:${g.id}`, () => tmdb.episodeGroup(g.id));
      const eps = (eg?.groups ?? [])
        .toSorted((a, b) => a.order - b.order)
        .flatMap((x) => x.episodes.toSorted((a, b) => a.order - b.order));
      const e = eps[n - 1];
      if (e) return { season: e.season_number, episode: e.episode_number, tmdbEpisode: e.id, via: "group" as const };
    }
    const regular = show.seasons
      .filter((s) => s.season_number > 0)
      .toSorted((a, b) => a.season_number - b.season_number);
    const fromAniList = deps.anilist
      ? await cached(
          `anilist:${tvId}`,
          () => deps.anilist?.seasons(show.original_name, show.name) ?? Promise.resolve(null),
        )
      : null;
    const aligned = fromAniList && fromAniList.length === regular.length;
    const counts = aligned ? fromAniList : regular.map((s) => s.episode_count);
    let k = n;
    for (const [i, s] of regular.entries()) {
      const c = counts[i] ?? 0;
      if (k <= c) {
        const payload = await cached(`season:${tvId}:${s.season_number}`, () =>
          tmdb.season(tvId, s.season_number, "en"),
        );
        const e = payload?.episodes.toSorted((a, b) => a.episode_number - b.episode_number)[k - 1];
        return {
          season: s.season_number,
          episode: e?.episode_number ?? k,
          tmdbEpisode: e?.id ?? null,
          via: aligned ? ("anilist" as const) : ("seasons" as const),
        };
      }
      k -= c;
    }
    return null;
  }

  /**
   * How many episodes come before season `s` of a show, when TMDB lacks that season (LIB-1: GO GO GHOST S02, where
   * TheTVDB splits 12 + 12 and TMDB keeps 24 in season 1): AniList's season lengths when it knows season `s` too, else
   * the household's own files of that show, by the season and episode in their names (every earlier season needs
   * some). Null when neither knows.
   */
  async function episodesBefore(ref: Ref, names: string[], s: number): Promise<number | null> {
    const counts = deps.anilist
      ? await cached(`anilist:${ref.id}`, () => deps.anilist?.seasons(...names) ?? Promise.resolve(null))
      : null;
    if (counts && counts.length >= s && counts.slice(0, s - 1).every(Number.isFinite))
      return counts.slice(0, s - 1).reduce((a, b) => a + b, 0);
    const titleId = await titleByTmdb(ref);
    if (!titleId) return null;
    const max = new Map<number, number>();
    for (const v of await files.versionsOf(await itemIdsOf(titleId))) {
      const q = parse(v.path);
      for (const e of q.episodes)
        if (q.season !== null && q.season < s) max.set(q.season, Math.max(max.get(q.season) ?? 0, e));
    }
    let before = 0;
    for (let n = 1; n < s; n++) {
      const m = max.get(n);
      if (!m) return null;
      before += m;
    }
    return before;
  }

  /** A file's season TMDB does not have (past its last regular season): its episodes counted on into TMDB's seasons. */
  async function missingSeason(ref: Ref, season: number, episodes: number[]) {
    const tmdb = catalog.tmdb;
    if (!tmdb || season < 2) return null;
    const show = await cached(`tv:${ref.id}`, () => tmdb.tv(ref.id, []));
    if (!show) return null;
    const regular = show.seasons.filter((x) => x.season_number > 0);
    if (!regular.length || regular.some((x) => x.season_number >= season)) return null;
    const before = await episodesBefore(ref, [show.original_name, show.name], season);
    if (before === null) return null;
    const first = await absolute(ref.id, before + (episodes[0] ?? 0));
    if (!first) return null;
    const out = [first.episode];
    for (const e of episodes.slice(1)) {
      const m = await absolute(ref.id, before + e);
      if (m && m.season === first.season) out.push(m.episode);
    }
    return { season: first.season, episodes: out, tmdbEpisode: first.tmdbEpisode };
  }

  /** What a file is on TMDB (spec.md "Pipeline" step 2), null when nothing is accepted. */
  async function decide(file: Version, library: Library) {
    const p = parse(file.path);
    const name = p.title?.trim() || basename(file.path, extname(file.path));
    const tv = p.kind === "episode" || p.season !== null;
    let ref = await fromIds(p.ids, tv);
    if (!ref) {
      // A sibling placed before by name only searches again (cached): TMDB may know it by now.
      const k = await known(name, tv ? "series" : "movie", p.year);
      ref = k?.ref ?? (await search(tv ? "tv" : "movie", name, p.year, lang.baseCode(library.language)));
    }
    return { p, name, tv, ref };
  }

  async function place(file: Version, library: Library) {
    const { p, name, tv, ref } = await decide(file, library);
    let season = p.season;
    let episodes = p.episodes;
    let tmdbEpisode: number | null = null;
    if (tv && p.absolute.length) {
      const first = ref?.kind === "tv" ? await absolute(ref.id, p.absolute[0] ?? 0) : null;
      if (first) {
        season = first.season;
        tmdbEpisode = first.tmdbEpisode;
        episodes = [first.episode];
        for (const a of p.absolute.slice(1)) {
          const m = await absolute(ref?.id ?? 0, a);
          if (m && m.season === first.season) episodes.push(m.episode);
        }
        deps.log?.("debug", "absolute episode mapped", { file: file.id, via: first.via });
      } else if (!episodes.length) {
        season = season ?? 1;
        episodes = p.absolute;
      }
    }
    if (tv && ref?.kind === "tv" && !p.absolute.length && season !== null && episodes.length) {
      const m = await missingSeason(ref, season, episodes);
      if (m) {
        ({ season, episodes, tmdbEpisode } = m);
        deps.log?.("debug", "missing TMDB season counted on", { file: file.id, season });
      }
    }
    if (tv && episodes.length && season === null) season = 1;
    const kind = tv ? (episodes.length ? "episode" : "extra") : p.kind === "extra" ? "extra" : "movie";
    deps.log?.("debug", "file matched", { file: file.id, kind, tmdb: ref ? `${ref.kind}:${ref.id}` : null });
    const placed = await d.transaction((tx) =>
      catalog.place(tx, {
        file,
        tmdb: ref,
        name,
        year: p.year,
        kind,
        season,
        episodes,
        absolute: p.absolute[0] ?? null,
        tmdbEpisode,
        // Parts of one film or episode (`cd1`, `part2`) are not versions of each other (duplicates count them).
        edition: p.edition ?? (p.threeD ? "3D" : null) ?? (p.part !== null ? `Part ${p.part}` : null),
      }),
    );
    return { ...placed, matched: !!ref };
  }

  /** When each name-only title was last searched again. ponytail: in the process, so a restart retries them all;
   *  a column if the hourly round ever costs too much. */
  const retried = new Map<string, number>();

  /**
   * The library's titles known by name only and not locked, searched again at most once a day each (spec.md
   * "Re-match"): TMDB may know them now, or the token was set after the first scan. A match moves them like identify
   * does, without the lock. Returns how many were matched; a TMDB failure stops the round (retried next run).
   */
  async function rematch(library: Library) {
    if (!catalog.tmdb) return 0;
    const rows = await d
      .select({ id: title.id, kind: title.kind })
      .from(title)
      .where(
        and(
          isNull(title.matchLocked),
          sql`${title.libraries} ? ${library.id}`,
          notExists(
            d
              .select()
              .from(externalId)
              .where(and(eq(externalId.owner, title.id), eq(externalId.source, "tmdb"))),
          ),
        ),
      );
    let matched = 0;
    for (const t of rows) {
      if ((retried.get(t.id) ?? Number.NEGATIVE_INFINITY) > now() - RETRY_MS) continue;
      retried.set(t.id, now());
      const file = (await files.versionsOf(await itemIdsOf(t.id))).find((v) => v.libraryId === library.id);
      if (!file) continue;
      try {
        const { ref } = await decide(file, library);
        if (!ref || (ref.kind === "movie") !== (t.kind === "movie")) continue;
        const target = await d.transaction((tx) => catalog.setMatch(tx, t.id, ref, false));
        await catalog.relanguage(await itemIdsOf(target));
        deps.log?.("info", "name-only title matched", { title: t.id, tmdb: `${ref.kind}:${ref.id}` });
        matched++;
      } catch (err) {
        retried.delete(t.id);
        deps.log?.("warn", "re-match stopped", { title: t.id, err });
        break;
      }
    }
    return matched;
  }

  async function candidates(titleId: string, q: { q?: string; year?: number } = {}): Promise<Candidate[]> {
    const tmdb = tmdbOrThrow();
    const [t] = await d.select().from(title).where(eq(title.id, titleId));
    if (!t) throw new Problem(catalogErrors.notFound);
    const [fileName] = await d
      .select({ name: alias.name })
      .from(alias)
      .where(and(eq(alias.titleId, titleId), eq(alias.kind, "file")))
      .limit(1);
    const query = q.q ?? fileName?.name ?? t.originalName ?? "";
    const year = q.year ?? t.year;
    const kinds: ("movie" | "tv")[] = q.q ? ["movie", "tv"] : [t.kind === "movie" ? "movie" : "tv"];
    const out: Candidate[] = [];
    for (const kind of kinds)
      for (const h of await tmdb.search(kind, query, null, "en")) {
        const y = hitYear(h);
        const sim = Math.max(
          similarity(query, hitName(h)),
          similarity(query, h.original_title ?? h.original_name ?? ""),
        );
        const near = year === null || y === null ? 0.5 : Math.max(0, 1 - Math.abs(y - year) / 5);
        out.push({
          tmdb: { kind, id: h.id },
          name: hitName(h),
          originalName: h.original_title ?? h.original_name ?? null,
          year: y,
          overview: h.overview || null,
          posterUrl: h.poster_path ? `${catalog.imageBase}/w185${h.poster_path}` : null,
          score: Math.round((0.8 * sim + 0.2 * near) * 1000) / 1000,
          inLibrary: await titleByTmdb({ kind, id: h.id }),
        });
      }
    return out.toSorted((a, b) => b.score - a.score).slice(0, CANDIDATES);
  }

  async function itemIdsOf(titleId: string) {
    return (await d.select({ id: item.id }).from(item).where(eq(item.titleId, titleId))).map((r) => r.id);
  }

  async function identify(titleId: string, ref: Ref, by: string): Promise<string> {
    const tmdb = tmdbOrThrow();
    const [t] = await d.select().from(title).where(eq(title.id, titleId));
    if (!t) throw new Problem(catalogErrors.notFound);
    if ((ref.kind === "movie") !== (t.kind === "movie")) throw new Problem(matchErrors.kindMismatch);
    const exists = ref.kind === "movie" ? await tmdb.movie(ref.id, []) : await tmdb.tv(ref.id, []);
    if (!exists) throw new Problem(catalogErrors.notFound, { tmdb: ref.id });
    const target = await d.transaction(async (tx) => {
      const id = await catalog.setMatch(tx, titleId, ref);
      await audit.record(tx, { kind: matchActivities.identified, actor: by, subject: id, params: { tmdb: ref.id } });
      return id;
    });
    await catalog.relanguage(await itemIdsOf(target));
    return target;
  }

  async function edit(titleId: string, e: z.infer<typeof contract.TitleEdit>, by: string) {
    await d.transaction(async (tx) => {
      const fields = await catalog.editText(tx, titleId, e);
      await audit.record(tx, {
        kind: matchActivities.edited,
        actor: by,
        subject: titleId,
        params: { lang: e.language, fields: [...fields, ...(e.unlock ?? []).map((f) => `-${f}`)].join(",") },
      });
    });
  }

  /**
   * An episode-level fix (LIB-1): one file of a series moves to another season and episode of the same title (a file
   * on the wrong number, or one nothing numbered, now an extra). Scans keep it there: a placed file is never placed
   * again. The old item keeps its other versions; an item left without any is a virtual episode or an empty extra.
   */
  async function fixEpisode(fileId: string, s: number, episode: number, by: string) {
    const v = await files.version(fileId);
    if (!v?.itemId) throw new Problem(catalogErrors.notFound, { id: fileId });
    const [row] = await d
      .select({ titleId: item.titleId, kind: title.kind })
      .from(item)
      .innerJoin(title, eq(title.id, item.titleId))
      .where(eq(item.id, v.itemId));
    if (!row) throw new Problem(catalogErrors.notFound, { id: fileId });
    if (row.kind === "movie") throw new Problem(matchErrors.notAnEpisode);
    const old = v.itemId;
    const target = await d.transaction(async (tx) => {
      const id = await catalog.placeEpisode(tx, v, row.titleId, s, episode);
      await audit.record(tx, {
        kind: matchActivities.episodeFixed,
        actor: by,
        subject: fileId,
        params: { season: s, episode },
      });
      return id;
    });
    await catalog.relanguage([...new Set([old, target])]);
    return { titleId: row.titleId, itemId: target };
  }

  async function refresh(titleId: string, by: string) {
    const jobId = await catalog.refresh(titleId);
    await d.transaction((tx) =>
      audit.record(tx, { kind: matchActivities.refreshRequested, actor: by, subject: titleId }),
    );
    return jobId;
  }

  /** Titles without a TMDB match, newest first (offset cursor). */
  async function unmatched(q: { library?: string; cursor?: string; limit: number }) {
    const rows = await d
      .select()
      .from(title)
      .where(
        and(
          notExists(
            d
              .select()
              .from(externalId)
              .where(and(eq(externalId.owner, title.id), eq(externalId.source, "tmdb"))),
          ),
          q.library ? sql`${title.libraries} ? ${q.library}` : undefined,
          sql`${title.libraries} <> '[]'::jsonb`,
        ),
      )
      .orderBy(desc(title.addedAt), desc(title.id));
    const offset = Math.max(0, Number(q.cursor) || 0);
    const page = rows.slice(offset, offset + q.limit);
    const v = systemViewer();
    // Identify lists every unmatched title, its files missing or not (the admin fixes the match either way).
    const cards = await catalog.cardsOf(
      v,
      page.map((r) => r.id),
      { missing: true },
    );
    const items = page.length
      ? await d
          .select({ id: item.id, titleId: item.titleId })
          .from(item)
          .where(
            inArray(
              item.titleId,
              page.map((r) => r.id),
            ),
          )
      : [];
    const versions = await files.versionsOf(items.map((i) => i.id));
    const out: Unmatched[] = [];
    for (const card of cards) {
      const own = new Set(items.filter((i) => i.titleId === card.id).map((i) => i.id));
      const vs = versions.filter((x) => x.itemId && own.has(x.itemId));
      const one = vs.find((x) => !q.library || x.libraryId === q.library) ?? vs[0];
      if (!one) continue;
      const p = parse(one.path);
      out.push({
        title: card,
        libraryId: one.libraryId,
        path: one.path,
        files: vs.length,
        parsedName: p.title,
        parsedYear: p.year,
      });
    }
    return { items: out, nextCursor: offset + q.limit < rows.length ? String(offset + q.limit) : null };
  }

  return { place, rematch, candidates, identify, edit, refresh, unmatched, absolute, fixEpisode };
}

export type MatchCore = ReturnType<typeof createMatch>;
