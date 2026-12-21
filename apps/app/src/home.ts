// Home and Browse rules, pure so bun test covers them: the hero's kicker and main button, the continue-watching
// card's line and progress, the sections' words (day marks, arrivals, box sets, genre links) and
// how many columns the browse grid gets.
import type { Schemas } from "@catodi/client";
import { genreKind, panelKind } from "@catodi/client/home";
import type { Key } from "@catodi/i18n";
import { clock } from "./player.ts";

export type NextUp = Schemas["NextUp"];
type Added = Schemas["AddedCard"];
type BoxSet = Schemas["BoxSet"];
type Hero = Schemas["Hero"];
type T = (key: Key, vars?: Record<string, string | number>) => string;

/** Why the hero or spotlight shows a title (its kicker), never the name of a row on the page (README "Home rhythm"). */
export const KICKER: Record<Schemas["PickReason"], Key> = {
  new: "homePickNew",
  rated: "homePickRated",
  unwatched: "homePickUnwatched",
  continue: "rowContinue",
};

/**
 * The hero's (and spotlight's) main button: what it says and, when Home already knows it, the item and where to
 * start. A continue pick resumes its entry ("Resume from 1:14:02", or the next episode); a film plays its best copy
 * and a series its first episode, both found on press from the title screen (`item` null).
 * ponytail: a series says "S1 · E1" before that lookup; a library without season 1 plays its first episode anyway.
 */
export function heroPlay(
  h: Pick<Hero, "kind"> & { resume: NextUp | null },
  t: T,
): { label: string; item: string | null; startMs: number } {
  const r = h.resume;
  if (r?.reason === "resume" && r.positionMs)
    return { label: t("playFrom", { time: clock(r.positionMs) }), item: r.item.id, startMs: r.positionMs };
  if (r) {
    const it = r.item;
    const code =
      it.season !== null && it.number !== null ? t("titleEpisodeCode", { s: it.season, e: it.number }) : null;
    return { label: code ? t("titleStartEpisode", { code }) : t("play"), item: it.id, startMs: 0 };
  }
  if (h.kind === "series")
    return { label: t("titleStartEpisode", { code: t("titleEpisodeCode", { s: 1, e: 1 }) }), item: null, startMs: 0 };
  return { label: t("play"), item: null, startMs: 0 };
}

export { homeEmpty } from "@catodi/client/home";

/** Progress (0–1) of a started item; a next episode has none. */
export function progressOf(n: NextUp): number | null {
  if (n.reason !== "resume" || !n.positionMs || !n.durationMs) return null;
  return Math.min(1, n.positionMs / n.durationMs);
}

/** Under three minutes in, a resume card says "just started" rather than counting what is left. */
const STARTED_MS = 3 * 60_000;

/** How much of a started item is left, as words ("38 min left"); "just started" under three minutes in; else null. */
export function leftText(n: Pick<NextUp, "reason" | "positionMs" | "durationMs">, t: T): string | null {
  if (n.reason !== "resume" || n.positionMs === null || !n.durationMs) return null;
  const left = Math.max(1, Math.round((n.durationMs - n.positionMs) / 60_000));
  return n.positionMs < STARTED_MS
    ? t("justStarted")
    : left > 60 && left % 60
      ? t("hoursLeft", { h: Math.floor(left / 60), m: left % 60 })
      : t("minutesLeft", { n: left });
}

/**
 * The hero's kicker: why it is here, and for a title to resume "Weiterschauen · S2 · F5 · 38 Min. übrig". The episode
 * shows only when the button does not name it ("Fortsetzen ab …"; a next episode's button says "S2 · F5 abspielen").
 */
export function heroKicker(h: Pick<Hero, "reason"> & { resume: NextUp | null }, t: T): string {
  const r = h.resume;
  const it = r?.reason === "resume" && r.positionMs ? r.item : null;
  const code =
    it?.kind === "episode" && it.season !== null && it.number !== null
      ? t("episodeCode", { s: it.season, e: it.number })
      : null;
  return [t(KICKER[h.reason]), code, r ? leftText(r, t) : null].filter(Boolean).join(" · ");
}

/** "S2 · E4 · The Lighthouse · 38 min left": the episode, then for a started item the time left. */
export function nextUpMeta(n: NextUp, t: T): string {
  const it = n.item;
  const episode = it.kind === "episode";
  const parts = [
    episode && it.season !== null && it.number !== null ? t("episodeCode", { s: it.season, e: it.number }) : "",
    episode ? it.name : "",
  ];
  parts.push(leftText(n, t) ?? "");
  return parts.filter(Boolean).join(" · ");
}

/**
 * The browse grid: as many columns as fit at `min` width plus `gap` (the boards: 3 on a 390 phone, 7 at 1440),
 * never fewer than 3; the cards share the width exactly, so the grid ends flush on both sides.
 */
export function gridCard(width: number, min: number, gap: number): { cols: number; card: number } {
  const cols = Math.max(3, Math.floor((width + gap) / (min + gap)));
  return { cols, card: Math.max(0, Math.floor(((width - gap * (cols - 1)) / cols) * 10) / 10) };
}

/** `xs` in runs of `n` (the last one shorter): a grid's rows. */
export function chunk<T>(xs: readonly T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

const DAY_MS = 86_400_000;

/**
 * Recently added split by day mark (Heute · Diese Woche · Früher) in this device's time zone, newest first; "this
 * week" is the six days before today. Empty groups are left out.
 */
export function dayGroups(recent: readonly Added[], now: number): { key: Key; cards: Added[] }[] {
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  const today = midnight.getTime();
  const groups: { key: Key; cards: Added[] }[] = [];
  for (const c of recent) {
    const at = Date.parse(c.addedAt);
    const key: Key = at >= today ? "homeToday" : at >= today - 6 * DAY_MS ? "homeThisWeek" : "homeEarlier";
    const last = groups[groups.length - 1];
    if (last?.key === key) last.cards.push(c);
    else groups.push({ key, cards: [c] });
  }
  return groups;
}

/** Where a genre tile goes: Browse is per kind (genreKind: a series-only genre opens Series). */
export const genreHref = (id: string) => `/browse/${genreKind(id)}?genre=${encodeURIComponent(id)}`;

/** "Die Glut, L'orto und Rocket Summer sind jetzt in der Mediathek." (three names, then "N weitere"). */
export function arrivalsText(names: readonly string[], t: T): string {
  if (names.length < 2) return t("homeArrivalsOne", { a: names[0] ?? "" });
  const shown = names.length > 3 ? [...names.slice(0, 2), t("homeOthers", { n: names.length - 2 })] : [...names];
  const last = shown.pop() as string;
  return t("homeArrivalsMany", { list: t("homeAnd", { a: shown.join(", "), b: last }) });
}

/** A box set's lines: "3 Titel · 2017–2021" and "1 von 3 gesehen" (none: not started, every one: all watched). */
export function boxLines(b: BoxSet, t: T): { meta: string; watched: string } {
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

/** A genre panel opens the kind its cards are (panelKind: a panel of series opens Series). */
export const panelHref = (g: { id: string; cards: readonly { kind: string }[] }) =>
  `/browse/${panelKind(g)}?genre=${encodeURIComponent(g.id)}`;
