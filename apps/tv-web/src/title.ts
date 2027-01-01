// The TV title page's pure parts (boards TvFilm, TvSeries): the facts line, the language chips, the play button and
// each episode card's line. library.tsx draws them. ES2019 only (no `?.`, no `??`) for Chromium 79.
import { ratingValue } from "@catodi/client/home";
import { appLanguage, type Key } from "@catodi/i18n";
import { languageName, subtitleRow, versionOptions } from "@catodi/lang/streams";
import type { S } from "./api.ts";

type T = (key: Key, vars?: Record<string, string | number>) => string;

const mins = (ms: number | null) => (ms ? Math.round(ms / 60000) : 0);

/** "2019 · FSK 12 · 112 min · Drama, Thriller · IMDb 7.4" (the TV keeps it short: no vote count). */
export function facts(t: T, s: S["TitleScreen"]): string {
  const x = s.title;
  return [
    x.year === null ? "" : String(x.year),
    x.certification || "",
    x.kind === "movie" && mins(x.runtimeMs) ? t("tvMinutes", { n: mins(x.runtimeMs) }) : "",
    x.genres.slice(0, 3).join(", "),
    x.imdbRating ? `IMDb ${ratingValue(x.imdbRating.value, appLanguage.get())}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/** A language's own name from the language tables ("Deutsch"): Chromium 79 has no `Intl.DisplayNames`. */
const langName = (t: T, code: string | null) => (code ? languageName(code) : t("tvUntagged"));

/** The kind line of a series ("**Serie** · 3 Staffeln", README "Films and series apart"); specials do not count. */
export function seriesKind(t: T, s: S["TitleScreen"]): { kind: string; rest: string } | null {
  if (s.title.kind !== "series") return null;
  const n = s.seasons.filter((se) => se.number > 0).length;
  return { kind: t("tvKindSeries"), rest: n ? t("tvSeasonCount", { n }) : "" };
}

/** A season tab with how much of it the profile watched: "Staffel 2 · 3/10", "Staffel 1 ✓", or the name alone. */
export function seasonTab(t: T, se: S["TitleScreen"]["seasons"][number]): string {
  const name = se.number === 0 ? t("tvSpecials") : t("tvSeason", { n: se.number });
  if (!se.watched || !se.episodes) return name;
  return se.watched >= se.episodes ? `${name} ✓` : `${name} · ${se.watched}/${se.episodes}`;
}

/**
 * The Audio chips (requesting is in the app): a film's copies and editions, or a series' languages, each with its
 * episode count in the same form (C1-12: "English: 233 of 234 episodes · Italiano: 234 of 234 episodes"); then each
 * language not here at all. The one on is what Play opens: the picked one (`picked`), else the screen's default.
 * `key` is the copy id (film) or the language (series), empty for a missing one; `name` the language (and edition)
 * for "Plays in …".
 */
export function chips(
  t: T,
  s: S["TitleScreen"],
  picked?: string | null,
): { key: string; label: string; name: string; on: boolean; missing: boolean }[] {
  const shown = s.languages.filter((l) => l.items > 0);
  const here =
    s.title.kind === "movie"
      ? s.copies.map((c) => {
          const name = [langName(t, c.audioLanguage)].concat(c.edition ? [c.edition] : []).join(" · ");
          return { key: c.id, label: name, name };
        })
      : shown.map((l) => ({
          key: l.lang,
          label: t("tvCoverage", { lang: langName(t, l.lang), items: l.items, of: l.of }),
          name: langName(t, l.lang),
        }));
  const on = picked || playLang(s);
  return here
    .map((c, i) => ({
      key: c.key || "",
      label: c.label,
      name: c.name,
      on: on === null ? i === 0 : c.key === on,
      missing: false,
    }))
    .concat(
      s.languages
        .filter((l) => l.items === 0)
        .map((l) => ({
          key: "",
          label: t("titleLangMissing", { lang: langName(t, l.lang) }),
          name: "",
          on: false,
          missing: true,
        })),
    );
}

/**
 * Whether a series shows its Audio row: two or more languages, or one that not every episode is in (C1 tour #12: no
 * row that only repeats the one language every episode is in).
 */
export function seriesLangRow(s: S["TitleScreen"]): boolean {
  return chips(((k: string) => k) as T, s).length > 1 || s.languages.some((l) => l.items > 0 && l.items < l.of);
}

/**
 * The Subtitles row of a film (owner, 13 Dec 2026: say what each row is; smaller chips than Audio, read-only): the
 * copy's subtitle languages by `subtitleRow` (the screen's languages first, six and then "+N"); none when it has none.
 */
export function subtitleChips(t: T, s: S["TitleScreen"], copy: S["Copy"]): string[] {
  const row = subtitleRow(
    copy.subtitleLanguages,
    s.languages.map((x) => x.lang),
  );
  const names = row.shown.map((l) => langName(t, l));
  return row.more ? names.concat(`+${row.more}`) : names;
}

/** The Version row of a film's copy (`versionOptions`): Automatic (key "") and each present file; none for one file. */
export function versionChoices(
  t: T,
  copy: S["Copy"],
  picked: string | null,
): { key: string; label: string; on: boolean }[] {
  return versionOptions(copy.versions, copy.audioLanguage, picked).map((o) => ({
    key: o.id,
    label: o.label || t("titleVersionAuto"),
    on: o.on,
  }));
}

/**
 * The language row Play starts (the server's `defaults`, the remembered language first): a film's copy id, a
 * series' language, null when it names none of the rows (then the first is shown on).
 */
export function playLang(s: S["TitleScreen"]): string | null {
  if (s.title.kind === "movie") {
    const id = s.defaults.copyId;
    return s.copies.some((c) => c.id === id) ? id : null;
  }
  const lang = s.defaults.lang;
  return s.languages.some((l) => l.items > 0 && l.lang === lang) ? lang : null;
}

/** Progress 0–1 of a resume point, or 0 when there is nothing to resume. */
export function progress(positionMs: number | null, durationMs: number | null): number {
  return positionMs && durationMs && positionMs < durationMs ? positionMs / durationMs : 0;
}

/** "noch 38 Min." */
export function left(t: T, positionMs: number, durationMs: number): string {
  const m = Math.max(1, Math.round((durationMs - positionMs) / 60000));
  return m > 60 && m % 60 ? t("hoursLeft", { h: Math.floor(m / 60), m: m % 60 }) : t("minutesLeft", { n: m });
}

/** An episode's own name, "" when the file gave only its number: a bare "3" says nothing beside "S1 · E3". */
export const ownName = (e: S["Item"]) => (e.name === String(e.number) ? "" : e.name);

/**
 * An episode's name under its card: "3. The Lighthouse"; an episode without a name of its own (the file gave only its
 * number, "1. 1") reads "Episode 3". T12.
 */
export function episodeName(t: T, e: S["Item"]): string {
  if (e.number === null) return e.name;
  return ownName(e) ? `${e.number}. ${e.name}` : t("episodeKicker", { n: e.number });
}

/** "S2 · E4" as the play button writes it; a special's own name. */
export const episodeCode = (t: T, e: S["Item"]) =>
  e.season !== null && e.number !== null ? t("titleEpisodeCode", { s: e.season, e: e.number }) : e.name;

/** The series' play button: continue next-up, else the first available episode of the season shown. */
export function seriesPlay(t: T, next: S["NextUp"] | null, episodes: S["Item"][]) {
  if (next) return { it: next.item.id, label: t("titleContinue", { code: episodeCode(t, next.item) }) };
  const first = episodes.filter((e) => e.available)[0];
  return first ? { it: first.id, label: t("titleStartEpisode", { code: episodeCode(t, first) }) } : null;
}

/** One episode's play state (`season.played`, a whole season's `played`); absent: unplayed. */
export type Played = { watched: boolean; positionMs: number; durationMs: number | null };

/** The `data-key` a season's episode row opens on: the card Back lands on, else the next episode when it is in it. */
export const rowStart = (landKey: string | undefined, next: S["NextUp"] | null, season: number) =>
  landKey && landKey.indexOf("episode/") === 0
    ? landKey
    : next && next.item.season === season
      ? `episode/${next.item.id}`
      : undefined;

/** The resume point an episode card shows and starts from: next-up's, else its own unfinished one; null: none. */
export function episodeAt(
  e: S["Item"],
  next: S["NextUp"] | null,
  played?: Played,
): { positionMs: number; durationMs: number } | null {
  const own = next && next.item.id === e.id ? next : played && !played.watched ? played : null;
  return own && progress(own.positionMs, own.durationMs)
    ? { positionMs: own.positionMs || 0, durationMs: own.durationMs || 0 }
    : null;
}

/**
 * An episode card's line: "noch 41 Min." when started, else the runtime; "Gesehen" for a watched one; "nur EN"; or
 * missing from disk.
 */
export function episodeLine(
  t: T,
  e: S["Item"],
  next: S["NextUp"] | null,
  lang: string | null,
  played?: Played,
): string {
  if (!e.available) return t("tvMissing");
  const at = episodeAt(e, next, played);
  const seen = !at && played && played.watched && !(next && next.item.id === e.id) ? t("episodeWatched") : "";
  const time = at
    ? left(t, at.positionMs, at.durationMs)
    : mins(e.runtimeMs)
      ? t("tvMinutes", { n: mins(e.runtimeMs) })
      : "";
  const langs = e.langs.map((l) => l.toUpperCase()).join(" ");
  const only = lang && e.langs.length && e.langs.indexOf(lang) < 0 ? t("episodeOnly", { langs }) : "";
  return [seen, time, only].filter(Boolean).join(" · ");
}

/**
 * The hint under the first screen ("▼ Besetzung, Mehr wie das, Teil der Sammlung „Der Pate“", TvFilm): what one Down
 * press shows (`related`: how many "Mehr wie das" cards came). Empty when there is none of them; then there is no
 * second screen.
 */
export function moreHint(t: T, s: S["TitleScreen"], related = 0): string {
  return [
    s.title.cast.length || s.title.crew.length ? t("tvCast") : "",
    related ? t("relatedTitle") : "",
    s.collection ? t("titleInCollection", { name: s.collection.name }) : "",
  ]
    .filter(Boolean)
    .join(", ");
}

/** A box set's lines on TV: "3 Titel · 1972–1990" and "1 von 3 gesehen" (the app's boxSetText). */
export function boxLines(t: T, b: S["BoxSet"]): { meta: string; watched: string } {
  const years =
    b.yearFrom === null
      ? ""
      : b.yearTo === null || b.yearTo === b.yearFrom
        ? String(b.yearFrom)
        : `${b.yearFrom}–${b.yearTo}`;
  return {
    meta: [t("collectionTitles", { n: b.titles }), years].filter(Boolean).join(" · "),
    watched:
      b.watched === 0
        ? t("boxSetNotStarted")
        : b.watched >= b.titles
          ? t("boxSetAllWatched")
          : t("boxSetWatched", { n: b.watched, of: b.titles }),
  };
}

/** The initials of a name without a photo ("Al Pacino" → "AP"). */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const first = words.length ? (words[0] as string).charAt(0) : "";
  const last = words.length > 1 ? (words[words.length - 1] as string).charAt(0) : "";
  return (first + last).toUpperCase() || "?";
}

const CREW_KEY = { director: "crewDirector", writer: "crewWriter", creator: "crewCreator" } as const;

/**
 * The cast row with the crew lines (TvFilmMore; the app's castAndCrew): the cast, then the crew with the job as its
 * line ("Regie"); one card per person, the lines joined ("Giulia · Regie").
 */
export function castAndCrew(
  t: T,
  cast: S["CastMember"][],
  crew: S["CrewMember"][],
): { id: string; name: string; role: string | null; photo: S["Image"] | null }[] {
  const out = cast.map((c) => ({ id: c.id, name: c.name, role: c.character, photo: c.photo }));
  for (const c of crew) {
    const job = t(CREW_KEY[c.job]);
    const had = out.filter((p) => p.id === c.id)[0];
    if (!had) out.push({ id: c.id, name: c.name, role: job, photo: c.photo });
    else if (!had.role) had.role = job;
    else if (had.role.split(" · ").indexOf(job) < 0) had.role = `${had.role} · ${job}`;
  }
  return out;
}
