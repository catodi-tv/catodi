// video.search (spec.md): names by trigram over every alias, overviews by full text per language, merged by
// reciprocal rank fusion and grouped by title; hits outside the chips are only counted.
import { normaliseName } from "@catodi/ids";
import type { Db } from "@catodi/kernel/db";
import { inArray } from "drizzle-orm";
import type { Catalog, Viewer } from "../catalog/index.ts";
import { nameReach } from "../catalog/people.ts";
import { FTS_LANGS, ftsConfig, titleLanguage } from "../catalog/schema.ts";
import type { Search } from "./index.ts";

/** RRF's k (Cormack, Clarke and Büttcher, 2009). */
export const RRF_K = 60;
/** Candidates per list. ponytail: cards are built for every visible candidate; fine at household size. */
const LIST = 100;
/** Plot-only hits kept behind a clear name hit: "friends" is a word of half the library's plots. */
export const PLOTS = 6;
/** How near (trigram similarity of the whole strings) a query must come to a name in a language nobody here uses. */
const WHOLE_NAME = 0.6;
/** Trigram word similarity a name hit needs (pg_trgm's default 0.6 misses one-letter typos like "padrno"). */
const WORD_SIMILARITY = 0.5;
/** A name hit below this share of the best visible one is noise ("deer" ~ "Der Pate" 0.5 next to "The Deer Tracker" 1). */
export const NAME_CUTOFF = 0.75;

/**
 * Queries with fewer letters match only the start of a name word, typo or not: "teh" would find every "The …", and
 * half the trigrams of "mau" are any word starting with "ma".
 */
const TYPO_MIN_LETTERS = 4;

/** German transliteration folded, the same as the generated `alias.folded` column (catalog/schema.ts). */
export const fold = (s: string) =>
  s.replaceAll("ß", "s").replaceAll("ss", "s").replaceAll("ae", "a").replaceAll("oe", "o").replaceAll("ue", "u");

/** Fused ranking: `Σ 1 / (k + rank)` over the lists, best first; ties keep the earlier list's order. */
export function rrf(lists: string[][]): string[] {
  const score = new Map<string, number>();
  for (const list of lists)
    list.forEach((id, i) => {
      score.set(id, (score.get(id) ?? 0) + 1 / (RRF_K + i + 1));
    });
  return [...score.keys()].sort((a, b) => (score.get(b) ?? 0) - (score.get(a) ?? 0));
}

/**
 * The query with two neighbouring letters swapped, folded: "dnue" → "dune". Trigrams miss such a typo in a short
 * word ("dnue" and "dune" share one trigram) while they match obscure aliases with a word like "dni" or "dny". A swap
 * that folding then shortens is none: "dune" → "duen" → "dun" found every name with a word starting with "dun".
 */
export function swaps(normalised: string): string[] {
  if (normalised.replace(/ /g, "").length < TYPO_MIN_LETTERS) return [];
  const q = fold(normalised);
  const out = new Set<string>();
  for (let i = 0; i + 1 < normalised.length; i++) {
    const [a, b] = [normalised[i], normalised[i + 1]];
    if (a === b || a === " " || b === " ") continue;
    const swapped = fold(normalised.slice(0, i) + b + a + normalised.slice(i + 2));
    if (swapped.length >= q.length) out.add(swapped);
  }
  out.delete(q);
  return [...out];
}

/** A name word starts with `w` (both normalised and folded). */
const startsWord = (name: string, w: string) => ` ${name}`.includes(` ${w}`);

/** One arm per configuration; `$1` is the query. Configs and languages are our constants, never input. */
const known = Object.keys(FTS_LANGS);
const OVERVIEWS = [
  ...known.map((l) => [ftsConfig(l), `lang = '${l}'`]),
  [ftsConfig(""), `lang not in (${known.map((l) => `'${l}'`).join(", ")})`],
]
  .map(
    ([cfg, where]) =>
      `select owner as id, ts_rank(to_tsvector('${cfg}', overview), websearch_to_tsquery('${cfg}', $1)) as r,
         ts_headline('${cfg}', overview, websearch_to_tsquery('${cfg}', $1), 'MaxWords=16,MinWords=8,StartSel=<b>,StopSel=</b>') as h
       from text_i18n where ${where} and starts_with(owner, 'ti_')
         and to_tsvector('${cfg}', overview) @@ websearch_to_tsquery('${cfg}', $1)`,
  )
  .join("\nunion all\n");

/**
 * Real title matches first: name hits within `NAME_CUTOFF` of the best visible one, by tier (`NameHit.tier`), the
 * fused order within a tier; then the titles of the people the query names (`byPerson`, in its order); then overview
 * hits, unless the query names a person, and only the best `PLOTS` after a clear name hit (tiers 0-2); weaker
 * name-only hits are dropped. With no strong hit among the cards nothing
 * is dropped. A fuzzy hit on another alias needs more than the bare threshold (half the trigrams: "gomorra" ~ "Viva,
 * morra"); when the query names a person, only real title matches (tiers 0-2) stay ahead of their titles.
 */
export function strongFirst<T extends { id: string }>(
  cards: T[],
  byName: { id: string; ws: number; tier?: number }[],
  byOverview: string[],
  byPerson: string[] = [],
): T[] {
  const name = new Map(byName.map((r) => [r.id, r]));
  const tier = (c: T) => name.get(c.id)?.tier ?? FUZZY_ELSEWHERE;
  const ws = (c: T) => {
    const h = name.get(c.id);
    return h?.tier === FUZZY_ELSEWHERE && h.ws <= WORD_SIMILARITY ? 0 : (h?.ws ?? 0);
  };
  const named = byPerson.length > 0;
  const best = Math.max(0, ...cards.map(ws));
  const strong = (c: T) => ws(c) > 0 && ws(c) >= best * NAME_CUTOFF && (!named || tier(c) <= SWAPPED);
  const head = cards.filter(strong).toSorted((a, b) => tier(a) - tier(b));
  const card = new Map(cards.map((c) => [c.id, c]));
  const listed = new Set(head.map((c) => c.id));
  const theirs = [...new Set(byPerson)].flatMap((id) => {
    const c = card.get(id);
    return c && !listed.has(id) ? [c] : [];
  });
  const inOverview = new Set(byOverview);
  const plots = named ? [] : cards.filter((c) => !strong(c) && inOverview.has(c.id));
  return [...head, ...theirs, ...(head.some((c) => tier(c) <= SWAPPED) ? plots.slice(0, PLOTS) : plots)];
}

/**
 * Why a card matched, when its own name does not say so: another name of the title ("Deutscher Titel: …" is the
 * client's wording) or a snippet of the plot. A name that reads like the card's is no reason.
 */
export function whyOf(
  cardName: string,
  matched: string | null | undefined,
  snippet: string | undefined,
): { kind: "title" | "overview" | "person"; text: string } | null {
  if (matched && normaliseName(matched) !== normaliseName(cardName)) return { kind: "title", text: matched };
  if (snippet)
    return {
      kind: "overview",
      text: snippet
        .replace(/<\/?b>/g, "")
        .trim()
        .slice(0, 200),
    };
  return null;
}

/**
 * `tier`: 0 a name is the query, 0.5 a file name is, 1 a name word starts with it, 2 the same with two letters swapped ("dnue" → Dune),
 * 3 fuzzy on a name in the viewer's languages or a file name, 4 fuzzy on a name in another household language, or the
 * whole of a name in a language nobody here uses ("Demain tout commence"). `matched` is never one of the latter.
 */
type NameHit = { id: string; ws: number; matched: string | null; tier: number };
const SWAPPED = 2;
/** A file name that is the query (AND-6: an unmatched "Pingu"): after a real exact name, before name-word hits. */
const FILE_EXACT = 0.5;
const FUZZY_ELSEWHERE = 4;

/** People shown with the titles (the search screen's people row). */
const PEOPLE = 10;
/** Cast billed this high (0-based) counts as starring, as in catalog people search. */
const BILLED = 5;

export function createSearch(deps: { db: Db; catalog: Pick<Catalog, "cardsOf" | "people" | "languages"> }): Search {
  const { sql, db: d } = deps.db;

  /**
   * Name hits, best first, each with its word similarity (1 for the short-query prefix and swapped-letter matches)
   * and tier (`NameHit`). A file alias (a release name) finds a title but never names `matched` and lifts it to the
   * fuzzy tier of the viewer's languages at most. TMDB gives every title names in up to 126 languages: one in a
   * language of neither the household (`here`) nor the title itself counts only as a whole, never for one word of it
   * ("mau" found 31 films by a Vietnamese "máu"). `q` and `sw` are normalised: no LIKE wildcards in them.
   */
  async function names(q: string, sw: string[], langs: string[], here: string[]): Promise<NameHit[]> {
    if (!q) return [];
    const file = sql`a.kind = 'file'`;
    const known = sql`(a.kind in ('file', 'original') or a.lang = t.original_language
      or split_part(a.lang, '-', 1) = any(${here.map((l) => l.split("-")[0] ?? l)}::text[])) is true`;
    if (q.length < TYPO_MIN_LETTERS && !sw.length)
      return sql<NameHit[]>`
        select a.title_id as id, 1::real as ws, min(a.name) filter (where ${known} and not ${file}) as matched,
          min(case when not (${known}) then ${FUZZY_ELSEWHERE}::real when a.folded <> ${q} then 1
            when ${file} then ${FILE_EXACT}::real else 0 end) as tier
        from alias a join title t on t.id = a.title_id
        where a.folded like any(${[`${q}%`, `% ${q}%`]}::text[]) and (${known} or a.folded = ${q})
        group by a.title_id
        order by tier, bool_or(a.folded like ${`${q}%`}) desc, min(length(a.folded)), a.title_id limit ${LIST}`;
    const swapped = sw.map((w) => `% ${w}%`);
    // Both arms on the bare column, which the trigram index serves; an `or` of the two scanned every alias.
    const swapLike = sw.flatMap((w) => [`${w}%`, `% ${w}%`]);
    return (await sql.begin(async (tx) => {
      await tx.unsafe(`set local pg_trgm.word_similarity_threshold = ${WORD_SIMILARITY}`);
      return tx<NameHit[]>`
        with near as (
          select * from alias where ${q}::text <% folded
          union
          select * from alias where folded like any(${swapLike}::text[])
        ), a as (
          select a.title_id, a.kind, a.name, a.folded, a.lang, ${known} as known, word_similarity(${q}::text, a.folded) as ws
          from near a join title t on t.id = a.title_id
        ), hit as (
          select *,
            case when kind = 'file' and folded = ${q} then ${FILE_EXACT}::real
              when kind = 'file' then 3
              when not known then ${FUZZY_ELSEWHERE}::real
              when folded = ${q} then 0
              when ' ' || folded like ${`% ${q}%`} then 1
              when ' ' || folded like any(${swapped}::text[]) then 2
              when lang = any(${langs}::text[]) then 3
              else ${FUZZY_ELSEWHERE}::real end as tier
          from a
          where known or (similarity(${q}::text, folded) >= ${WHOLE_NAME}
            and (${q.includes(" ")} or folded not like '% %'))
        )
        select title_id as id, greatest(max(ws), max(case when tier = 2 then 1 else 0 end)) as ws,
          (array_agg(name order by tier, ws desc) filter (where known and kind <> 'file'))[1] as matched,
          min(tier)::real as tier
        from hit
        group by title_id
        order by tier, ws desc, max(similarity(${q}::text, folded)) desc, title_id
        limit ${LIST}`;
    })) as NameHit[];
  }

  /**
   * Whether the card's own name explains a name hit (LIB-13): it starts a word with the query or a swap of it, or
   * comes within `NAME_CUTOFF` of the best name's similarity. Then the other name that matched is no reason to show.
   */
  async function ownNames(q: string, sw: string[], hits: { name: string; ws: number }[]): Promise<boolean[]> {
    const own = hits.map((h) => fold(normaliseName(h.name)));
    const ws =
      q.length < TYPO_MIN_LETTERS || !own.length
        ? own.map(() => 0)
        : (
            await sql<{ ws: number }[]>`
              select word_similarity(${q}::text, x) as ws from unnest(${own}::text[]) with ordinality as t(x, i) order by i`
          ).map((r) => r.ws);
    return own.map(
      (n, i) =>
        startsWord(n, q) || sw.some((w) => startsWord(n, w)) || (ws[i] ?? 0) >= (hits[i]?.ws ?? 1) * NAME_CUTOFF,
    );
  }

  /** Overview hits, best first, each with a snippet around the words (`<b>` marks them; stripped below). */
  async function overviews(q: string): Promise<{ id: string; snippet: string }[]> {
    return sql.unsafe<{ id: string; snippet: string }[]>(
      `select id, (array_agg(h order by r desc))[1] as snippet from (${OVERVIEWS}) hits
       group by id order by max(r) desc, id limit ${LIST}`,
      [q],
    );
  }

  /**
   * The titles of the people the query names (VAPP-6), person by person: what they made or starred in (billed in the
   * top `BILLED`) first, then by popularity. Visibility is `cardsOf`'s.
   */
  async function theirTitles(named: { id: string; name: string }[]): Promise<{ id: string; name: string }[]> {
    if (!named.length) return [];
    const rows = await sql<{ id: string; person: string }[]>`
      select c.title_id as id, c.person_id as person from credit c join title t on t.id = c.title_id
      where c.person_id = any(${named.map((p) => p.id)}::text[])
      order by array_position(${named.map((p) => p.id)}::text[], c.person_id),
        (c.role = 'cast' and c."order" >= ${BILLED}), t.popularity desc nulls last, c.title_id
      limit ${LIST}`;
    return rows.map((r) => ({ id: r.id, name: named.find((p) => p.id === r.person)?.name ?? "" }));
  }

  return {
    async search(viewer: Viewer, q, opts) {
      // The people come in the same answer: a second request let their row arrive late and push the titles down.
      const nq = normaliseName(q);
      const fq = fold(nq);
      const sw = swaps(nq);
      const [byName, byOverview, people] = await Promise.all([
        deps.catalog.languages().then((here) => names(fq, sw, viewer.textLangs, [...here, ...viewer.textLangs])),
        overviews(q.trim()),
        q.trim() ? deps.catalog.people(viewer, q.trim(), PEOPLE) : [],
      ]);
      const byPerson = await theirTitles(people.filter((p) => nameReach(p.name, q) === 2));
      const ranked = rrf([byName.map((r) => r.id), byOverview.map((r) => r.id), byPerson.map((r) => r.id)]);
      const [visible, langRows] = await Promise.all([
        deps.catalog.cardsOf(viewer, ranked),
        ranked.length
          ? d
              .select({ id: titleLanguage.titleId, lang: titleLanguage.lang })
              .from(titleLanguage)
              .where(inArray(titleLanguage.titleId, ranked))
          : [],
      ]);
      const langsOf = (id: string) => langRows.filter((r) => r.id === id).map((r) => r.lang);
      const cards = visible.filter((c) => !opts.kind || c.kind === opts.kind);
      const kept: typeof cards = [];
      const other = new Set<string>();
      let count = 0;
      const hit = new Map(byName.map((r) => [r.id, r]));
      const snippets = new Map(byOverview.map((r) => [r.id, r.snippet]));
      const personOf = new Map(byPerson.toReversed().map((r) => [r.id, r.name]));
      for (const c of strongFirst(
        cards,
        byName,
        byOverview.map((r) => r.id),
        byPerson.map((r) => r.id),
      )) {
        const l = langsOf(c.id);
        // A chip never hides a title named exactly what was typed (AND-6).
        const exact = (hit.get(c.id)?.tier ?? FUZZY_ELSEWHERE) <= FILE_EXACT;
        if (exact || !opts.langs.length || l.length === 0 || l.some((x) => opts.langs.includes(x))) kept.push(c);
        else {
          count++;
          for (const x of l) other.add(x);
        }
      }
      const shown = kept.slice(0, opts.limit);
      // "Also known as" only when the hit came through another name, never next to a card whose own name matched.
      const byAlias = shown.filter((c) => {
        const h = hit.get(c.id);
        return h && whyOf(c.name, h.matched, undefined);
      });
      const explained = await ownNames(
        fq,
        sw,
        byAlias.map((c) => ({ name: c.name, ws: hit.get(c.id)?.ws ?? 1 })),
      );
      const ownName = new Set(byAlias.filter((_, i) => explained[i]).map((c) => c.id));
      const items = shown.map((c) => {
        // A person's title found through a loose alias too is there for the person.
        const h = personOf.has(c.id) && (hit.get(c.id)?.tier ?? FUZZY_ELSEWHERE) > SWAPPED ? undefined : hit.get(c.id);
        const person = personOf.get(c.id);
        return {
          ...c,
          why: h
            ? ownName.has(c.id)
              ? null
              : whyOf(c.name, h.matched, undefined)
            : person
              ? { kind: "person" as const, text: person }
              : whyOf(c.name, undefined, snippets.get(c.id)),
        };
      });
      return { items, otherLanguages: { count, langs: [...other].sort() }, people };
    },
  };
}
