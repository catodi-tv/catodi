// The catalogue hook core/requests needs (core/requests spec §8): TMDB search and description, and what the library
// has of a subject per language inside some libraries. video.scan registers it at start (a named exception, W4.2).
import { type Files, mediaFile } from "@catodi/files";
import type { Db } from "@catodi/kernel/db";
import * as lang from "@catodi/lang";
import type { RequestCatalog } from "@catodi/requests";
import { and, eq, inArray, like, sql } from "drizzle-orm";
import { type Catalog, externalId, item, season, tmdbValue } from "../catalog/index.ts";
import type { TmdbHit } from "../catalog/tmdb.ts";

const DAY_MS = 24 * 3600_000;
const TMDB = /^tmdb:(movie|tv):(\d+)$/;
const yearOf = (d?: string | null) => (d && /^\d{4}/.test(d) ? Number(d.slice(0, 4)) : null);
const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/**
 * Request search's order over films and series: a name that is the query first, then the best known (TMDB's vote
 * count: popularity is this week's trend, which put a 2019 cartoon series before "Paddington" (2014)).
 */
export function rankHits<H extends Omit<TmdbHit, "id">>(q: string, hits: H[]): H[] {
  const want = fold(q);
  const exact = (h: H) =>
    [h.title, h.name, h.original_title, h.original_name].some((n) => n != null && fold(n) === want) ? 1 : 0;
  return hits.toSorted(
    (a, b) =>
      exact(b) - exact(a) || (b.vote_count ?? 0) - (a.vote_count ?? 0) || (b.popularity ?? 0) - (a.popularity ?? 0),
  );
}

export function createRequestCatalog(deps: {
  db: Db;
  files: Pick<Files, "versionsOf" | "libraries">;
  catalog: Pick<Catalog, "tmdb" | "imageBase">;
  now?: () => number;
}): RequestCatalog {
  const { db, files, catalog } = deps;
  const now = deps.now ?? Date.now;
  const today = () => new Date(now()).toISOString().slice(0, 10);
  const poster = (p?: string | null) => (p ? `${catalog.imageBase}/w342${p}` : null);
  // ponytail: one in-memory cache per process, a day per entry; plenty for a household's request screens.
  const cache = new Map<string, { at: number; value: Awaited<ReturnType<RequestCatalog["describe"]>> }>();

  async function titleOf(subject: string): Promise<string | null> {
    const m = TMDB.exec(subject);
    if (!m) return null;
    const [r] = await db.db
      .select({ id: externalId.owner })
      .from(externalId)
      .where(
        and(
          eq(externalId.source, "tmdb"),
          eq(externalId.value, tmdbValue(m[1] as "movie" | "tv", Number(m[2]))),
          like(externalId.owner, "ti_%"),
        ),
      );
    return r?.id ?? null;
  }

  async function describeNow(subject: string, l: string) {
    const m = TMDB.exec(subject);
    const tmdb = catalog.tmdb;
    if (!m || !tmdb) return null;
    const id = Number(m[2]);
    const named = (tr: { iso_639_1: string; data: { title?: string; name?: string; overview?: string } }[] = []) =>
      tr.find((t) => t.iso_639_1 === l)?.data;
    if (m[1] === "movie") {
      const x = await tmdb.movie(id, [l]);
      if (!x) return null;
      const t = named(x.translations?.translations);
      return {
        name: t?.title || x.title,
        year: yearOf(x.release_date),
        overview: t?.overview || x.overview || null,
        posterUrl: poster(x.images?.posters[0]?.file_path),
        seasons: [],
        alt: x.external_ids?.imdb_id ? [`imdb:${x.external_ids.imdb_id.toLowerCase()}`] : [],
      };
    }
    const x = await tmdb.tv(id, [l]);
    if (!x) return null;
    const t = named(x.translations?.translations);
    const seasons = [];
    for (const s of x.seasons) {
      // Only a season that has started needs its episode list to count what has aired.
      const started = !!s.air_date && s.air_date <= today();
      const eps = started ? ((await tmdb.season(id, s.season_number, l))?.episodes ?? []) : [];
      seasons.push({
        number: s.season_number,
        episodes: s.episode_count,
        aired: eps.filter((e) => e.air_date && e.air_date <= today()).length,
      });
    }
    return {
      name: t?.name || x.name,
      year: yearOf(x.first_air_date),
      overview: t?.overview || x.overview || null,
      posterUrl: poster(x.images?.posters[0]?.file_path),
      seasons,
      alt: [
        ...(x.external_ids?.tvdb_id ? [`tvdb:series:${x.external_ids.tvdb_id}`] : []),
        ...(x.external_ids?.imdb_id ? [`imdb:${x.external_ids.imdb_id.toLowerCase()}`] : []),
      ],
    };
  }

  return {
    async search(q, kind, l) {
      const tmdb = catalog.tmdb;
      if (!tmdb) return [];
      const kinds = kind ? [kind] : (["movie", "series"] as const);
      const hits = (
        await Promise.all(
          kinds.map(async (k) =>
            (await tmdb.search(k === "movie" ? "movie" : "tv", q, null, l)).map((h) => ({ ...h, k })),
          ),
        )
      ).flat();
      return Promise.all(
        rankHits(q, hits)
          .slice(0, 20)
          .map(async ({ k, ...h }) => {
            const subject = `tmdb:${k === "movie" ? "movie" : "tv"}:${h.id}`;
            return {
              subject,
              kind: k,
              name: h.title ?? h.name ?? h.original_title ?? h.original_name ?? "",
              year: yearOf(h.release_date ?? h.first_air_date),
              posterUrl: poster(h.poster_path),
              titleId: await titleOf(subject),
            };
          }),
      );
    },

    async describe(subject, l) {
      const key = `${subject}|${l}`;
      const hit = cache.get(key);
      if (hit && hit.at > now() - DAY_MS) return hit.value;
      const value = await describeNow(subject, l);
      cache.set(key, { at: now(), value });
      return value;
    },

    async have(subject, libraries, since) {
      const titleId = await titleOf(subject);
      if (!titleId) return { titleId: null, languages: [] };
      const items = await db.db
        .select({
          id: item.id,
          kind: item.kind,
          joinedTo: item.joinedTo,
          airDate: item.airDate,
          season: season.number,
          number: item.number,
        })
        .from(item)
        .leftJoin(season, eq(season.id, item.seasonId))
        .where(and(eq(item.titleId, titleId), inArray(item.kind, ["movie", "episode"])));
      const libLang = new Map((await files.libraries()).map((x) => [x.id, x.language]));
      let versions = (await files.versionsOf(items.map((i) => i.id))).filter(
        (v) => !v.missingSince && (!libraries || libraries.includes(v.libraryId)),
      );
      if (since && versions.length) {
        // Arrived or written since (an upgrade at the same path keeps its row, with a new mtime).
        const fresh = await db.db
          .select({ id: mediaFile.id })
          .from(mediaFile)
          .where(
            and(
              inArray(
                mediaFile.id,
                versions.map((v) => v.id),
              ),
              sql`greatest(${mediaFile.addedAt}, ${mediaFile.mtime}) >= ${since.toISOString()}::timestamptz`,
            ),
          );
        const ids = new Set(fresh.map((f) => f.id));
        versions = versions.filter((v) => ids.has(v.id));
      }
      // Untagged audio counts as the library's language (packages/lang); a joined episode has its file's languages.
      const langsOf = new Map<string, Set<string>>();
      for (const v of versions) {
        const set = langsOf.get(v.itemId ?? "") ?? new Set<string>();
        for (const x of lang.itemLanguages(
          v.streams.filter((s) => s.kind === "audio").map((s) => s.language),
          libLang.get(v.libraryId) ?? null,
        ))
          set.add(x.lang);
        langsOf.set(v.itemId ?? "", set);
      }
      const day = today();
      const counted = items.filter((i) => langsOf.has(i.joinedTo ?? i.id) || (i.airDate !== null && i.airDate <= day));
      // Per season: how many episodes, and which numbers (single-episode requests).
      const by = new Map<string, { items: number; seasons: Map<number, number[]> }>();
      for (const i of items)
        for (const l of langsOf.get(i.joinedTo ?? i.id) ?? []) {
          const b = by.get(l) ?? { items: 0, seasons: new Map<number, number[]>() };
          b.items++;
          if (i.season !== null) {
            const list = b.seasons.get(i.season) ?? [];
            if (i.number !== null) list.push(i.number);
            else list.push(0); // counted, no number to match
            b.seasons.set(i.season, list);
          }
          by.set(l, b);
        }
      return {
        titleId,
        languages: [...by]
          .sort((a, b) => b[1].items - a[1].items)
          .map(([l, b]) => ({
            lang: l,
            items: b.items,
            of: Math.max(counted.length, b.items),
            seasons: [...b.seasons]
              .sort((x, y) => x[0] - y[0])
              .map(([number, n]) => ({
                number,
                items: n.length,
                episodes: [...new Set(n.filter((e) => e > 0))].sort((x, y) => x - y),
              })),
          })),
      };
    },
  };
}
