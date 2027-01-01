// TV Home (board TvHome, README "Home rhythm"), pure so bun test covers it: what the stage at the top shows for the
// focused card (the picked hero with its kicker first), the Continue watching row, the sections' order, and their
// words (day marks, arrivals, box sets). There is no carousel on TV (D20): the backdrop and text follow
// focus. ES2019 only (no `?.`, no `??`).
import { genreKind, type HomeSection, homeSections, panelKind, yearRating } from "@catodi/client/home";
import { appLanguage, type Key } from "@catodi/i18n";
import { genreCover } from "@catodi/ui-tv";
import type { S } from "./api.ts";
import { browsePath, collectionPath, titlePath } from "./screens.ts";
import { left, ownName } from "./title.ts";

/** A picture that is there (the contract's Image is nullable). */
type Pic = NonNullable<S["Image"]>;
type T = (key: Key, vars?: Record<string, string | number>) => string;

/** Why a hero is picked: its kicker on the stage (README "Home rhythm"), never the name of a row. */
const KICKER: { [r in S["PickReason"]]: Key } = {
  new: "homePickNew",
  rated: "homePickRated",
  unwatched: "homePickUnwatched",
  continue: "rowContinue",
};

/**
 * Continue watching as the home screen sends it (one card per title). A continue hero (slot 1: the newest entry
 * watched in the last 3 days, or the last fallback) is in the row as well (V23); the TV has no hero of its own (its
 * stage follows focus, D20), so the hero's entry leads the row, once, with the art of a continue card: the episode's still, the backdrop, else the poster
 * inside the frame. The server sends the hero's entry as a continue card (its art); an older one sends a bare entry,
 * so the same order is kept here.
 */
export function continueRow(home: S["HomeScreen"]): S["ContinueCard"][] {
  const lead = home.hero
    .filter((h) => h.reason === "continue" && h.resume)
    .map((h) => {
      const r = h.resume as S["ContinueCard"];
      if (r.art !== undefined) return r;
      const wide = r.item.still || h.backdrop;
      return Object.assign({}, r, { art: wide || r.poster, nobd: !wide });
    });
  return lead.concat(home.continue.filter((c) => !lead.some((l) => l.item.titleId === c.item.titleId)));
}

/** The day's picks (the hero on phone and desktop), as a row of their own on TV; a continue pick leads Continue. */
export const homePicks = (home: S["HomeScreen"]) => home.hero.filter((h) => h.reason !== "continue");

/** TV Home's sections: the app's order (homeSections, from the profile's rows), with the picks ahead of recent. */
export function tvSections(home: Pick<S["HomeScreen"], "rows">): (HomeSection | "picks")[] {
  const out: (HomeSection | "picks")[] = homeSections(home.rows);
  const at = out.indexOf("recent");
  out.splice(at < 0 ? 1 : at, 0, "picks");
  return out;
}

/**
 * The stage (TV rules "Stage + rows"): backdrop (null: plain ink, never another title's art), overline, name, facts
 * and overview. A genre tile's stage (`genre`) washes the screen in the genre's colour and fans three posters; a box
 * set's (`box`) fans the collection's posters and names what comes next. `load`: the screen route that can still fill
 * the stage (complete), asked once focus rests on the card.
 */
export type Stage = {
  kind?: "genre" | "box";
  image: S["Image"] | null;
  over: string;
  name: string;
  facts: string;
  overview: string | null;
  load?: string;
  /** genre: the cover class of its colour (`cover-plum`). */
  cover?: string;
  /** genre, box: up to three posters, fanned at the right. */
  posters?: Pic[];
  /** genre: "Recently added: A, B, C". */
  more?: string;
  /** box: the title that comes next ("Als Nächstes"); null when every title is watched. */
  next?: S["Card"] | null;
  /** A continue card: OK plays it (the hint says so). */
  up?: boolean;
  /** box: watched titles, to find the next one in the collection's cards. */
  watched?: number;
};

/** How long focus rests on a card before its title screen is asked for its backdrop (a held arrow asks nothing). */
export const STAGE_REST_MS = 350;

/**
 * The stage with what the title screen adds (C1 tour #5: a card is not a hero, so it came without a backdrop): the
 * title's backdrop and overview where the stage had none. Done once: the result has no `load`.
 */
export function withTitle(stage: Stage, screen: S["TitleScreen"]): Stage {
  return {
    image: stage.image || screen.title.backdrop,
    over: stage.over,
    name: stage.name,
    facts: stage.facts,
    overview: stage.overview || screen.title.overview,
  };
}

/** A genre's browse page (newest first) fans its three newest posters and names them ("Zuletzt dazugekommen"). */
export function withGenre(t: T, stage: Stage, screen: S["BrowseScreen"]): Stage {
  const newest = screen.items.slice(0, 3);
  const posters = screen.items.filter((c) => c.poster).slice(0, 3);
  return Object.assign({}, stage, {
    load: undefined,
    posters: posters.length ? posters.map((c) => c.poster as Pic) : stage.posters,
    more: newest.length ? t("tvGenreRecent", { list: newest.map((c) => c.name).join(", ") }) : undefined,
  });
}

/**
 * The next title of a box set: the one after the watched ones in collection order (none when all are watched).
 * ponytail: assumes the watched titles are the first ones; a BoxSet field naming the next title would be exact.
 */
export function nextInBox(cards: S["Card"][], watched: number): S["Card"] | null {
  return watched < cards.length ? (cards[watched] as S["Card"]) : null;
}

/** What a stage's screen route adds, by kind: a title's backdrop, a genre's newest posters, a box set's next title. */
export function complete(t: T, stage: Stage, body: unknown): Stage {
  if (stage.kind === "genre") return withGenre(t, stage, body as S["BrowseScreen"]);
  if (stage.kind === "box")
    return Object.assign({}, stage, {
      load: undefined,
      next: nextInBox((body as { cards: S["Card"][] }).cards, stage.watched || 0),
    });
  return Object.assign(withTitle(stage, body as S["TitleScreen"]), stage.up ? { up: true } : {});
}

/** "645 titles, 112 unwatched"; only the count when nothing was watched yet ("791 titles, 791 unwatched" says it twice). */
export const genreDetail = (t: T, g: { titles: number; unwatched: number }) =>
  g.unwatched >= g.titles
    ? t("collectionTitles", { n: g.titles })
    : t("homeGenreDetail", { n: g.titles, u: g.unwatched });

/** A genre tile or panel (a panel opens its cards' kind, panelKind): the genre colour washes the stage, its name huge, "645 titles, 112 unwatched"; no posters until its page is there. */
export function genreStage(t: T, g: S["GenreTile"] | S["GenrePanel"], lang?: string): Stage {
  return {
    kind: "genre",
    image: null,
    over: t("browseGenre"),
    name: g.name,
    facts: genreDetail(t, g),
    overview: null,
    cover: genreCover(g.id),
    // No poster yet: the three come together with the browse page (a lone tile poster would sit in the middle and
    // jump aside when the other two arrive).
    posters: [],
    load: browsePath({ kind: "cards" in g ? panelKind(g) : genreKind(g.id), genre: g.id, lang }),
  };
}

/** A box set: its fanned posters, "3 titles · 2017–2021 · 1 of 3 watched", then (once loaded) what comes next. */
export function boxStage(t: T, b: S["BoxSet"]): Stage {
  const lines = boxLines(t, b);
  return {
    kind: "box",
    image: null,
    over: t("titleCollection"),
    name: b.name,
    facts: `${lines.meta} · ${lines.watched}`,
    overview: null,
    posters: b.posters.filter((p): p is Pic => !!p),
    watched: b.watched,
    next: null,
    load: b.watched < b.titles ? collectionPath(b.id) : undefined,
  };
}

const heroOf = (heroes: S["Hero"][], id: string) => heroes.filter((h) => h.id === id)[0];

/**
 * A title card (or hero): its hero backdrop and overview when it is one of the heroes, or Home's `landing` when it is
 * the card focus lands on with nothing to continue; else the title screen fills them once focus rests.
 */
export function titleStage(
  t: T,
  card: S["Card"],
  heroes: S["Hero"][],
  landing: S["HomeScreen"]["landing"] = null,
): Stage {
  const hero = heroOf(heroes, card.id);
  const lands = landing && landing.id === card.id ? landing : null;
  const image = hero ? hero.backdrop : lands ? lands.backdrop : null;
  const overview = hero ? hero.overview : lands ? lands.overview : null;
  return {
    image,
    over: hero ? t(KICKER[hero.reason]) : "",
    name: card.name,
    facts: yearRating(card, appLanguage.get()),
    overview,
    load: (image && overview) || lands ? undefined : titlePath(card.id),
  };
}

/**
 * The stage of the card Home lands on (home.tsx): the first continue card, else the first of the day's picks, else
 * the first recently added title. Drawn with the first frame, so focus landing a frame later changes nothing.
 */
export function landingStage(t: T, home: S["HomeScreen"]): Stage | undefined {
  const up = continueRow(home)[0];
  if (up) return upStage(t, up, home.hero);
  const c = homePicks(home)[0] || home.recent[0];
  return c ? titleStage(t, c, home.hero, home.landing) : undefined;
}

/**
 * A continue card: the episode in the overline, the card's 16:9 art (backdrop, else the still; a poster-only card
 * leaves the stage plain ink), the time left.
 */
export function upStage(t: T, n: S["ContinueCard"], heroes: S["Hero"][]): Stage {
  const it = n.item;
  const hero = heroOf(heroes, it.titleId);
  const code = it.kind === "episode" && it.season !== null && it.number !== null;
  const image = n.nobd ? null : n.art;
  const overview = it.overview || (hero ? hero.overview : null);
  return {
    image,
    over: code
      ? [t("episodeCode", { s: it.season as number, e: it.number as number }), ownName(it)].filter(Boolean).join(" · ")
      : "",
    name: n.titleName,
    facts: timeLeft(t, n),
    overview,
    load: image && overview ? undefined : titlePath(it.titleId),
    up: true,
  };
}

/** "38 min left", "1 h 12 min left", "just started" (under 3 minutes) for a started item; else nothing. */
export function timeLeft(t: T, n: S["NextUp"]): string {
  if (n.reason !== "resume" || n.positionMs === null || !n.durationMs) return "";
  if (n.positionMs < 180000) return t("justStarted");
  return left(t, n.positionMs, n.durationMs);
}

/** The progress bar's width in percent, or 0 for a next episode. */
export const progressPct = (n: S["NextUp"]) =>
  n.reason === "resume" && n.positionMs && n.durationMs
    ? Math.min(100, Math.round((n.positionMs / n.durationMs) * 100))
    : 0;

const DAY_MS = 86400000;

/** Recently added split by day mark (today, the six days before, earlier) in the TV's time zone, newest first. */
export function dayGroups(recent: S["AddedCard"][], now: number): { key: Key; cards: S["AddedCard"][] }[] {
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  const today = midnight.getTime();
  const groups: { key: Key; cards: S["AddedCard"][] }[] = [];
  for (const c of recent) {
    const at = Date.parse(c.addedAt);
    const key: Key = at >= today ? "homeToday" : at >= today - 6 * DAY_MS ? "homeThisWeek" : "homeEarlier";
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.cards.push(c);
    else groups.push({ key, cards: [c] });
  }
  return groups;
}

/** "A, B and C are in the library now." (three names, then "N more"). */
export function arrivalsText(t: T, names: string[]): string {
  if (names.length < 2) return t("homeArrivalsOne", { a: names[0] || "" });
  const shown = names.length > 3 ? names.slice(0, 2).concat(t("homeOthers", { n: names.length - 2 })) : names.slice();
  const last = shown.pop() as string;
  return t("homeArrivalsMany", { list: t("homeAnd", { a: shown.join(", "), b: last }) });
}

/** A box set's lines: "3 titles · 2017–2021" and "1 of 3 watched" (none: not started, every one: all watched). */
export function boxLines(
  t: T,
  b: Pick<S["BoxSet"], "titles" | "watched" | "yearFrom" | "yearTo">,
): { meta: string; watched: string } {
  const years =
    b.yearFrom === null
      ? ""
      : b.yearTo === null || b.yearTo === b.yearFrom
        ? `${b.yearFrom}`
        : `${b.yearFrom}–${b.yearTo}`;
  const watched =
    b.watched === 0
      ? t("homeBoxNone")
      : b.watched >= b.titles
        ? t("homeBoxAll")
        : t("homeBoxWatched", { n: b.watched, total: b.titles });
  return { meta: [t("collectionTitles", { n: b.titles }), years].filter(Boolean).join(" · "), watched };
}
