// The catalogue (spec.md): writes titles, seasons, items and what describes them; reads them for a viewer. The only
// writer of the tables in schema.ts. Files and streams come through the core/files handle.
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Files, Version } from "@catodi/files";
import { mediaFile, mediaStream } from "@catodi/files";
import type { Me } from "@catodi/identity";
import { copyId, keys, normaliseName } from "@catodi/ids";
import type { Jobs } from "@catodi/jobs";
import { defineError, type Logger, Problem } from "@catodi/kernel";
import type { Db } from "@catodi/kernel/db";
import type { Events, Tx } from "@catodi/kernel/events";
import * as lang from "@catodi/lang";
import type { Profiles } from "@catodi/profiles";
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, like, lt, notExists, or, sql } from "drizzle-orm";
import { rating } from "../ratings/schema.ts";
import { moveItemState, moveTitleState, withState } from "../state/move.ts";
import type {
  Card,
  Catalog,
  Copy,
  EpisodeCounter,
  Image,
  Item,
  Placement,
  Title,
  TitleQuery,
  Viewer,
} from "./index.ts";
import { CREW_JOBS, createPeople, JOB_ORDER } from "./people.ts";
import {
  alias,
  collection,
  collectionEntry,
  credit,
  externalId,
  genre,
  image,
  item,
  itemLanguage,
  personV,
  season,
  textI18n,
  title,
  titleLanguage,
} from "./schema.ts";
import {
  filmGenres,
  TMDB_IMAGES,
  type Tmdb,
  type TmdbCollection,
  type TmdbEpisode,
  type TmdbImage,
  type TmdbMovie,
  type TmdbSeason,
  type TmdbShow,
} from "./tmdb.ts";

export const REFRESH = "catalog.refresh";
export const DAILY = "catalog.daily";
export const LANGUAGES = "catalog.languages";
const DAY = 24 * 3600_000;
const STALE_MS = 14 * DAY;
const KEEP_IMAGES = 5;
const CAST = 20;

export const catalogErrors = {
  notFound: defineError({
    code: "catalog.not-found",
    status: 404,
    title: "There is no such title, item or version, or you may not see it.",
  }),
};

type TextField = "name" | "sortName" | "overview" | "tagline";
type TitleRow = typeof title.$inferSelect;
type ImageKind = "poster" | "backdrop" | "logo" | "still" | "profile";

/** Width served per image kind; the TMDB size that fits, no resizing (spec.md "Images"). */
const WIDTH: Record<ImageKind, (d: Viewer["device"]) => number> = {
  poster: () => 342,
  backdrop: (d) => (d === "phone" ? 780 : 1280),
  logo: () => 300,
  still: () => 300,
  profile: () => 185,
};
const IMAGE_KEY = /^w(185|300|342|780|1280)\/[A-Za-z0-9_.-]+\.(jpg|jpeg|png|svg)$/;

const blank = (s: string | null | undefined) => (s?.trim() ? s.trim() : null);
const yearOf = (d: string | null | undefined) => (d && /^\d{4}/.test(d) ? Number(d.slice(0, 4)) : null);
const dateOf = (d: string | null | undefined) => (d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null);
const uniq = <T>(xs: T[]) => [...new Set(xs)];
/** Postgres takes at most 65,534 parameters per statement: id lists go in slices of BATCH. */
/** Where each first letter starts in a list sorted by name; `#`: digits, signs and other scripts. */
export function letterStarts(names: readonly string[]): Record<string, number> {
  const out: Record<string, number> = {};
  names.forEach((name, i) => {
    const first = name.trim().normalize("NFKD").charAt(0).toUpperCase();
    out[first >= "A" && first <= "Z" ? first : "#"] ??= i;
  });
  return out;
}

const BATCH = 500;
const chunks = <T>(xs: T[]) =>
  Array.from({ length: Math.ceil(xs.length / BATCH) }, (_, i) => xs.slice(i * BATCH, (i + 1) * BATCH));
/** Latin letters only (digits, marks and punctuation allowed): readable for every app language. */
export const latin = (s: string) =>
  /\p{Script=Latin}/u.test(s) && !/[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u.test(s);
export const tmdbValue = (kind: "movie" | "tv", id: number) => `${kind}:${id}`;

/**
 * A title's text for a viewer (spec.md "Names"). The name is never empty: a manual name or the first of the
 * viewer's text languages with one, then the original title, then the file name; the other fields as packages/lang
 * picks them.
 */
export const titleText = (
  rows: lang.TextRow[] = [],
  v: Pick<Viewer, "textLangs">,
  t: Pick<TitleRow, "originalName" | "originalLanguage">,
  names: { file?: string; latin?: string } = {},
) => {
  const all = lang.pickText(rows, v.textLangs, t.originalLanguage);
  const own = lang.pickText(
    rows.filter((r) => r.locked.includes("name") || v.textLangs.includes(r.lang)),
    v.textLangs,
    null,
  );
  if (own.name) return { ...all, name: own.name, sortName: own.sortName ?? own.name, lang: own.lang };
  const original = blank(t.originalName);
  // A Japanese-only name for a viewer who reads none of it: the English or romanised title instead.
  const latinName = (r: lang.TextRow) => (blank(r.name) && latin(r.name ?? "") ? blank(r.name) : null);
  const readable =
    original && !latin(original) && !v.textLangs.includes(t.originalLanguage ?? "")
      ? (rows.filter((r) => r.lang === "en").flatMap((r) => latinName(r) ?? [])[0] ??
        names.latin ??
        rows.flatMap((r) => latinName(r) ?? [])[0])
      : undefined;
  if (readable) return { ...all, name: readable, sortName: readable, lang: null };
  const name = original ?? blank(names.file) ?? rows.find((r) => blank(r.name))?.name ?? "";
  return { ...all, name, sortName: name, lang: original ? t.originalLanguage : null };
};

/** The first certification per country, theatrical releases first (TMDB release type 3). */
export const movieRatings = (m: Pick<TmdbMovie, "release_dates">) =>
  Object.fromEntries(
    (m.release_dates?.results ?? []).flatMap((r) => {
      const c = r.release_dates
        .toSorted((a, b) => (a.type === 3 ? 0 : 1) - (b.type === 3 ? 0 : 1))
        .find((x) => x.certification.trim());
      return c ? [[r.iso_3166_1, c.certification.trim()]] : [];
    }),
  );

/** Directors and writers from the credits, then a show's creators, in TMDB's order. */
export const crewOf = (x: TmdbMovie | TmdbShow) => [
  ...(x.credits?.crew ?? []).flatMap((c) => {
    const role = CREW_JOBS[c.job];
    return role ? [{ ...c, role }] : [];
  }),
  ...("created_by" in x ? (x.created_by ?? []) : []).map((c) => ({ ...c, role: "creator" as const })),
];

export type CatalogDeps = {
  db: Db;
  files: Files;
  jobs: Pick<Jobs, "enqueue">;
  events: Pick<Events, "emit">;
  profiles: Pick<Profiles, "active" | "textLanguages">;
  tmdb: Tmdb | null;
  dataDir: string;
  fetch?: (req: Request) => Promise<Response>;
  imageBase?: string;
  now?: () => number;
  log?: Logger;
};

export type CatalogCore = Catalog & {
  refreshNow(titleId: string): Promise<"refreshed" | "skipped">;
  daily(): Promise<{ queued: number; removed: number }>;
  newLanguages(ctx?: {
    signal?: AbortSignal;
    progress?: (done: number, total: number) => void;
  }): Promise<{ titles: number }>;
};

export function createCatalog(deps: CatalogDeps): CatalogCore {
  const { db, files, jobs, events, tmdb } = deps;
  const d = db.db;
  const now = deps.now ?? Date.now;
  const at = () => new Date(now());
  const imageBase = deps.imageBase ?? TMDB_IMAGES;
  const doFetch = deps.fetch ?? ((r: Request) => fetch(r));
  let sign = (key: string) => key;
  let countEpisodes: EpisodeCounter | undefined;

  // --- helpers ---------------------------------------------------------------------------------------------------

  async function titleByTmdb(q: Tx | Db["db"], kind: "movie" | "tv", id: number): Promise<string | undefined> {
    const [r] = await q
      .select({ owner: externalId.owner })
      .from(externalId)
      .where(
        and(eq(externalId.source, "tmdb"), eq(externalId.value, tmdbValue(kind, id)), like(externalId.owner, "ti_%")),
      );
    return r?.owner;
  }

  async function upsertText(tx: Tx, owner: string, l: string, f: Partial<Record<TextField, string | null>>) {
    const [row] = await tx
      .select({ locked: textI18n.locked })
      .from(textI18n)
      .where(and(eq(textI18n.owner, owner), eq(textI18n.lang, l)));
    const locked = row?.locked ?? [];
    const set = Object.fromEntries(Object.entries(f).filter(([k]) => !locked.includes(k as TextField)));
    await tx
      .insert(textI18n)
      .values({ owner, lang: l, ...set, locked, checked: at() })
      .onConflictDoUpdate({ target: [textI18n.owner, textI18n.lang], set: { ...set, checked: at() } });
  }

  async function setImages(tx: Tx, owner: string, kind: ImageKind, list: TmdbImage[]) {
    await tx.delete(image).where(and(eq(image.owner, owner), eq(image.kind, kind)));
    const byLang = new Map<string, TmdbImage[]>();
    for (const i of list.toSorted((a, b) => (b.vote_average ?? 0) - (a.vote_average ?? 0))) {
      const k = i.iso_639_1 ?? "";
      const l = byLang.get(k) ?? [];
      if (l.length < KEEP_IMAGES) l.push(i);
      byLang.set(k, l);
    }
    const rows = [...byLang.values()].flatMap((l) =>
      l.map((i, rank) => ({
        owner,
        kind,
        lang: i.iso_639_1 || null,
        path: i.file_path,
        width: i.width,
        height: i.height,
        rank,
      })),
    );
    if (rows.length) await tx.insert(image).values(rows).onConflictDoNothing();
  }

  /** One image TMDB names by path only (season posters, stills, cast photos): standard TMDB aspect ratios. */
  const oneImage = (path: string | null | undefined, w: number, h: number): TmdbImage[] =>
    path ? [{ file_path: path, width: w, height: h, iso_639_1: null }] : [];

  /** The languages that matter to this household: its libraries', its people's and their profiles', and English. */
  async function languages(): Promise<string[]> {
    const [libraries, people] = await Promise.all([files.libraries(), deps.profiles.textLanguages()]);
    return uniq([...[...libraries.map((l) => l.language), ...people].flatMap((l) => lang.baseCode(l) ?? []), "en"]);
  }

  const fetchLanguages = async (original: string | null) =>
    uniq([...(await languages()), ...(original ? [original] : [])]);

  const enqueueRefresh = (tx: Tx, titleId: string) =>
    jobs.enqueue(REFRESH, { titleId }, { dedupeKey: titleId, tx }).then((j) => j.id);

  // --- write: place --------------------------------------------------------------------------------------------

  async function episodeItem(
    tx: Tx,
    titleId: string,
    seasonId: string,
    s: number,
    n: number,
    tmdbEpisode: number | null,
  ): Promise<string> {
    const [have] = await tx
      .select({ id: item.id })
      .from(item)
      .where(and(eq(item.titleId, titleId), eq(item.seasonId, seasonId), eq(item.number, n)))
      .limit(1);
    if (have) return have.id;
    return files.mint(tx, "it", [
      ...(tmdbEpisode ? [keys.tmdb("episode", tmdbEpisode)] : []),
      keys.episode(titleId, s, n),
    ]);
  }

  async function seasonRow(tx: Tx, titleId: string, n: number): Promise<string> {
    const id = await files.mint(tx, "se", [keys.season(titleId, n)]);
    await tx.insert(season).values({ id, titleId, number: n }).onConflictDoNothing();
    return id;
  }

  async function place(tx: Tx, p: Placement): Promise<{ titleId: string; itemId: string }> {
    const lib = await files.library(p.file.libraryId);
    const nameKey = keys.name(p.name, p.year ?? undefined);
    const tkeys = p.tmdb ? [keys.tmdb(p.tmdb.kind, p.tmdb.id), nameKey] : [nameKey];
    const titleId = (p.tmdb && (await titleByTmdb(tx, p.tmdb.kind, p.tmdb.id))) || (await files.mint(tx, "ti", tkeys));
    const kind = p.kind === "movie" || (p.kind === "extra" && p.tmdb?.kind === "movie") ? "movie" : "series";
    const made = await tx
      .insert(title)
      .values({ id: titleId, kind, year: p.year, addedAt: at(), libraries: [p.file.libraryId], available: true })
      .onConflictDoNothing()
      .returning({ id: title.id });
    if (made.length) {
      await events.emit(tx, { type: "title.added", subject: titleId, audience: "everyone" });
      await upsertText(tx, titleId, lang.baseCode(lib?.language) ?? "en", { name: p.name });
      if (p.tmdb) {
        await tx
          .insert(externalId)
          .values({ owner: titleId, source: "tmdb", value: tmdbValue(p.tmdb.kind, p.tmdb.id) })
          .onConflictDoNothing();
        await enqueueRefresh(tx, titleId);
      }
    } else {
      await tx
        .update(title)
        .set({
          libraries: sql`(select coalesce(jsonb_agg(distinct x), '[]'::jsonb) from jsonb_array_elements_text(${title.libraries} || ${JSON.stringify([p.file.libraryId])}::jsonb) x)`,
          available: true,
        })
        .where(eq(title.id, titleId));
    }
    const normalised = normaliseName(p.name);
    if (normalised)
      await tx
        .insert(alias)
        .values({ titleId, lang: null, kind: "file", name: p.name, normalised })
        .onConflictDoNothing();

    let itemId: string;
    let seasonId: string | null = null;
    const [first, ...more] = p.episodes;
    if (p.kind === "episode" && first !== undefined) {
      const s = p.season ?? 1;
      seasonId = await seasonRow(tx, titleId, s);
      itemId = await episodeItem(tx, titleId, seasonId, s, first, p.tmdbEpisode);
      await upsertItem(tx, { id: itemId, titleId, seasonId, kind: "episode", number: first, absolute: p.absolute });
      if (p.tmdbEpisode)
        await tx
          .insert(externalId)
          .values({ owner: itemId, source: "tmdb", value: String(p.tmdbEpisode) })
          .onConflictDoNothing();
      for (const n of more) {
        const other = await episodeItem(tx, titleId, seasonId, s, n, null);
        await upsertItem(tx, { id: other, titleId, seasonId, kind: "episode", number: n, joinedTo: itemId });
      }
    } else if (p.kind === "movie") {
      const [have] = await tx
        .select({ id: item.id })
        .from(item)
        .where(and(eq(item.titleId, titleId), eq(item.kind, "movie")))
        .limit(1);
      itemId = have?.id ?? (await files.mint(tx, "it", tkeys));
      await upsertItem(tx, { id: itemId, titleId, kind: "movie" });
    } else {
      // An extra, or an episode nothing numbers: keyed by its file (ids §4.4). ponytail: reads core's fp_quick
      // directly because the Version shape has none; add it to Version if a second reader appears.
      const [f] = await tx.select({ fp: mediaFile.fpQuick }).from(mediaFile).where(eq(mediaFile.id, p.file.id));
      itemId = await files.mint(tx, "it", [keys.fp(f?.fp ?? "0".repeat(64))]);
      await upsertItem(tx, { id: itemId, titleId, kind: "extra" });
    }
    await files.setItem(tx, p.file.id, itemId, p.edition);
    return { titleId, itemId };
  }

  async function upsertItem(
    tx: Tx,
    v: {
      id: string;
      titleId: string;
      seasonId?: string | null;
      kind: "movie" | "episode" | "extra";
      number?: number;
      absolute?: number | null;
      joinedTo?: string;
    },
  ) {
    await tx
      .insert(item)
      .values({ ...v, addedAt: at(), joinedTo: v.joinedTo ?? null })
      .onConflictDoUpdate({
        target: item.id,
        set: {
          virtual: null,
          // A file for an episode TMDB already knew: it arrives now (Home's "Neue Folgen").
          addedAt: sql`case when ${item.virtual} is null then ${item.addedAt} else excluded.added_at end`,
          joinedTo: v.joinedTo ?? null,
          ...(v.absolute ? { absolute: v.absolute } : {}),
        },
      });
  }

  // --- write: languages and visibility -------------------------------------------------------------------------

  /**
   * What a title's language coverage counts: the film, or the episodes outside the specials, joined parts left out,
   * as the cards' episode band does (video.state `episodeCounts`; AND-8: the card said 156, the page "All 157").
   */
  const counted = (i: { joinedTo: string | null; kind: string; season: number | null }) =>
    !i.joinedTo && i.kind !== "extra" && i.season !== 0;

  async function relanguage(itemIds: string[]) {
    const titleIds: string[] = [];
    for (const ids of chunks(itemIds))
      titleIds.push(...(await d.select({ t: item.titleId }).from(item).where(inArray(item.id, ids))).map((r) => r.t));
    for (const ts of chunks(uniq(titleIds))) await relanguageTitles(ts);
  }

  async function relanguageTitles(titleIds: string[]) {
    const items = await d
      .select({ id: item.id, titleId: item.titleId, joinedTo: item.joinedTo, kind: item.kind, season: season.number })
      .from(item)
      .leftJoin(season, eq(season.id, item.seasonId))
      .where(inArray(item.titleId, titleIds));
    const ids = items.map((i) => i.id);
    const versions = [];
    for (const c of chunks(ids)) versions.push(...(await files.versionsOf(c)));
    const versionsOf = Map.groupBy(versions, (v) => v.itemId);
    const itemsOf = Map.groupBy(items, (i) => i.titleId);
    const libLang = new Map((await files.libraries()).map((l) => [l.id, l.language]));
    await d.transaction(async (tx) => {
      for (const c of chunks(ids)) await tx.delete(itemLanguage).where(inArray(itemLanguage.itemId, c));
      const rows: { itemId: string; lang: string; via: "tag" | "library" }[] = [];
      for (const it of items) {
        const vs = versionsOf.get(it.id) ?? [];
        const live = vs.some((v) => !v.missingSince) ? vs.filter((v) => !v.missingSince) : vs;
        const got = new Map<string, "tag" | "library">();
        for (const v of live)
          for (const l of lang.itemLanguages(
            v.streams.filter((s) => s.kind === "audio").map((s) => s.language),
            libLang.get(v.libraryId) ?? null,
          ))
            if (got.get(l.lang) !== "tag") got.set(l.lang, l.via);
        for (const [l, via] of got) rows.push({ itemId: it.id, lang: l, via });
      }
      for (const c of chunks(rows)) await tx.insert(itemLanguage).values(c);
      const rowsOf = Map.groupBy(rows, (r) => r.itemId);
      await tx.delete(titleLanguage).where(inArray(titleLanguage.titleId, titleIds));
      for (const t of titleIds) {
        const its = itemsOf.get(t) ?? [];
        const counts = new Map<string, number>();
        for (const i of its)
          if (counted(i)) for (const r of rowsOf.get(i.id) ?? []) counts.set(r.lang, (counts.get(r.lang) ?? 0) + 1);
        if (counts.size)
          await tx.insert(titleLanguage).values([...counts].map(([l, n]) => ({ titleId: t, lang: l, items: n })));
        const vs = its.flatMap((i) => versionsOf.get(i.id) ?? []);
        // An extra on disk does not keep a title browsable: its film or an episode must be there.
        const main = new Set(its.filter((i) => i.kind !== "extra").map((i) => i.id));
        const available = vs.some((v) => !v.missingSince && v.itemId && main.has(v.itemId));
        await tx
          .update(title)
          .set({ libraries: uniq(vs.map((v) => v.libraryId)).sort(), available })
          .where(eq(title.id, t));
      }
    });
  }

  // --- write: metadata -------------------------------------------------------------------------------------------

  async function tmdbOf(titleId: string): Promise<{ kind: "movie" | "tv"; id: number } | null> {
    const [r] = await d
      .select({ v: externalId.value })
      .from(externalId)
      .where(and(eq(externalId.owner, titleId), eq(externalId.source, "tmdb")));
    const m = r?.v.match(/^(movie|tv):(\d+)$/);
    return m ? { kind: m[1] as "movie" | "tv", id: Number(m[2]) } : null;
  }

  async function writeCommon(
    tx: Tx,
    t: TitleRow,
    x: TmdbMovie | TmdbShow,
    langs: string[],
    f: { name: string; original: string; date: string; ratings: Record<string, string>; ext: [string, string][] },
  ) {
    await tx
      .update(title)
      .set({
        originalLanguage: lang.baseCode(x.original_language),
        originalName: blank(f.original),
        year: yearOf(f.date) ?? t.year,
        released: dateOf(f.date),
        genreIds: filmGenres(x.genres.map((g) => g.id)),
        ratings: f.ratings,
        popularity: x.popularity,
      })
      .where(eq(title.id, t.id));
    await tx.delete(externalId).where(and(eq(externalId.owner, t.id), inArray(externalId.source, ["imdb", "tvdb"])));
    const ext = f.ext.filter(([, v]) => v);
    if (ext.length)
      await tx
        .insert(externalId)
        .values(ext.map(([source, value]) => ({ owner: t.id, source: source as "imdb" | "tvdb", value })))
        .onConflictDoNothing();
    const tr = (x.translations?.translations ?? []).map((y) => ({
      ...y,
      lang: lang.baseCode(`${y.iso_639_1}-${y.iso_3166_1}`),
    }));
    for (const l of langs) {
      const r = tr.find((y) => y.lang === l) ?? tr.find((y) => y.iso_639_1 === l.split("-")[0]);
      const main = l === "en" && !r;
      await upsertText(tx, t.id, l, {
        // TMDB leaves the name out of the original language's translation.
        name:
          blank(r ? (r.data.title ?? r.data.name) : main ? f.name : null) ??
          (l === lang.baseCode(x.original_language) ? blank(f.original) : null),
        overview: blank(r ? r.data.overview : main ? x.overview : null),
        tagline: blank(r ? r.data.tagline : main ? x.tagline : null),
      });
    }
    await tx.delete(alias).where(and(eq(alias.titleId, t.id), sql`${alias.kind} <> 'file'`));
    const names: { lang: string | null; kind: "original" | "translation" | "alternative"; name: string }[] = [
      { lang: lang.baseCode(x.original_language), kind: "original", name: f.original },
      ...tr.map((y) => ({
        lang: y.lang,
        kind: "translation" as const,
        name: y.data.title ?? y.data.name ?? "",
      })),
      { lang: "en", kind: "translation", name: f.name },
    ];
    const alts =
      "alternative_titles" in x
        ? ((x as TmdbMovie).alternative_titles?.titles ?? (x as TmdbShow).alternative_titles?.results ?? [])
        : [];
    names.push(
      ...alts.map((a) => ({
        lang: lang.languageOfCountry(a.iso_3166_1),
        kind: "alternative" as const,
        name: a.title,
      })),
    );
    const rows = names
      .map((n) => ({ titleId: t.id, ...n, name: n.name.trim(), normalised: normaliseName(n.name) }))
      .filter((n, i, all) => n.normalised && all.findIndex((m) => m.normalised === n.normalised) === i);
    // A real name takes over the file name's row (same normalised form): left a file alias, it named no hit and
    // lifted no tier in search, so "Dune" showed "Also known as Dune: Birinci Hissə" (LIB-13).
    if (rows.length)
      await tx
        .insert(alias)
        .values(rows)
        .onConflictDoUpdate({
          target: [alias.titleId, alias.normalised],
          set: { kind: sql`excluded.kind`, lang: sql`excluded.lang`, name: sql`excluded.name` },
          setWhere: sql`${alias.kind} = 'file'`,
        });
    await setImages(tx, t.id, "poster", x.images?.posters ?? []);
    await setImages(tx, t.id, "backdrop", x.images?.backdrops ?? []);
    await setImages(tx, t.id, "logo", x.images?.logos ?? []);
    await tx.delete(credit).where(eq(credit.titleId, t.id));
    const people = [
      ...(x.credits?.cast ?? [])
        .toSorted((a, b) => a.order - b.order)
        .slice(0, CAST)
        .map((c, order) => ({ ...c, role: "cast", order })),
      ...crewOf(x).map((c, order) => ({ ...c, character: null, order })),
    ];
    for (const p of people) {
      const pe = await files.mint(tx, "pe", [keys.tmdb("person", p.id)]);
      await tx
        .insert(personV)
        .values({ id: pe, name: p.name, tmdb: p.id })
        .onConflictDoUpdate({ target: personV.id, set: { name: p.name, tmdb: p.id } });
      if (p.profile_path) await setImages(tx, pe, "profile", oneImage(p.profile_path, 1000, 1500));
      await tx
        .insert(credit)
        .values({ titleId: t.id, personId: pe, role: p.role, character: blank(p.character), order: p.order })
        .onConflictDoNothing();
    }
  }

  async function writeMovie(tx: Tx, t: TitleRow, m: TmdbMovie, langs: string[], parts: TmdbCollection | null = null) {
    await writeCommon(tx, t, m, langs, {
      name: m.title,
      original: m.original_title,
      date: m.release_date,
      ratings: movieRatings(m),
      ext: [["imdb", m.external_ids?.imdb_id?.toLowerCase() ?? ""]],
    });
    await tx
      .update(item)
      .set({ runtimeMs: m.runtime ? m.runtime * 60_000 : null })
      .where(and(eq(item.titleId, t.id), eq(item.kind, "movie")));
    // Only TMDB memberships are rewritten; manual collections (W4.6) belong to people and keep their entries.
    await tx
      .delete(collectionEntry)
      .where(
        and(
          eq(collectionEntry.titleId, t.id),
          inArray(
            collectionEntry.collectionId,
            tx.select({ id: collection.id }).from(collection).where(eq(collection.source, "tmdb")),
          ),
        ),
      );
    if (m.belongs_to_collection) {
      const co = await files.mint(tx, "co", [keys.tmdb("collection", m.belongs_to_collection.id)]);
      const list = parts?.parts.map((p) => ({ tmdb: p.id, name: p.title, year: yearOf(p.release_date) }));
      await tx
        .insert(collection)
        .values({ id: co, parts: list })
        .onConflictDoUpdate({ target: collection.id, set: list ? { parts: list } : { id: co } });
      await tx
        .insert(collectionEntry)
        .values({ collectionId: co, titleId: t.id, order: yearOf(m.release_date) ?? 0 })
        .onConflictDoNothing();
      await upsertText(tx, co, "en", { name: m.belongs_to_collection.name });
    }
  }

  async function writeShow(
    tx: Tx,
    t: TitleRow,
    s: TmdbShow,
    seasons: Map<number, Map<string, TmdbSeason>>,
    langs: string[],
  ) {
    await writeCommon(tx, t, s, langs, {
      name: s.name,
      original: s.original_name,
      date: s.first_air_date,
      ratings: Object.fromEntries((s.content_ratings?.results ?? []).map((r) => [r.iso_3166_1, r.rating])),
      ext: [
        ["imdb", s.external_ids?.imdb_id?.toLowerCase() ?? ""],
        ["tvdb", s.external_ids?.tvdb_id ? String(s.external_ids.tvdb_id) : ""],
      ],
    });
    for (const ref of s.seasons) {
      const se = await seasonRow(tx, t.id, ref.season_number);
      await tx
        .update(season)
        .set({ airDate: dateOf(ref.air_date), episodeCount: ref.episode_count })
        .where(eq(season.id, se));
      await upsertText(tx, se, "en", { name: blank(ref.name) });
      await setImages(tx, se, "poster", oneImage(ref.poster_path, 1000, 1500));
      const byLang = seasons.get(ref.season_number);
      if (!byLang) continue;
      for (const [l, payload] of byLang) if (l !== "en") await upsertText(tx, se, l, { name: blank(payload.name) });
      const structure = byLang.get("en") ?? [...byLang.values()][0];
      for (const e of structure?.episodes ?? []) await writeEpisode(tx, t.id, se, e, byLang);
    }
  }

  async function writeEpisode(tx: Tx, titleId: string, se: string, e: TmdbEpisode, byLang: Map<string, TmdbSeason>) {
    // An item at this position that no TMDB episode claims yet (placed by file name, or left by a re-identify)
    // becomes this episode; otherwise the D15 key decides (a moved episode keeps its ID).
    const [free] = await tx
      .select({ id: item.id })
      .from(item)
      .leftJoin(externalId, and(eq(externalId.owner, item.id), eq(externalId.source, "tmdb")))
      .where(
        and(
          eq(item.titleId, titleId),
          eq(item.seasonId, se),
          eq(item.number, e.episode_number),
          isNull(externalId.owner),
        ),
      )
      .limit(1);
    const [claimed] = await tx
      .select({ owner: externalId.owner })
      .from(externalId)
      .where(and(eq(externalId.source, "tmdb"), eq(externalId.value, String(e.id)), like(externalId.owner, "it_%")));
    const id =
      claimed?.owner ??
      free?.id ??
      (await files.mint(tx, "it", [
        keys.tmdb("episode", e.id),
        keys.episode(titleId, e.season_number, e.episode_number),
      ]));
    const values = {
      seasonId: se,
      number: e.episode_number,
      airDate: dateOf(e.air_date),
      runtimeMs: e.runtime ? e.runtime * 60_000 : null,
    };
    await tx
      .insert(item)
      .values({ id, titleId, kind: "episode", ...values, virtual: at(), addedAt: at() })
      .onConflictDoUpdate({ target: item.id, set: values });
    await tx
      .insert(externalId)
      .values({ owner: id, source: "tmdb", value: String(e.id) })
      .onConflictDoNothing();
    for (const [l, payload] of byLang) {
      const x = payload.episodes.find((y) => y.id === e.id);
      // TMDB fills a missing translation with a made-up "Folge 5": that is no name.
      const generic = new RegExp(`^[\\p{L}.]+\\s*${x?.episode_number}$`, "u").test(x?.name.trim() ?? "");
      if (x) await upsertText(tx, id, l, { name: generic ? null : blank(x.name), overview: blank(x.overview) });
    }
    await setImages(tx, id, "still", oneImage(e.still_path, 1920, 1080));
  }

  /**
   * `added`: only languages new to the household, for a title that has the rest (`newLanguages`): seasons are asked for
   * in these alone, and the title keeps its turn in the 14-day round (`refreshedAt`).
   */
  async function refreshNow(titleId: string, added?: string[]): Promise<"refreshed" | "skipped"> {
    const [t] = await d.select().from(title).where(eq(title.id, titleId));
    const ref = t && (await tmdbOf(titleId));
    if (!t || !ref || !tmdb) return "skipped";
    // The start, not the end: a file placed while this runs counts as later than it (`refreshLate`).
    const refreshedAt = at();
    const refreshed = (q: Tx | Db["db"]) => q.update(title).set({ refreshedAt }).where(eq(title.id, t.id));
    const done = async (tx: Tx) => {
      if (added) return;
      await refreshed(tx);
      await events.emit(tx, { type: "title.updated", subject: t.id, audience: "everyone" });
    };
    const langs = await fetchLanguages(t.originalLanguage);
    if (ref.kind === "movie") {
      const m = await tmdb.movie(ref.id, langs);
      if (!m) return "skipped";
      // The series' film list is a nicety: TMDB failing here must not fail the refresh.
      const parts =
        m.belongs_to_collection && !added ? await tmdb.collection(m.belongs_to_collection.id).catch(() => null) : null;
      await d.transaction(async (tx) => {
        await writeMovie(tx, t, m, uniq([...langs, lang.baseCode(m.original_language) ?? "en"]), parts);
        await done(tx);
      });
    } else {
      const s = await tmdb.tv(ref.id, langs);
      if (!s) {
        // TMDB dropped the show: its late episodes are not asked for with every scan. A first refresh stays due.
        if (t.refreshedAt && !added) await refreshed(d);
        return "skipped";
      }
      const all = uniq([...langs, lang.baseCode(s.original_language) ?? "en"]);
      const withFiles = await d
        .selectDistinct({ n: season.number })
        .from(item)
        .innerJoin(season, eq(season.id, item.seasonId))
        .where(and(eq(item.titleId, t.id), isNull(item.virtual)));
      const seasons = new Map<number, Map<string, TmdbSeason>>();
      for (const { n } of withFiles) {
        if (!s.seasons.some((x) => x.season_number === n)) continue;
        const byLang = new Map<string, TmdbSeason>();
        for (const l of added ?? all) {
          const p = await tmdb.season(ref.id, n, l);
          if (p) byLang.set(l, p);
        }
        seasons.set(n, byLang);
      }
      await d.transaction(async (tx) => {
        await writeShow(tx, t, s, seasons, all);
        await done(tx);
      });
    }
    return "refreshed";
  }

  async function refreshLate(libraryId: string) {
    if (!tmdb) return;
    const late = await d
      .selectDistinct({ id: title.id })
      .from(title)
      .innerJoin(item, eq(item.titleId, title.id))
      .where(
        and(
          sql`${title.libraries} ? ${libraryId}`,
          eq(item.kind, "episode"),
          isNull(item.virtual),
          gt(item.addedAt, title.refreshedAt),
          or(
            notExists(
              d
                .select()
                .from(textI18n)
                .where(and(eq(textI18n.owner, item.id), isNotNull(textI18n.name))),
            ),
            notExists(
              d
                .select()
                .from(image)
                .where(and(eq(image.owner, item.id), eq(image.kind, "still"))),
            ),
          ),
        ),
      );
    for (const t of late) await jobs.enqueue(REFRESH, { titleId: t.id }, { dedupeKey: t.id });
  }

  /**
   * The titles fetched before a language came to the household (a person, a profile or a library with a new one) get it,
   * one after another. Whoever was asked has a `text_i18n` row per language, found or not, so nothing is asked twice
   * and a run that was cut short goes on where it stopped.
   */
  const newLanguages: CatalogCore["newLanguages"] = async ({ signal, progress } = {}) => {
    if (!tmdb) return { titles: 0 };
    const langs = await languages();
    const named = await d.select({ names: genre.names }).from(genre);
    if (named.length && langs.some((l) => !named.some((g) => l in g.names))) await writeGenres(tmdb, langs);
    const due = await d
      .select({
        id: title.id,
        have: sql<string[]>`array(select x.lang from ${textI18n} x where x.owner = ${title.id})`,
      })
      .from(title)
      .innerJoin(externalId, and(eq(externalId.owner, title.id), eq(externalId.source, "tmdb")))
      .where(isNotNull(title.refreshedAt))
      .orderBy(desc(title.addedAt), title.id)
      .then((rows) =>
        rows.flatMap((r) => {
          const added = langs.filter((l) => !r.have.includes(l));
          return added.length ? [{ id: r.id, added }] : [];
        }),
      );
    let failed = 0;
    for (const [i, { id, added }] of due.entries()) {
      if (signal?.aborted) throw new Error("new languages interrupted");
      try {
        // TMDB no longer has the title: marked as asked all the same.
        if ((await refreshNow(id, added)) === "skipped")
          await d.transaction(async (tx) => {
            for (const l of added) await upsertText(tx, id, l, {});
          });
        failed = 0;
      } catch (err) {
        // One title TMDB fails on waits for the next run; several in a row mean TMDB is down.
        if (++failed === 3) throw err;
      }
      progress?.(i + 1, due.length);
    }
    return { titles: due.length };
  };

  async function writeGenres(from: Tmdb, langs: string[]) {
    const names = new Map<number, Record<string, string>>();
    for (const kind of ["movie", "tv"] as const)
      for (const l of langs)
        for (const g of await from.genres(kind, l)) names.set(g.id, { ...names.get(g.id), [l]: g.name });
    for (const [id, n] of names)
      await d
        .insert(genre)
        .values({ id, names: n })
        .onConflictDoUpdate({ target: genre.id, set: { names: n } });
  }

  /** Daily: TMDB's changes, titles older than 14 days (a 14th of them a day), genres, then orphans. */
  async function daily(): Promise<{ queued: number; removed: number }> {
    // Titles that still name a library that is gone (1.0.0 left them on Home): recomputed from the files they have.
    const libraries = JSON.stringify((await files.libraries()).map((l) => l.id));
    const stray = await d
      .select({ id: title.id })
      .from(title)
      .where(sql`not ${title.libraries} <@ ${libraries}::jsonb`);
    for (const ts of chunks(stray.map((t) => t.id))) await relanguageTitles(ts);
    let queued = 0;
    const queue = async (ids: string[]) => {
      for (const id of uniq(ids))
        if ((await jobs.enqueue(REFRESH, { titleId: id }, { dedupeKey: id })).created) queued++;
    };
    if (tmdb) {
      const since = new Date(now() - DAY).toISOString().slice(0, 10);
      for (const kind of ["movie", "tv"] as const) {
        const changed = await tmdb.changes(kind, since);
        if (!changed.length) continue;
        const ours = await d
          .select({ owner: externalId.owner })
          .from(externalId)
          .where(
            and(
              eq(externalId.source, "tmdb"),
              inArray(
                externalId.value,
                changed.map((id) => tmdbValue(kind, id)),
              ),
            ),
          );
        await queue(ours.map((r) => r.owner));
      }
      const matched = await d
        .select({ id: title.id, at: title.refreshedAt })
        .from(title)
        .innerJoin(externalId, and(eq(externalId.owner, title.id), eq(externalId.source, "tmdb")))
        .orderBy(asc(title.refreshedAt));
      const stale = matched.filter((r) => !r.at || r.at.getTime() < now() - STALE_MS);
      await queue(stale.slice(0, Math.ceil(matched.length / 14)).map((r) => r.id));
      await writeGenres(tmdb, await languages());
    }
    // A title whose files wait in the trash stays, so that they come back to it with its watch state.
    const inTrash = d
      .select({ x: sql`1` })
      .from(item)
      .innerJoin(mediaFile, eq(mediaFile.itemId, item.id))
      .where(and(eq(item.titleId, title.id), isNotNull(mediaFile.trashedAt)));
    const gone = await d
      .delete(title)
      .where(and(sql`${title.libraries} = '[]'::jsonb`, lt(title.addedAt, new Date(now() - DAY)), notExists(inTrash)))
      .returning({ id: title.id });
    for (const [prefix, table] of [
      ["ti_%", title],
      ["se_%", season],
      ["it_%", item],
      ["pe_%", personV],
      ["co_%", collection],
    ] as const) {
      const owners = sql`(select id from ${table})`;
      await d.delete(textI18n).where(and(like(textI18n.owner, prefix), sql`${textI18n.owner} not in ${owners}`));
      await d.delete(image).where(and(like(image.owner, prefix), sql`${image.owner} not in ${owners}`));
      await d.delete(externalId).where(and(like(externalId.owner, prefix), sql`${externalId.owner} not in ${owners}`));
    }
    return { queued, removed: gone.length };
  }

  // --- read --------------------------------------------------------------------------------------------------

  const visible = (v: Viewer, t: Pick<TitleRow, "libraries" | "ratings">) =>
    t.libraries.length > 0 &&
    (v.libraries === null || t.libraries.some((l) => v.libraries?.includes(l))) &&
    (v.kidsMaxAge === null || lang.allowedForKids(t.ratings, v.country, v.kidsMaxAge));

  const imageOut = (
    row: { path: string; width: number; height: number } | null | undefined,
    kind: ImageKind,
    v: Viewer,
  ): Image | null => {
    if (!row) return null;
    const w = WIDTH[kind](v.device);
    return { url: sign(`w${w}${row.path}`), w, h: Math.max(1, Math.round((w * row.height) / row.width)) };
  };

  async function texts(owners: string[]) {
    const rows = owners.length ? await d.select().from(textI18n).where(inArray(textI18n.owner, owners)) : [];
    const by = new Map<string, lang.TextRow[]>();
    for (const r of rows.toSorted((a, b) => a.checked.getTime() - b.checked.getTime())) {
      const l = by.get(r.owner) ?? [];
      l.push(r);
      by.set(r.owner, l);
    }
    return by;
  }

  /** Text per field for a viewer; a title known by file name only falls back to whatever name it has. */
  const textOf = (rows: lang.TextRow[] | undefined, v: Viewer, original: string | null) => {
    const t = lang.pickText(rows ?? [], v.textLangs, original);
    const any = rows?.find((r) => r.name?.trim());
    return {
      ...t,
      name: t.name ?? any?.name ?? "",
      sortName: t.sortName ?? any?.name ?? "",
      lang: t.lang ?? any?.lang ?? null,
    };
  };

  /**
   * The names a title falls back to (spec.md "Names"): the one its files gave it at scan time (the alphabetically
   * first when its files disagree), and a Latin-script alias for an original in another script: TMDB's English
   * name, else a romanised alternative, else any Latin translation.
   */
  async function fallbackNames(titleIds: string[]) {
    const rows = titleIds.length
      ? await d
          .select({ titleId: alias.titleId, kind: alias.kind, lang: alias.lang, name: alias.name })
          .from(alias)
          .where(and(inArray(alias.titleId, titleIds), sql`${alias.kind} <> 'original'`))
          .orderBy(asc(alias.name))
      : [];
    const rank = (r: (typeof rows)[number]) =>
      r.kind === "translation" && r.lang === "en" ? 0 : r.kind === "alternative" ? 1 : 2;
    const m = new Map<string, { file?: string; latin?: string }>();
    for (const r of rows.toSorted((a, b) => rank(a) - rank(b))) {
      const f = m.get(r.titleId) ?? {};
      if (r.kind === "file") f.file ??= r.name;
      else if (latin(r.name)) f.latin ??= r.name;
      m.set(r.titleId, f);
    }
    return m;
  }

  /**
   * The images of these owners `pickImage` may choose: of each kind (only `kinds` when given) and language, the best
   * ranked one. A card reads one poster per language instead of every poster, backdrop and logo TMDB gave.
   */
  async function images(owners: string[], kinds?: ImageKind[]) {
    const rows = owners.length
      ? await d
          .selectDistinctOn([image.owner, image.kind, image.lang])
          .from(image)
          .where(and(inArray(image.owner, owners), kinds ? inArray(image.kind, kinds) : undefined))
          .orderBy(image.owner, image.kind, image.lang, image.rank, image.path)
      : [];
    const by = Map.groupBy(rows, (r) => `${r.owner} ${r.kind}`);
    return (owner: string, kind: ImageKind, v: Viewer, original: string | null) =>
      imageOut(lang.pickImage(by.get(`${owner} ${kind}`) ?? [], kind, v.textLangs, original), kind, v);
  }

  async function langsOf(titleIds: string[]) {
    const rows = titleIds.length
      ? await d.select().from(titleLanguage).where(inArray(titleLanguage.titleId, titleIds))
      : [];
    const by = Map.groupBy(rows, (r) => r.titleId);
    return (id: string) => (by.get(id) ?? []).map((r) => r.lang);
  }

  /** IMDb ratings of these titles (video.ratings' table: the named exception in ratings/spec.md). */
  async function ratingsOf(titleIds: string[]) {
    const rows = titleIds.length
      ? await d
          .select({ owner: externalId.owner, value: rating.value, votes: rating.votes })
          .from(externalId)
          .innerJoin(rating, eq(rating.imdbId, externalId.value))
          .where(and(eq(externalId.source, "imdb"), inArray(externalId.owner, titleIds)))
      : [];
    const m = new Map(rows.map((r) => [r.owner, { value: r.value, votes: r.votes }]));
    return (id: string) => m.get(id) ?? null;
  }

  /**
   * The picture quality each title has in a present file: 4K (3200 wide or 1800 high, as the apps' resolution
   * label), HDR (hdr10, hdr10+, HLG) and Dolby Vision. Titles with none of them are left out.
   */
  async function qualityOf(titleIds: string[]): Promise<Map<string, { k4: boolean; hdr: boolean; dv: boolean }>> {
    if (!titleIds.length) return new Map();
    const rows = await d
      .select({
        id: item.titleId,
        k4: sql<boolean>`bool_or(${mediaStream.width} >= 3200 or ${mediaStream.height} >= 1800)`,
        hdr: sql<boolean>`bool_or(${mediaStream.hdr} in ('hdr10', 'hdr10plus', 'hlg'))`,
        dv: sql<boolean>`bool_or(${mediaStream.hdr} = 'dv')`,
      })
      .from(item)
      .innerJoin(
        mediaFile,
        and(eq(mediaFile.itemId, item.id), isNull(mediaFile.missingSince), isNull(mediaFile.trashedAt)),
      )
      .innerJoin(mediaStream, and(eq(mediaStream.fileId, mediaFile.id), eq(mediaStream.kind, "video")))
      .where(inArray(item.titleId, titleIds))
      .groupBy(item.titleId);
    return new Map(rows.filter((r) => r.k4 || r.hdr || r.dv).map((r) => [r.id, r]));
  }

  async function cardsFor(v: Viewer, rows: TitleRow[]): Promise<Card[]> {
    const ids = rows.map((r) => r.id);
    const series = rows.filter((r) => r.kind === "series").map((r) => r.id);
    const [tx, img, langs, rated, fn, eps, quality] = await Promise.all([
      texts(ids),
      images(ids, ["poster"]),
      // A screen's shared viewer has every title's languages and ratings read already.
      memos.has(v) ? allLangs(v) : langsOf(ids),
      memos.has(v) ? allRatings(v) : ratingsOf(ids),
      fallbackNames(ids),
      countEpisodes && series.length ? countEpisodes(v.profileId ?? null, series) : undefined,
      qualityOf(ids),
    ]);
    return rows.map((t) => {
      const band = eps?.get(t.id)?.eps;
      const q = quality.get(t.id);
      const badges = q ? ([q.k4 && "4k", q.dv ? "dv" : q.hdr && "hdr"].filter(Boolean) as ("4k" | "hdr" | "dv")[]) : [];
      return {
        id: t.id,
        kind: t.kind,
        name: titleText(tx.get(t.id), v, t, fn.get(t.id)).name,
        year: t.year,
        poster: img(t.id, "poster", v, t.originalLanguage),
        ...lang.cardLangs(langs(t.id), v.audioLangs),
        availability: t.available ? "available" : "missing",
        imdbRating: rated(t.id)?.value ?? null,
        ...(band ? { eps: band } : {}),
        ...(badges.length ? { badges } : {}),
      };
    });
  }

  async function visibleTitle(v: Viewer, id: string): Promise<TitleRow> {
    const [t] = await d.select().from(title).where(eq(title.id, id));
    if (!t || !visible(v, t)) throw new Problem(catalogErrors.notFound);
    return t;
  }

  async function visibleItem(v: Viewer, id: string) {
    const [i] = await d.select().from(item).where(eq(item.id, id));
    if (!i) throw new Problem(catalogErrors.notFound);
    return { item: i, title: await visibleTitle(v, i.titleId) };
  }

  /** Visible versions, present before missing, then by height and bitrate. */
  const versionOrder = (a: Version, b: Version) => {
    const h = (x: Version) => Math.max(0, ...x.streams.filter((s) => s.kind === "video").map((s) => s.height ?? 0));
    return (
      (a.missingSince ? 1 : 0) - (b.missingSince ? 1 : 0) || h(b) - h(a) || (b.bitrateKbps ?? 0) - (a.bitrateKbps ?? 0)
    );
  };

  async function copiesOf(v: Viewer, itemId: string, original: string | null): Promise<Copy[]> {
    const libs = new Map((await files.libraries()).map((l) => [l.id, l.language]));
    const versions = (await files.versionsOf([itemId])).filter(
      (x) => v.libraries === null || v.libraries.includes(x.libraryId),
    );
    const groups = new Map<string, { edition: string | null; lang: string | null; versions: Version[] }>();
    for (const x of versions) {
      const audio = x.streams.filter((s) => s.kind === "audio").map((s) => s.language);
      const found = lang.itemLanguages(audio, libs.get(x.libraryId) ?? null).map((l) => l.lang);
      for (const l of found.length ? found : [null]) {
        const k = `${x.edition ?? ""}\u0000${l ?? ""}`;
        const g = groups.get(k) ?? { edition: x.edition, lang: l, versions: [] };
        g.versions.push(x);
        groups.set(k, g);
      }
    }
    const copies = [...groups.values()].map((g) => ({
      id: copyId(itemId, g.edition, g.lang),
      itemId,
      edition: g.edition,
      audioLanguage: g.lang,
      subtitleLanguages: uniq(
        g.versions.flatMap((x) => x.streams.filter((s) => s.kind === "subtitle").flatMap((s) => s.language ?? [])),
      ).sort(),
      versions: g.versions.toSorted(versionOrder),
    }));
    return lang.orderCopies(copies, v.audioLangs, v.chips, original);
  }

  /** Items of one or more titles (`rows` belong to `titles`), each read once for all of them. */
  async function itemsOf(v: Viewer, titles: TitleRow[], rows: (typeof item.$inferSelect)[]): Promise<Item[]> {
    const ids = rows.map((r) => r.id);
    const byTitle = new Map(titles.map((t) => [t.id, t]));
    const [tx, img, versions, langRows, seasons] = await Promise.all([
      texts(ids),
      images(ids, ["still"]),
      files.versionsOf(uniq([...ids, ...rows.flatMap((r) => r.joinedTo ?? [])])),
      ids.length
        ? d
            .select()
            .from(itemLanguage)
            .where(inArray(itemLanguage.itemId, uniq([...ids, ...rows.flatMap((r) => r.joinedTo ?? [])])))
        : [],
      d
        .select({ id: season.id, number: season.number })
        .from(season)
        .where(
          inArray(
            season.titleId,
            titles.map((t) => t.id),
          ),
        ),
    ]);
    return rows.map((r) => {
      const holder = r.joinedTo ?? r.id;
      const text = textOf(tx.get(r.id), v, byTitle.get(r.titleId)?.originalLanguage ?? null);
      return {
        id: r.id,
        kind: r.kind,
        titleId: r.titleId,
        season: seasons.find((s) => s.id === r.seasonId)?.number ?? null,
        number: r.number,
        name: text.name || (r.number !== null ? String(r.number) : ""),
        overview: text.overview,
        airDate: r.airDate,
        runtimeMs: r.runtimeMs,
        still: img(r.id, "still", v, null),
        langs: langRows.filter((x) => x.itemId === holder).map((x) => x.lang),
        joinedTo: r.joinedTo,
        available: versions.some((x) => x.itemId === holder && !x.missingSince),
      };
    });
  }

  function sortRows(
    v: Viewer,
    rows: TitleRow[],
    sort: TitleQuery["sort"],
    names: Map<string, string>,
    ratings: Map<string, number>,
    showOffset = 0,
  ) {
    if (sort === "rating") {
      const score = (t: TitleRow) => (ratings.get(t.id) ?? -1) - (t.kind === "series" ? showOffset : 0);
      return rows.toSorted((a, b) => score(b) - score(a) || a.id.localeCompare(b.id));
    }
    if (sort === "year") return rows.toSorted((a, b) => (b.year ?? -1) - (a.year ?? -1) || a.id.localeCompare(b.id));
    if (sort === "name") {
      const c = new Intl.Collator(v.textLangs[0] ?? "en", { sensitivity: "base", numeric: true });
      return rows.toSorted(
        (a, b) => c.compare(names.get(a.id) ?? "", names.get(b.id) ?? "") || a.id.localeCompare(b.id),
      );
    }
    return rows.toSorted((a, b) => b.addedAt.getTime() - a.addedAt.getTime() || b.id.localeCompare(a.id));
  }

  // One screen's reads (`shared`): a viewer made by it reads the titles, their languages and ratings once for all
  // the calls of that screen; any other viewer reads them anew each call.
  const memos = new WeakMap<Viewer, Map<string, Promise<unknown>>>();
  function once<T>(v: Viewer, key: string, read: () => Promise<T>): Promise<T> {
    const m = memos.get(v);
    if (!m) return read();
    const had = m.get(key) as Promise<T> | undefined;
    if (had) return had;
    // A drizzle query is a lazy thenable that runs again on every await: settle it once here.
    const p = Promise.resolve(read());
    m.set(key, p);
    return p;
  }
  const allTitles = (v: Viewer, kind?: TitleRow["kind"]) =>
    once(v, `titles:${kind ?? ""}`, () =>
      d
        .select()
        .from(title)
        .where(kind ? eq(title.kind, kind) : undefined),
    );
  const allLangs = (v: Viewer, kind?: TitleRow["kind"]) =>
    once(v, `langs:${kind ?? ""}`, async () => langsOf((await allTitles(v, kind)).map((t) => t.id)));
  const allRatings = (v: Viewer, kind?: TitleRow["kind"]) =>
    once(v, `ratings:${kind ?? ""}`, async () => ratingsOf((await allTitles(v, kind)).map((t) => t.id)));

  /** The visible titles a browse or smart-list query matches, sorted. */
  async function matching(
    v: Viewer,
    q: Omit<TitleQuery, "cursor" | "limit">,
    /** Filled with what it sorted by, by title, when that is the name. */
    names = new Map<string, string>(),
  ): Promise<TitleRow[]> {
    // ponytail: filters and sorts the visible titles in memory (household libraries: a few thousand titles);
    // move to SQL with keyset cursors if a library grows past ~20k titles.
    let rows = (await allTitles(v, q.kind)).filter(
      (t) => visible(v, t) && (t.available || q.missing) && !q.exclude?.has(t.id) && (!q.only || q.only.has(t.id)),
    );
    if (q.picture?.length) {
      const quality = await qualityOf(rows.map((t) => t.id));
      const keys = q.picture.map((p) => (p === "4k" ? "k4" : p) as "k4" | "hdr" | "dv");
      rows = rows.filter((t) => keys.every((k) => quality.get(t.id)?.[k]));
    }
    const ranges = q.yearRanges;
    if (ranges?.length)
      rows = rows.filter((t) => {
        const y = t.year;
        return y !== null && ranges.some(([from, to]) => y >= from && y <= to);
      });
    if (q.library) rows = rows.filter((t) => t.libraries.includes(q.library ?? ""));
    if (q.genre) rows = rows.filter((t) => t.genreIds.includes(Number(q.genre)));
    const genres = q.genres?.map(Number);
    if (genres?.length) rows = rows.filter((t) => t.genreIds.some((g) => genres.includes(g)));
    const { yearFrom, yearTo, addedSince } = q;
    if (yearFrom !== undefined) rows = rows.filter((t) => t.year !== null && t.year >= yearFrom);
    if (yearTo !== undefined) rows = rows.filter((t) => t.year !== null && t.year <= yearTo);
    if (addedSince) rows = rows.filter((t) => t.addedAt >= addedSince);
    if (q.langs.length) {
      const langs = await allLangs(v, q.kind);
      rows = rows.filter((t) => {
        const l = langs(t.id);
        return l.length === 0 || l.some((x) => q.langs.includes(x));
      });
    }
    const ratings = new Map<string, number>();
    if (q.minRating !== undefined || q.sort === "rating") {
      const r = await allRatings(v, q.kind);
      for (const t of rows) {
        const x = r(t.id);
        if (x) ratings.set(t.id, x.value);
      }
    }
    const min = q.minRating;
    if (min !== undefined) rows = rows.filter((t) => (ratings.get(t.id) ?? -1) >= min);
    if (q.sort === "name") {
      const ids = rows.map((t) => t.id);
      const [tx, fn] = await Promise.all([texts(ids), fallbackNames(ids)]);
      for (const t of rows) names.set(t.id, titleText(tx.get(t.id), v, t, fn.get(t.id)).sortName);
    }
    const sorted = sortRows(v, rows, q.sort, names, ratings, q.showOffset);
    if (!q.artFirst || !sorted.length) return sorted;
    const ids = sorted.map((t) => t.id);
    const posters = await d
      .selectDistinct({ owner: image.owner })
      .from(image)
      .where(and(eq(image.kind, "poster"), inArray(image.owner, ids)));
    const art = new Set(posters.map((r) => r.owner));
    return sorted.filter((t) => art.has(t.id)).concat(sorted.filter((t) => !art.has(t.id)));
  }

  const people = createPeople({
    db,
    tmdb,
    now,
    log: deps.log,
    notFound: () => new Problem(catalogErrors.notFound),
    visible,
    cardsOf: (v, ids) => handle.cardsOf(v, ids),
    photos: async (v, owners) => {
      const img = await images(owners, ["profile"]);
      return (owner) => img(owner, "profile", v, null);
    },
    poster: (v, path) => imageOut(path ? { path, width: 1000, height: 1500 } : null, "poster", v),
    photo: (v, path) => imageOut(path ? { path, width: 1000, height: 1500 } : null, "profile", v),
    setPhoto: async (pe, path) => {
      if (path) await d.transaction((tx) => setImages(tx, pe, "profile", oneImage(path, 1000, 1500)));
    },
    names: async (v, owners) => {
      const tx = await texts(owners);
      return new Map(owners.map((o) => [o, textOf(tx.get(o), v, null).name]));
    },
  });

  const handle: CatalogCore = {
    tmdb,
    imageBase,
    person: people.person,
    peopleOf: people.seen,
    people: people.search,
    related: people.related,
    languages,

    async viewer(me: Me, device: Viewer["device"] = "web"): Promise<Viewer> {
      const p = await deps.profiles.active(me);
      const audio = p.audioLanguages.flatMap((l) => lang.baseCode(l) ?? []);
      return {
        personId: me.person.id,
        profileId: p.id,
        libraries: me.libraries,
        kidsMaxAge: me.profile?.kidsMaxAge ?? p.kidsMaxAge ?? null,
        textLangs: lang.textLanguages(me.person.language, p.audioLanguages),
        audioLangs: audio,
        chips: p.chips.length ? p.chips : audio,
        country: lang.ratingCountry(me.person.language),
        device,
        admin: me.role === "admin",
      };
    },

    async cards(v, q) {
      const names = new Map<string, string>();
      const sorted = await matching(v, q, names);
      const offset = Math.max(0, Number(q.cursor) || 0);
      const page = sorted.slice(offset, offset + q.limit);
      return {
        items: await cardsFor(v, page),
        nextCursor: offset + q.limit < sorted.length ? String(offset + q.limit) : null,
        ...(q.sort === "name" ? { letters: letterStarts(sorted.map((t) => names.get(t.id) ?? "")) } : {}),
      };
    },

    titleIds: async (v, q) => (await matching(v, q)).map((t) => t.id),

    async recent(v, langs, limit) {
      const rows = (await matching(v, { langs, sort: "added" })).slice(0, limit);
      const cards = await cardsFor(v, rows);
      return cards.map((c, i) => ({ ...c, addedAt: rows[i]?.addedAt.toISOString() ?? "" }));
    },

    async backdrops(v, titleIds) {
      const rows = titleIds.length
        ? (
            await d
              .select()
              .from(title)
              .where(inArray(title.id, uniq(titleIds)))
          ).filter((t) => visible(v, t))
        : [];
      const img = await images(
        rows.map((t) => t.id),
        ["backdrop"],
      );
      return new Map(
        rows.flatMap((t) => {
          const b = img(t.id, "backdrop", v, t.originalLanguage);
          return b ? [[t.id, b] as const] : [];
        }),
      );
    },

    async cardsOf(v, titleIds, opts = {}) {
      if (!titleIds.length) return [];
      const rows = (
        await d
          .select()
          .from(title)
          .where(and(inArray(title.id, titleIds), opts.missing ? undefined : eq(title.available, true)))
      ).filter((t) => visible(v, t));
      const byId = new Map(rows.map((r) => [r.id, r]));
      return cardsFor(
        v,
        titleIds.flatMap((id) => byId.get(id) ?? []),
      );
    },

    async title(v, id, all = false) {
      const [t] = await d.select().from(title).where(eq(title.id, id));
      if (!t || !visible(v, t)) return undefined;
      const seasons = await d.select().from(season).where(eq(season.titleId, id)).orderBy(asc(season.number));
      const credits = await d
        .select({ id: personV.id, name: personV.name, character: credit.character, order: credit.order })
        .from(credit)
        .innerJoin(personV, eq(personV.id, credit.personId))
        .where(and(eq(credit.titleId, id), eq(credit.role, "cast")))
        .orderBy(asc(credit.order))
        .limit(CAST);
      const crew = await d
        .select({ id: personV.id, name: personV.name, role: credit.role })
        .from(credit)
        .innerJoin(personV, eq(personV.id, credit.personId))
        .where(and(eq(credit.titleId, id), sql`${credit.role} <> 'cast'`))
        .orderBy(asc(credit.order))
        .limit(CAST);
      const owners = [id, ...seasons.map((s) => s.id), ...credits.map((c) => c.id), ...crew.map((c) => c.id)];
      const [tx, fn, img, ext, langs, items, genres, rated] = await Promise.all([
        texts(owners),
        fallbackNames([id]),
        images(owners),
        d.select().from(externalId).where(eq(externalId.owner, id)),
        langsOf([id]),
        d.select().from(item).where(eq(item.titleId, id)),
        t.genreIds.length ? d.select().from(genre).where(inArray(genre.id, t.genreIds)) : [],
        ratingsOf([id]),
      ]);
      const text = titleText(tx.get(id), v, t, fn.get(id));
      const itemLangs = items.length
        ? await d
            .select()
            .from(itemLanguage)
            .where(
              inArray(
                itemLanguage.itemId,
                items.map((i) => i.id),
              ),
            )
        : [];
      const present = new Set(
        (await files.versionsOf(items.map((i) => i.id))).filter((x) => !x.missingSince).flatMap((x) => x.itemId ?? []),
      );
      const movieItem = items.find((i) => i.kind === "movie");
      const tmdbRef = ext.find((e) => e.source === "tmdb")?.value.split(":")[1];
      return {
        id,
        kind: t.kind,
        name: text.name,
        originalName: t.originalName,
        textLanguage: text.lang,
        originalLanguage: t.originalLanguage,
        year: t.year,
        overview: text.overview,
        tagline: text.tagline,
        genres: genres.map((g) => v.textLangs.map((l) => g.names[l]).find(Boolean) ?? g.names.en ?? ""),
        certification: t.ratings[v.country] ?? null,
        runtimeMs: movieItem?.runtimeMs ?? null,
        poster: img(id, "poster", v, t.originalLanguage),
        backdrop: img(id, "backdrop", v, t.originalLanguage),
        logo: img(id, "logo", v, t.originalLanguage),
        langs: uniq([...v.audioLangs.filter((l) => langs(id).includes(l)), ...langs(id).sort()]),
        externalIds: {
          tmdb: tmdbRef ? Number(tmdbRef) : null,
          imdb: ext.find((e) => e.source === "imdb")?.value ?? null,
          tvdb: Number(ext.find((e) => e.source === "tvdb")?.value) || null,
        },
        matched: !!tmdbRef,
        seasons:
          t.kind === "series"
            ? seasons.flatMap((s) => {
                const its = items.filter((i) => i.seasonId === s.id && !i.joinedTo);
                // A season whose files are all missing drops while the title is browsable (spec.md "Missing").
                if (!all && t.available && !its.some((i) => present.has(i.id)) && its.some((i) => !i.virtual))
                  return [];
                const st = textOf(tx.get(s.id), v, t.originalLanguage);
                return {
                  id: s.id,
                  number: s.number,
                  name: st.name || (s.number === 0 ? "Specials" : String(s.number)),
                  poster: img(s.id, "poster", v, t.originalLanguage),
                  episodes: its.filter((i) => present.has(i.id)).length,
                  totalEpisodes: s.episodeCount,
                  airDate: s.airDate,
                  langs: uniq(itemLangs.filter((l) => its.some((i) => i.id === l.itemId)).map((l) => l.lang)).sort(),
                };
              })
            : [],
        cast: credits.map((c) => ({
          id: c.id,
          name: c.name,
          character: c.character,
          photo: img(c.id, "profile", v, null),
        })),
        crew: JOB_ORDER.flatMap((job) =>
          crew
            .filter((c) => c.role === job)
            .map((c) => ({ id: c.id, name: c.name, job, photo: img(c.id, "profile", v, null) })),
        ),
        imdbRating: rated(id),
        addedAt: t.addedAt.toISOString(),
      } satisfies Title;
    },

    async seasonItems(v, titleId, n, all = false) {
      const t = await visibleTitle(v, titleId);
      const [s] = await d
        .select()
        .from(season)
        .where(and(eq(season.titleId, titleId), eq(season.number, n)));
      if (!s) return [];
      const rows = await d.select().from(item).where(eq(item.seasonId, s.id)).orderBy(asc(item.number), asc(item.id));
      const items = await itemsOf(v, [t], rows);
      // An episode whose files are all missing drops while the title is browsable; TMDB's virtual ones stay greyed.
      return all || !t.available ? items : items.filter((it, i) => it.available || rows[i]?.virtual);
    },

    async copies(v, itemId) {
      const { title: t } = await visibleItem(v, itemId);
      return copiesOf(v, itemId, t.originalLanguage);
    },

    async items(v, ids) {
      if (!ids.length) return [];
      const rows = await d
        .select()
        .from(item)
        .where(inArray(item.id, uniq(ids)));
      const titles = (
        await d
          .select()
          .from(title)
          .where(inArray(title.id, uniq(rows.map((r) => r.titleId))))
      ).filter((t) => visible(v, t));
      const tids = titles.map((t) => t.id);
      const [tx, img, fn] = await Promise.all([texts(tids), images(tids, ["poster"]), fallbackNames(tids)]);
      const out = new Map<string, { item: Item; titleName: string; poster: Image | null }>();
      // One read of the items' details for every title: Continue watching asks for 40 items of as many titles.
      const items = await itemsOf(
        v,
        titles,
        rows.filter((r) => tids.includes(r.titleId)),
      );
      for (const t of titles) {
        const text = titleText(tx.get(t.id), v, t, fn.get(t.id));
        const poster = img(t.id, "poster", v, t.originalLanguage);
        // A film's item is the film: its overview is the title's, so Continue watching needs no title screen.
        for (const i of items.filter((x) => x.titleId === t.id))
          out.set(i.id, {
            item: i.kind === "movie" && !i.overview ? { ...i, overview: text.overview } : i,
            titleName: text.name,
            poster,
          });
      }
      return ids.flatMap((id) => out.get(id) ?? []);
    },

    async version(v, fileId) {
      const x = await files.version(fileId);
      if (!x?.itemId || (v.libraries !== null && !v.libraries.includes(x.libraryId))) return undefined;
      try {
        await visibleItem(v, x.itemId);
      } catch {
        return undefined;
      }
      return x;
    },

    shared: (v) => {
      const s = { ...v };
      memos.set(s, new Map());
      return s;
    },

    async chips(v) {
      const rows = (await allTitles(v)).filter((t) => visible(v, t) && t.available);
      const langs = await allLangs(v);
      const counts: Record<string, number> = {};
      for (const t of rows) for (const l of langs(t.id)) counts[l] = (counts[l] ?? 0) + 1;
      const content = uniq(
        (await files.libraries())
          .filter((l) => v.libraries === null || v.libraries.includes(l.id))
          .flatMap((l) => lang.baseCode(l.language) ?? []),
      );
      const offered = lang.chips(counts, rows.length, content);
      const selected = v.chips.filter((c) => offered.includes(c));
      return { langs: offered, selected: selected.length ? selected : offered };
    },

    async genres(v, q = {}) {
      const rows = await matching(v, { kind: q.kind, langs: q.langs ?? [], sort: "added" });
      const used = uniq(rows.flatMap((t) => t.genreIds));
      const names = used.length ? await d.select().from(genre).where(inArray(genre.id, used)) : [];
      return names
        .map((g) => {
          const titleIds = rows.filter((t) => t.genreIds.includes(g.id)).map((t) => t.id);
          return {
            id: String(g.id),
            name: v.textLangs.map((l) => g.names[l]).find(Boolean) ?? g.names.en ?? "",
            titles: titleIds.length,
            titleIds,
          };
        })
        .filter((g) => g.name)
        .sort((a, b) => a.name.localeCompare(b.name));
    },

    async collections(v) {
      const entries = await d
        .select({ id: collectionEntry.collectionId, titleId: collectionEntry.titleId, order: collectionEntry.order })
        .from(collectionEntry)
        .innerJoin(title, eq(title.id, collectionEntry.titleId))
        .orderBy(asc(collectionEntry.position), asc(collectionEntry.order), asc(collectionEntry.titleId));
      const rows = entries.length
        ? (
            await d
              .select()
              .from(title)
              .where(and(inArray(title.id, uniq(entries.map((e) => e.titleId))), eq(title.available, true)))
          ).filter((t) => visible(v, t))
        : [];
      const seen = new Set(rows.map((t) => t.id));
      const by = new Map<string, string[]>();
      for (const e of entries) if (seen.has(e.titleId)) by.set(e.id, [...(by.get(e.id) ?? []), e.titleId]);
      const kept = [...by].filter(([, ids]) => ids.length >= 2);
      const tx = await texts(kept.map(([id]) => id));
      return kept
        .map(([id, titleIds]) => ({ id, name: textOf(tx.get(id), v, null).name, titleIds }))
        .filter((c) => c.name)
        .sort((a, b) => b.titleIds.length - a.titleIds.length || a.name.localeCompare(b.name));
    },

    async movieCopies(v, titleId) {
      const t = await visibleTitle(v, titleId);
      if (t.kind !== "movie") return [];
      const [it] = await d
        .select({ id: item.id })
        .from(item)
        .where(and(eq(item.titleId, titleId), eq(item.kind, "movie")))
        .limit(1);
      return it ? copiesOf(v, it.id, t.originalLanguage) : [];
    },

    async coverage(v, titleId) {
      const t = await visibleTitle(v, titleId);
      const items = await d
        .select({ joinedTo: item.joinedTo, kind: item.kind, season: season.number })
        .from(item)
        .leftJoin(season, eq(season.id, item.seasonId))
        .where(and(eq(item.titleId, titleId), isNull(item.virtual)));
      const of = t.kind === "movie" ? 1 : items.filter(counted).length;
      const rows = await d.select().from(titleLanguage).where(eq(titleLanguage.titleId, titleId));
      const out = rows.map((r) => ({ lang: r.lang, items: Math.min(r.items, of), of }));
      for (const l of uniq([...v.audioLangs, ...v.chips]))
        if (!out.some((o) => o.lang === l)) out.push({ lang: l, items: 0, of });
      const order = (l: string) => {
        const i = v.audioLangs.indexOf(l);
        return i < 0 ? v.audioLangs.length : i;
      };
      return out.sort((a, b) => order(a.lang) - order(b.lang) || a.lang.localeCompare(b.lang));
    },

    place,
    relanguage,

    async refresh(titleId) {
      const [t] = await d.select({ id: title.id }).from(title).where(eq(title.id, titleId));
      if (!t) throw new Problem(catalogErrors.notFound);
      return d.transaction((tx) => enqueueRefresh(tx, titleId));
    },

    refreshLate,

    async placeEpisode(tx, file, titleId, s, number) {
      const se = await seasonRow(tx, titleId, s);
      const target = await episodeItem(tx, titleId, se, s, number, null);
      await upsertItem(tx, { id: target, titleId, seasonId: se, kind: "episode", number });
      await files.setItem(tx, file.id, target, file.edition);
      return target;
    },

    async setMatch(tx, titleId, ref, lock = true) {
      const other = await titleByTmdb(tx, ref.kind, ref.id);
      if (other && other !== titleId) {
        const items = await tx.select().from(item).where(eq(item.titleId, titleId));
        const seasons = await tx.select().from(season).where(eq(season.titleId, titleId));
        for (const x of await files.versionsOf(items.map((i) => i.id))) {
          const it = items.find((i) => i.id === x.itemId);
          let target: string;
          if (it?.kind === "episode" && it.number !== null) {
            const s = seasons.find((y) => y.id === it.seasonId)?.number ?? 1;
            const se = await seasonRow(tx, other, s);
            target = await episodeItem(tx, other, se, s, it.number, null);
            await upsertItem(tx, { id: target, titleId: other, seasonId: se, kind: "episode", number: it.number });
          } else {
            const [have] = await tx
              .select({ id: item.id })
              .from(item)
              .where(and(eq(item.titleId, other), eq(item.kind, "movie")))
              .limit(1);
            target = have?.id ?? (await files.mint(tx, "it", [keys.tmdb(ref.kind, ref.id)]));
            await upsertItem(tx, { id: target, titleId: other, kind: it?.kind === "extra" ? "extra" : "movie" });
          }
          await files.setItem(tx, x.id, target, x.edition);
        }
        // What people watched and listed goes along, also for an item without a file now (a joined or missing episode).
        const used = await withState(
          tx,
          items.map((i) => i.id),
        );
        for (const it of items) {
          if (!used.has(it.id) || it.kind === "extra") continue;
          if (it.kind === "movie") {
            const [film] = await tx
              .select({ id: item.id })
              .from(item)
              .where(and(eq(item.titleId, other), eq(item.kind, "movie")))
              .limit(1);
            await moveItemState(tx, it.id, film?.id ?? (await files.mint(tx, "it", [keys.tmdb(ref.kind, ref.id)])));
          } else if (it.number !== null) {
            const s = seasons.find((y) => y.id === it.seasonId)?.number ?? 1;
            const se = await files.mint(tx, "se", [keys.season(other, s)]);
            await moveItemState(tx, it.id, await episodeItem(tx, other, se, s, it.number, null));
          }
        }
        await moveTitleState(tx, titleId, other, `tmdb:${tmdbValue(ref.kind, ref.id)}`);
        // A collection made by hand keeps its place for the film; TMDB's own follow the surviving title's refresh.
        const byHand = await tx
          .select()
          .from(collectionEntry)
          .where(and(eq(collectionEntry.titleId, titleId), isNotNull(collectionEntry.position)));
        if (byHand.length)
          await tx
            .insert(collectionEntry)
            .values(byHand.map((e) => ({ ...e, titleId: other })))
            .onConflictDoNothing();
        const fileAliases = await tx
          .select()
          .from(alias)
          .where(and(eq(alias.titleId, titleId), eq(alias.kind, "file")));
        if (fileAliases.length)
          await tx
            .insert(alias)
            .values(fileAliases.map((a) => ({ ...a, titleId: other })))
            .onConflictDoNothing();
        await tx.delete(title).where(eq(title.id, titleId));
        await events.emit(tx, { type: "title.removed", subject: titleId, audience: "everyone" });
        if (lock) await tx.update(title).set({ matchLocked: at() }).where(eq(title.id, other));
        await enqueueRefresh(tx, other);
        return other;
      }
      await tx.delete(externalId).where(eq(externalId.owner, titleId));
      await tx.insert(externalId).values({ owner: titleId, source: "tmdb", value: tmdbValue(ref.kind, ref.id) });
      // Episodes keep their files; the next refresh gives them the new show's episodes (writeEpisode, "free").
      const items = await tx.select({ id: item.id, virtual: item.virtual }).from(item).where(eq(item.titleId, titleId));
      if (items.length) {
        await tx.delete(externalId).where(
          inArray(
            externalId.owner,
            items.map((i) => i.id),
          ),
        );
        await tx.delete(item).where(and(eq(item.titleId, titleId), sql`${item.virtual} is not null`));
      }
      await tx
        .update(title)
        .set({ ...(lock ? { matchLocked: at() } : {}), refreshedAt: null })
        .where(eq(title.id, titleId));
      await enqueueRefresh(tx, titleId);
      return titleId;
    },

    async editText(tx, titleId, e) {
      const [t] = await tx.select({ id: title.id }).from(title).where(eq(title.id, titleId));
      if (!t) throw new Problem(catalogErrors.notFound);
      const fields = (["name", "sortName", "overview", "tagline"] as const).filter((f) => e[f] !== undefined);
      const [row] = await tx
        .select({ locked: textI18n.locked })
        .from(textI18n)
        .where(and(eq(textI18n.owner, titleId), eq(textI18n.lang, e.language)));
      const locked = uniq([...(row?.locked ?? []), ...fields]).filter((f) => !e.unlock?.includes(f));
      const set = Object.fromEntries(fields.map((f) => [f, blank(e[f])]));
      await tx
        .insert(textI18n)
        .values({ owner: titleId, lang: e.language, ...set, locked, checked: at() })
        .onConflictDoUpdate({ target: [textI18n.owner, textI18n.lang], set: { ...set, locked } });
      return fields;
    },

    async imageFile(key) {
      if (!IMAGE_KEY.test(key)) return null;
      const file = join(deps.dataDir, "images", key);
      if (existsSync(file)) return file;
      const res = await doFetch(new Request(`${imageBase}/${key}`)).catch(() => null);
      if (!res?.ok) return null;
      await mkdir(dirname(file), { recursive: true });
      await Bun.write(file, await res.arrayBuffer());
      return file;
    },

    signImagesWith(fn) {
      sign = fn;
    },

    countEpisodesWith(fn) {
      countEpisodes = fn;
    },

    refreshNow,
    newLanguages,
    daily,
  };
  return handle;
}
