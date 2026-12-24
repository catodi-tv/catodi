// People and "Mehr wie das" (spec.md "People", "Related"): a person over the library's credits plus TMDB's details
// and combined credits (cached on the person row), people search, and titles like one from the library.
import { normaliseName } from "@catodi/ids";
import { type Logger, Problem } from "@catodi/kernel";
import type { Db } from "@catodi/kernel/db";
import { and, asc, eq, inArray, like, sql } from "drizzle-orm";
import { dayCache } from "./daycache.ts";
import type { Card, Image, Person, Viewer } from "./index.ts";
import { collectionEntry, credit, externalId, genre, type PersonDetails, personV, title } from "./schema.ts";
import { type Tmdb, type TmdbPerson, tmdbErrors } from "./tmdb.ts";

type Job = "director" | "writer" | "creator";
type TitleRow = typeof title.$inferSelect;
type Why = { kind: "collection" | "cast" | "director" | "creator" | "genre"; name: string };
type Role = { character: string | null; jobs: Job[]; episodes: number | null };

const STALE_MS = 14 * 24 * 3600_000;
const OTHER = 50;
/** Cast billed this high (0-based) counts as starring when people are ranked by fame. */
const BILLED = 5;
const RELATED = 20;

/** Spaces and punctuation dropped, accents folded, lower case: "Di Caprio" and "DiCaprio" are both "dicaprio". */
const compact = (s: string) => normaliseName(s).replaceAll(" ", "");

/**
 * How far into the name the query reaches when it starts a name word, spaces and punctuation ignored ("di caprio" in
 * "Leonardo DiCaprio"): 0 not at all, 1 within an earlier word ("tom" in "Tom Hanks"), 2 into the last word ("hanks",
 * "tom hanks", "brad pit"): the query names the person.
 */
export function nameReach(name: string, q: string): 0 | 1 | 2 {
  const cq = compact(q);
  const words = normaliseName(name).split(" ");
  const last = words.at(-1)?.length ?? 0;
  let reach: 0 | 1 | 2 = 0;
  for (let i = 0; i < words.length && cq; i++) {
    const rest = words.slice(i).join("");
    if (rest.startsWith(cq)) reach = cq.length > rest.length - last ? 2 : 1;
    if (reach === 2) break;
  }
  return reach;
}
/** TMDB crew jobs Catodi shows, by our word; TMDB's `job` strings stay in this file. */
export const CREW_JOBS: Record<string, "director" | "writer"> = {
  Director: "director",
  Screenplay: "writer",
  Writer: "writer",
};
export const JOB_ORDER: Job[] = ["director", "creator", "writer"];
const JOBS: Record<string, Job> = { ...CREW_JOBS, Creator: "creator" };
const DEPARTMENT: Record<string, "acting" | "directing" | "writing"> = {
  Acting: "acting",
  Directing: "directing",
  Writing: "writing",
};

export type PeopleDeps = {
  db: Db;
  tmdb: Tmdb | null;
  now: () => number;
  log?: Logger;
  notFound: () => Problem;
  visible: (v: Viewer, t: Pick<TitleRow, "libraries" | "ratings">) => boolean;
  cardsOf: (v: Viewer, titleIds: string[]) => Promise<Card[]>;
  /** A person's photo for the viewer (the catalogue's image table, kind `profile`). */
  photos: (v: Viewer, owners: string[]) => Promise<(owner: string) => Image | null>;
  /** A TMDB poster path as a signed, sized poster. */
  poster: (v: Viewer, path: string | null) => Image | null;
  /** A TMDB photo path likewise. */
  photo: (v: Viewer, path: string | null) => Image | null;
  /** Writes a person's TMDB photo into the image table. */
  setPhoto: (personId: string, path: string | null) => Promise<void>;
  /** A collection's name for the viewer. */
  names: (v: Viewer, owners: string[]) => Promise<Map<string, string>>;
};

const yearOf = (d: string | null | undefined) => (d && /^\d{4}/.test(d) ? Number(d.slice(0, 4)) : null);
const blank = (s: string | null | undefined) => (s?.trim() ? s.trim() : null);

type Credit = PersonDetails["credits"][number];
/** Cast as themselves ("Self", "Himself - Guest"): talk shows and documentaries, never offered to request. */
const SELF = /^(self|himself|herself|themselves|guest)\b/i;
/** A series with this person as cast in two episodes at most: a guest role, offered after the rest. */
const guest = (c: Credit) => c.kind === "tv" && c.jobs.length === 0 && (c.episodes ?? 0) <= 2;
/** "Not in the library": no appearances as themselves; guest roles last, then by fame. */
export const otherCredits = (credits: Credit[]) =>
  credits
    .filter((c) => c.jobs.length > 0 || !SELF.test(c.character ?? ""))
    .toSorted(
      (a, b) => Number(guest(a)) - Number(guest(b)) || b.popularity - a.popularity || a.name.localeCompare(b.name),
    );

/** TMDB's person payload as the cached details: cast and crew merged per title. */
export function personDetails(p: TmdbPerson): PersonDetails {
  const by = new Map<string, PersonDetails["credits"][number]>();
  const cc = p.combined_credits ?? { cast: [], crew: [] };
  for (const c of [...cc.cast, ...cc.crew]) {
    if (c.adult || (c.media_type !== "movie" && c.media_type !== "tv")) continue;
    const job = c.job ? JOBS[c.job] : undefined;
    if (c.job && !job) continue;
    const k = `${c.media_type}:${c.id}`;
    const have = by.get(k) ?? {
      kind: c.media_type,
      tmdb: c.id,
      name: c.title ?? c.name ?? c.original_title ?? c.original_name ?? "",
      year: yearOf(c.release_date ?? c.first_air_date),
      poster: c.poster_path ?? null,
      character: null,
      jobs: [],
      episodes: null,
      popularity: c.popularity ?? 0,
    };
    if (!c.job) {
      have.character ??= blank(c.character);
      have.episodes = c.episode_count || have.episodes;
    } else if (job && !have.jobs.includes(job)) have.jobs.push(job);
    by.set(k, have);
  }
  const bio: Record<string, string> = {};
  for (const t of p.translations?.translations ?? []) {
    const b = blank(t.data.biography);
    if (b && !bio[t.iso_639_1]) bio[t.iso_639_1] = b;
  }
  const main = blank(p.biography);
  if (main && !bio.en) bio.en = main;
  return {
    birthday: p.birthday || null,
    deathday: p.deathday || null,
    place: blank(p.place_of_birth),
    department: p.known_for_department || null,
    bio,
    credits: [...by.values()].filter((c) => c.name),
  };
}

export function createPeople(deps: PeopleDeps) {
  const d = deps.db.db;

  /** TMDB value (`movie:603`) → title ID, for every title the catalogue has. */
  async function titlesByTmdb(values: string[]) {
    const rows = values.length
      ? await d
          .select({ owner: externalId.owner, value: externalId.value })
          .from(externalId)
          .where(and(eq(externalId.source, "tmdb"), inArray(externalId.value, values), like(externalId.owner, "ti_%")))
      : [];
    return new Map(rows.map((r) => [r.value, r.owner]));
  }

  /** The cached details, fetched again when missing or older than 14 days; a TMDB failure keeps the old ones. */
  async function details(row: typeof personV.$inferSelect): Promise<PersonDetails | null> {
    const fresh = row.fetchedAt && row.fetchedAt.getTime() > deps.now() - STALE_MS;
    if (fresh || !row.tmdb || !deps.tmdb) return row.details;
    try {
      const p = await deps.tmdb.person(row.tmdb);
      if (!p) return row.details;
      const x = personDetails(p);
      await d
        .update(personV)
        .set({ details: x, fetchedAt: new Date(deps.now()) })
        .where(eq(personV.id, row.id));
      await deps.setPhoto(row.id, p.profile_path);
      return x;
    } catch (e) {
      deps.log?.("warn", `catalog.person-fetch: ${row.id}: ${e instanceof Error ? e.message : String(e)}`);
      return row.details;
    }
  }

  /** The people the library lacks: nothing of them is stored. */
  const outsiders = dayCache<TmdbPerson | null>(200, deps.now);

  /** The people of these TMDB numbers credited in a title the viewer sees: number → `pe_…`. */
  async function seen(v: Viewer, tmdb: number[]): Promise<Map<number, string>> {
    if (!tmdb.length) return new Map();
    const rows = await d
      .select({ id: personV.id, tmdb: personV.tmdb, libraries: title.libraries, ratings: title.ratings })
      .from(personV)
      .innerJoin(credit, eq(credit.personId, personV.id))
      .innerJoin(title, eq(title.id, credit.titleId))
      .where(and(inArray(personV.tmdb, tmdb), eq(title.available, true)));
    return new Map(rows.flatMap((r) => (r.tmdb && deps.visible(v, r) ? [[r.tmdb, r.id] as const] : [])));
  }

  /** `tmdb-<n>`: the library's person when the viewer sees one, else TMDB's record alone (never on a kids profile). */
  async function outsider(v: Viewer, id: string, n: number): Promise<Person> {
    const own = (await seen(v, [n])).get(n);
    if (own) return { ...(await person(v, own)), id };
    if (v.kidsMaxAge !== null) throw deps.notFound();
    const { tmdb } = deps;
    if (!tmdb) throw new Problem(tmdbErrors.unavailable);
    const p = await outsiders(String(n), () => tmdb.person(n));
    if (!p) throw deps.notFound();
    return page(v, { id, name: p.name, tmdb: n, photo: deps.photo(v, p.profile_path) }, personDetails(p), []);
  }

  async function person(v: Viewer, id: string): Promise<Person> {
    const n = /^tmdb-(\d+)$/.exec(id)?.[1];
    if (n) return outsider(v, id, Number(n));
    const [row] = await d.select().from(personV).where(eq(personV.id, id));
    if (!row) throw deps.notFound();
    const ours = await d
      .select({ titleId: credit.titleId, role: credit.role, character: credit.character, t: title })
      .from(credit)
      .innerJoin(title, eq(title.id, credit.titleId))
      .where(eq(credit.personId, id));
    // Someone the viewer sees no title of does not exist for them (a kids profile, other libraries).
    if (!ours.some((c) => c.t.available && deps.visible(v, c.t))) throw deps.notFound();
    const x = await details(row);
    const photo = await deps.photos(v, [id]);
    return page(v, { id, name: row.name, tmdb: row.tmdb, photo: photo(id) }, x, ours);
  }

  /** The page from the details TMDB gave and the library's own credits. */
  async function page(
    v: Viewer,
    who: Pick<Person, "id" | "name" | "tmdb" | "photo">,
    x: PersonDetails | null,
    ours: Pick<typeof credit.$inferSelect, "titleId" | "role" | "character">[],
  ): Promise<Person> {
    const roles = new Map<string, Role>();
    const role = (ti: string) => {
      const r = roles.get(ti) ?? { character: null, jobs: [], episodes: null };
      roles.set(ti, r);
      return r;
    };
    for (const c of ours) {
      const r = role(c.titleId);
      if (c.role === "cast") r.character ??= c.character;
      else if (!r.jobs.includes(c.role as Job)) r.jobs.push(c.role as Job);
    }
    const known = await titlesByTmdb((x?.credits ?? []).map((c) => `${c.kind}:${c.tmdb}`));
    const outside: PersonDetails["credits"] = [];
    for (const c of x?.credits ?? []) {
      const ti = known.get(`${c.kind}:${c.tmdb}`);
      if (!ti) {
        outside.push(c);
        continue;
      }
      const r = role(ti);
      r.character ??= c.character;
      r.episodes ??= c.episodes;
      for (const j of c.jobs) if (!r.jobs.includes(j)) r.jobs.push(j);
    }
    const cards = (await deps.cardsOf(v, [...roles.keys()])).toSorted(
      (a, b) => (b.year ?? 0) - (a.year ?? 0) || a.name.localeCompare(b.name),
    );
    const bioLang = v.textLangs.find((l) => x?.bio[l]) ?? (x?.bio.en ? "en" : Object.keys(x?.bio ?? {})[0]) ?? null;
    return {
      ...who,
      department: x?.department ? (DEPARTMENT[x.department] ?? ("other" as const)) : null,
      birthday: x?.birthday ?? null,
      deathday: x?.deathday ?? null,
      birthplace: x?.place ?? null,
      bio: bioLang ? (x?.bio[bioLang] ?? null) : null,
      bioLanguage: bioLang,
      credits: x ? x.credits.length : cards.length,
      inLibrary: cards.map((card) => {
        const r = roles.get(card.id) ?? { character: null, jobs: [], episodes: null };
        const jobs = JOB_ORDER.filter((j) => r.jobs.includes(j));
        return { title: card, character: r.character, jobs, episodes: r.episodes };
      }),
      // ponytail: TMDB's English titles and no age check, so kids profiles get none; per-language names and ratings
      // need a call per credit.
      notInLibrary:
        v.kidsMaxAge !== null
          ? []
          : otherCredits(outside)
              .slice(0, OTHER)
              .map((c) => ({
                subject: `tmdb:${c.kind}:${c.tmdb}`,
                kind: c.kind === "movie" ? ("movie" as const) : ("series" as const),
                name: c.name,
                year: c.year,
                poster: deps.poster(v, c.poster),
                character: c.character,
                jobs: c.jobs,
                episodes: c.episodes,
              })),
    };
  }

  /**
   * The titles the person page counts besides the local credits: library titles in their cached TMDB credits (a guest
   * role the title's own cast list lacks), so a search card and the person page say the same number (VAPP-11). Only
   * the cache: a search never waits for TMDB.
   */
  async function addTmdbCredits(v: Viewer, people: readonly { id: string; titles: Set<string> }[]) {
    if (!people.length) return;
    const cached = await d
      .select({ id: personV.id, details: personV.details })
      .from(personV)
      .where(
        inArray(
          personV.id,
          people.map((p) => p.id),
        ),
      );
    const key = (c: PersonDetails["credits"][number]) => `${c.kind}:${c.tmdb}`;
    const known = await titlesByTmdb(cached.flatMap((c) => (c.details?.credits ?? []).map(key)));
    const ids = [...new Set(known.values())];
    const shown = new Set(
      (ids.length
        ? await d
            .select({ id: title.id, libraries: title.libraries, ratings: title.ratings, available: title.available })
            .from(title)
            .where(inArray(title.id, ids))
        : []
      )
        .filter((t) => t.available && deps.visible(v, t))
        .map((t) => t.id),
    );
    for (const c of cached) {
      const p = people.find((x) => x.id === c.id);
      for (const credit of c.details?.credits ?? []) {
        const ti = known.get(key(credit));
        if (p && ti && shown.has(ti)) p.titles.add(ti);
      }
    }
  }

  /**
   * People credited in visible titles whose name contains the query (spaces, punctuation and accents ignored: "di
   * caprio" finds DiCaprio), a name word starting with it first, then by fame.
   */
  async function search(v: Viewer, q: string, limit: number) {
    const cq = compact(q); // letters and digits only: no LIKE wildcards
    if (!cq) return [];
    // One or two letters match a name word's start only (as video.search does for titles): "e" anywhere in a name is
    // nearly every credit of the library, and every search answer waits for this one (16k titles, ~500k credits).
    const folded = sql`lower(unaccent(${personV.name}))`;
    const match =
      cq.length < 3
        ? like(sql`' ' || regexp_replace(${folded}, '[[:space:][:punct:]’‘·]+', ' ', 'g')`, `% ${cq}%`)
        : like(sql`regexp_replace(${folded}, '[[:space:][:punct:]’‘·]+', '', 'g')`, `%${cq}%`);
    const rows = await d
      .select({
        id: personV.id,
        name: personV.name,
        t: { id: title.id, libraries: title.libraries, ratings: title.ratings, available: title.available },
        role: credit.role,
        order: credit.order,
      })
      .from(personV)
      .innerJoin(credit, eq(credit.personId, personV.id))
      .innerJoin(title, eq(title.id, credit.titleId))
      .where(match);
    const by = new Map<string, { id: string; name: string; titles: Set<string>; billed: number }>();
    for (const r of rows) {
      if (!r.t.available || !deps.visible(v, r.t)) continue;
      const p = by.get(r.id) ?? { id: r.id, name: r.name, titles: new Set(), billed: 0 };
      p.titles.add(r.t.id);
      // Fame within the library: top-billed cast and the people who made the title.
      if (r.role !== "cast" || r.order < BILLED) p.billed++;
      by.set(r.id, p);
    }
    // A name word that starts with the query beats a match in the middle; then fame, not the alphabet.
    const starts = (n: string) => nameReach(n, q) > 0;
    const top = [...by.values()]
      .toSorted(
        (a, b) =>
          Number(starts(b.name)) - Number(starts(a.name)) ||
          b.billed - a.billed ||
          b.titles.size - a.titles.size ||
          a.name.localeCompare(b.name),
      )
      .slice(0, limit);
    await addTmdbCredits(v, top);
    const photo = await deps.photos(
      v,
      top.map((p) => p.id),
    );
    return top.map((p) => ({ id: p.id, name: p.name, photo: photo(p.id), titles: p.titles.size }));
  }

  /** "Mehr wie das": the same collection, cast, director or creator, then genre; visible titles only, one reason each. */
  async function related(v: Viewer, titleId: string) {
    // ponytail: reads every title row to filter visibility in memory (household libraries); SQL past ~20k titles.
    const all = new Map((await d.select().from(title)).filter((t) => deps.visible(v, t)).map((t) => [t.id, t]));
    const me = all.get(titleId);
    if (!me) throw deps.notFound();
    const out: { id: string; why: Why }[] = [];
    const add = (id: string, kind: Why["kind"], name: string) => {
      if (id !== titleId && all.get(id)?.available && !out.some((o) => o.id === id))
        out.push({ id, why: { kind, name } });
    };

    const mine = await d.select().from(collectionEntry).where(eq(collectionEntry.titleId, titleId));
    const cos = mine.map((e) => e.collectionId);
    if (cos.length) {
      const names = await deps.names(v, cos);
      const entries = await d
        .select()
        .from(collectionEntry)
        .where(inArray(collectionEntry.collectionId, cos))
        .orderBy(asc(collectionEntry.position), asc(collectionEntry.order), asc(collectionEntry.titleId));
      for (const e of entries) add(e.titleId, "collection", names.get(e.collectionId) ?? "");
    }

    const credits = await d
      .select({ personId: credit.personId, role: credit.role, order: credit.order, name: personV.name })
      .from(credit)
      .innerJoin(personV, eq(personV.id, credit.personId))
      .where(eq(credit.titleId, titleId))
      .orderBy(asc(credit.order));
    const people = credits.map((c) => c.personId);
    const theirs = people.length
      ? await d
          .select({ titleId: credit.titleId, personId: credit.personId, role: credit.role })
          .from(credit)
          .where(inArray(credit.personId, people))
      : [];
    // VAPP-8: shared cast counts for the top-billed only, and in a title of a shared genre (12 Years a Slave is not
    // like Doctor Strange for Benedict Cumberbatch); the same director or creator always counts.
    const genreKin = (id: string) =>
      !me.genreIds.length || (all.get(id)?.genreIds ?? []).some((g) => me.genreIds.includes(g));
    for (const role of ["cast", "director", "creator"] as const) {
      // Titles sharing more of these people first; the reason names the best billed one they share.
      const mineOf = credits.filter((c) => c.role === role && (role !== "cast" || c.order < BILLED));
      const shared = new Map<string, number[]>();
      for (const t of theirs) {
        if (t.role !== role || (role === "cast" && !genreKin(t.titleId))) continue;
        const rank = mineOf.findIndex((c) => c.personId === t.personId);
        if (rank >= 0) shared.set(t.titleId, [...(shared.get(t.titleId) ?? []), rank]);
      }
      const ranked = [...shared].toSorted(
        ([a, x], [b, y]) => y.length - x.length || Math.min(...x) - Math.min(...y) || a.localeCompare(b),
      );
      for (const [id, ranks] of ranked) add(id, role, mineOf[Math.min(...ranks)]?.name ?? "");
    }

    if (me.genreIds.length) {
      const gs = await d.select().from(genre).where(inArray(genre.id, me.genreIds));
      const gname = (id: number) => {
        const n = gs.find((g) => g.id === id)?.names ?? {};
        return v.textLangs.map((l) => n[l]).find(Boolean) ?? n.en ?? "";
      };
      const ranked = [...all.values()]
        .map((t) => ({ t, shared: me.genreIds.filter((g) => t.genreIds.includes(g)) }))
        .filter((x) => x.shared.length)
        .toSorted(
          (a, b) =>
            b.shared.length - a.shared.length ||
            Number(b.t.kind === me.kind) - Number(a.t.kind === me.kind) ||
            (b.t.popularity ?? 0) - (a.t.popularity ?? 0) ||
            a.t.id.localeCompare(b.t.id),
        );
      for (const x of ranked) {
        const first = x.shared.find((g) => gname(g));
        if (first !== undefined) add(x.t.id, "genre", gname(first));
      }
    }

    const top = out.slice(0, RELATED);
    const cards = new Map(
      (
        await deps.cardsOf(
          v,
          top.map((o) => o.id),
        )
      ).map((c) => [c.id, c]),
    );
    return top.flatMap((o) => {
      const card = cards.get(o.id);
      return card ? [{ title: card, why: o.why }] : [];
    });
  }

  return { person, seen, search, related };
}
