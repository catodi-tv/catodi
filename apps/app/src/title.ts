// The film and series pages' rules, pure so bun test covers them (boards DeskFilm, PhoneFilm, DeskSeries,
// PhoneSeries): the facts line, the LanguageTable rows, the main button, each episode row's words and menu, the
// collection's box set and how many cast cards fit in a row.
import type { Schemas } from "@catodi/client";
import { clockTime, type translator } from "@catodi/i18n";
import { channelsName, codecName, rangeName } from "@catodi/lang/streams";
import type { LanguageRow } from "@catodi/ui-core";
import type { QueryClient } from "@tanstack/react-query";
import { ratingValue } from "./household.ts";
import { langName, minutes, resolution, trackLang } from "./library.ts";
import { ours, type Who } from "./offline.ts";

type Screen = Schemas["TitleScreen"];
type Copy = Schemas["Copy"];
type Item = Schemas["Item"];
type NextUp = Schemas["NextUp"];
/** One episode's play state on the title screen (`season.played`); absent: unplayed. */
export type EpisodePlayed = NonNullable<Schemas["TitleScreen"]["season"]>["played"][number];
type Box = Schemas["BoxSet"];
type Tr = ReturnType<typeof translator>;

/**
 * "2019 · FSK 12 · 112 Min. · Drama, Thriller · IMDb 7,4 (18.204 Stimmen)"; series count seasons instead: the ones
 * with a tab (episodes here, or some TMDB knows of: `shownSeasons`). `runtimeMs`: the copy that plays (an edition runs
 * longer than the catalogue says).
 */
export function factsLine(s: Screen, t: Tr, locale: string, short = false, runtimeMs = s.title.runtimeMs): string[] {
  const x = s.title;
  const regular = s.seasons.filter((se) => se.number > 0 && (se.episodes > 0 || (se.totalEpisodes ?? 0) > 0)).length;
  const runtime = minutes(runtimeMs);
  const imdb = x.imdbRating
    ? short
      ? `IMDb ${ratingValue(x.imdbRating.value, locale)}`
      : t("imdbRating", {
          value: ratingValue(x.imdbRating.value, locale),
          votes: x.imdbRating.votes.toLocaleString(locale),
        })
    : null;
  return [
    x.year == null ? null : String(x.year),
    x.certification,
    x.kind === "movie" && runtime ? t("minutes", { n: runtime }) : null,
    x.genres.slice(0, 3).join(", ") || null,
    x.kind === "series" && regular > 0 ? t("titleSeasonCount", { n: regular }) : null,
    imdb,
  ].filter((f): f is string => !!f);
}

/**
 * A copy's row detail: "Originalsprache · 4K · HDR10 · Dolby Digital 5.1" from its best version; the sound in the
 * player's words (`codecName`, `channelsName`). Subtitles have their own row (the title page's small chips).
 */
export function copyDetail(c: Copy, original: string | null, t: Tr): string {
  const v = c.versions[0];
  const video = v?.streams.find((s) => s.kind === "video");
  const audio =
    v?.streams.find((s) => s.kind === "audio" && s.language === c.audioLanguage) ??
    v?.streams.find((s) => s.kind === "audio");
  const runtime = c.edition && v ? minutes(v.durationMs) : null;
  return [
    c.audioLanguage && c.audioLanguage === original ? t("titleOriginalLang") : null,
    video ? resolution(video.width, video.height) : null,
    video?.hdr && video.hdr !== "sdr" ? rangeName(video.hdr) : null,
    audio
      ? [codecName(audio.codec), audio.channels ? channelsName(audio.channels) : null].filter(Boolean).join(" ")
      : null,
    runtime ? t("minutes", { n: runtime }) : null,
    c.versions.length && c.versions.every((x) => x.missingSince) ? t("cardMissing") : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** The request row's key for a language; `requestLang` reads it back. */
export const requestKey = (lang: string) => `request:${lang}`;
export const requestLang = (key: string) => (key.startsWith("request:") ? key.slice(8) : null);

/**
 * The LanguageTable rows. A film: one row per copy and edition (key: the copy id). A series: one row per language
 * with episodes (key: the language) and its coverage. Then a dashed request row per language that is not here at
 * all and that `canRequest` allows (a target serves it); a language nobody can request is left out. `picked`: the
 * library languages picked on this device, missing ones offered like the profile's.
 */
export function languageRows(
  s: Screen,
  t: Tr,
  canRequest: (lang: string) => boolean,
  picked: readonly string[] = [],
): LanguageRow[] {
  const original = s.title.originalLanguage;
  const here: LanguageRow[] =
    s.title.kind === "movie"
      ? s.copies.map((c) => ({
          key: c.id,
          title: [trackLang(c.audioLanguage, t), c.edition].filter(Boolean).join(" · "),
          detail: copyDetail(c, original, t),
        }))
      : s.languages
          .filter((l) => l.items > 0)
          .map((l) => ({
            key: l.lang,
            title: langName(l.lang),
            detail: [
              l.lang === original ? t("titleOriginalLang") : null,
              l.items >= l.of
                ? t("titleCoverageAll", { n: l.of })
                : t("titleCoverage", { n: l.items, of: l.of, lang: langName(l.lang) }),
            ]
              .filter(Boolean)
              .join(" · "),
          }));
  const has = s.languages.filter((l) => l.items > 0).map((l) => l.lang);
  const missing = [...new Set([...picked, ...s.languages.map((l) => l.lang)])]
    .filter((l) => !has.includes(l) && canRequest(l))
    .map((l) => ({
      key: requestKey(l),
      title: t("titleLangWish", { lang: langName(l) }),
      detail: t("titleLangNone", { lang: langName(l) }),
      request: true,
    }));
  return [...here, ...missing];
}

/**
 * The language row shown as picked: the one the person tapped while it is offered, else the one Play starts (the
 * server's `defaults`: the remembered language first), else the first.
 */
export function shownRow(s: Pick<Screen, "title" | "defaults">, keys: string[], picked: string | null): string | null {
  const def = s.title.kind === "movie" ? s.defaults.copyId : s.defaults.lang;
  return [picked, def].find((k) => k && keys.includes(k)) ?? keys[0] ?? null;
}

/** The language a series still misses episodes in, when the person may ask for the rest; else null. */
export function partialLang(s: Screen, lang: string | null, canRequest: (lang: string) => boolean): string | null {
  if (s.title.kind !== "series" || !lang) return null;
  const c = s.languages.find((l) => l.lang === lang);
  return c && c.items > 0 && c.items < c.of && canRequest(lang) ? lang : null;
}

/** Progress 0–1 of a resume point; null when there is nothing to resume. */
export function progressOf(positionMs: number | null | undefined, durationMs: number | null | undefined) {
  if (!positionMs || !durationMs || positionMs >= durationMs) return null;
  return positionMs / durationMs;
}

/** "noch 38 Min." */
export const timeLeft = (positionMs: number, durationMs: number, t: Tr) =>
  t("titleTimeLeft", { n: Math.max(1, Math.round((durationMs - positionMs) / 60_000)) });

/** "S2 · F4" */
export const episodeCode = (e: Pick<Item, "season" | "number">, t: Tr) =>
  e.season != null && e.number != null ? t("titleEpisodeCode", { s: e.season, e: e.number }) : null;

/** The series' main button: continue the next-up episode, else play the first available one of the season shown. */
export function seriesPlay(
  next: NextUp | null,
  episodes: readonly Item[],
  t: Tr,
): { item: Item; label: string; positionMs: number } | null {
  if (next) {
    const code = episodeCode(next.item, t) ?? next.item.name;
    return { item: next.item, label: t("titleContinue", { code }), positionMs: next.positionMs ?? 0 };
  }
  const first = episodes.find((e) => e.available);
  if (!first) return null;
  const code = episodeCode(first, t);
  return { item: first, label: code ? t("titleStartEpisode", { code }) : t("play"), positionMs: 0 };
}

/** One EpisodeRow's words: kicker ("Folge 4 · Als nächstes"), "Der Leuchtturm", meta, progress. */
export function episodeView(e: Item, next: NextUp | null, lang: string | null, t: Tr, played?: EpisodePlayed) {
  const isNext = !!next && next.item.id === e.id;
  // The next-up entry's resume point, else the episode's own (started, not finished).
  const at = isNext ? next : played && !played.watched ? played : null;
  const progress = at ? progressOf(at.positionMs, at.durationMs) : null;
  const watched = !isNext && !!played?.watched;
  const runtime = minutes(e.runtimeMs);
  const only = lang && e.langs.length && !e.langs.includes(lang);
  const langs = e.langs.map((l) => l.toUpperCase()).join(" ");
  return {
    next: isNext,
    missing: !e.available,
    progress,
    watched,
    /** Where a tap starts: the resume point when there is one, else the beginning. */
    startMs: progress && at?.positionMs ? at.positionMs : 0,
    kicker: [
      e.number != null ? t("episodeKicker", { n: e.number }) : null,
      isNext ? t("episodeNext") : watched ? t("episodeWatched") : null,
    ]
      .filter(Boolean)
      .join(" · "),
    // The number is the kicker's ("Episode 4"); repeating it in the title ("4. Title") said it twice.
    title: e.name,
    meta: !e.available
      ? t("episodeNotHere")
      : [
          progress && at?.positionMs && at.durationMs
            ? timeLeft(at.positionMs, at.durationMs, t)
            : runtime
              ? t("minutes", { n: runtime })
              : null,
          langs ? (only ? t("episodeOnly", { langs }) : langs) : null,
        ]
          .filter(Boolean)
          .join(" · "),
  };
}

/** A box set's lines: "3 Titel · 1972–1990" and "1 von 3 gesehen" (all watched, not started yet). */
export function boxSetText(b: Box, t: Tr): { meta: string; watched: string } {
  const years =
    b.yearFrom == null
      ? null
      : b.yearTo == null || b.yearTo === b.yearFrom
        ? `${b.yearFrom}`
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

/** Whole cast cards of `card` px with `gap` between them in a row `room` px wide (at least one). */
export const castFits = (room: number, card: number, gap: number) =>
  Math.max(1, Math.floor((room + gap) / (card + gap)));

/** What a mark-watched action sends (markItemWatched, or markTitleWatched for a season up to an episode). */
export type Mark = { item: string } | { season: number; upTo: number };

/**
 * An episode's ⋯ menu ("Als gesehen markieren", "Staffel bis hier als gesehen markieren"): none for an episode with
 * no file; the season up to here only from the second episode on (for the first it says the same).
 */
export function episodeMarks(e: Item, t: Tr, watched = false): { label: string; mark: Mark; watched: boolean }[] {
  if (!e.available) return [];
  if (watched) return [{ label: t("markUnwatched"), mark: { item: e.id }, watched: false }];
  return [
    { label: t("markWatched"), mark: { item: e.id }, watched: true },
    ...(e.season != null && e.number != null && e.number > 1
      ? [{ label: t("markSeasonUpTo"), mark: { season: e.season, upTo: e.number }, watched: true }]
      : []),
  ];
}

/** The crew's role words on a cast card (DeskFilm "Regie", DeskSeries "Idee"). */
const CREW_KEY = { director: "crewDirector", writer: "crewWriter", creator: "crewCreator" } as const;

/**
 * Besetzung with the crew lines (boards DeskFilm, DeskSeries): the cast in its order, then the crew as cards whose
 * line is the job ("Regie", "Drehbuch", "Idee"). A person with several jobs, or who also acts, is one card with the
 * lines joined ("Giulia · Regie").
 */
export function castAndCrew<P>(
  cast: readonly { id: string; name: string; character: string | null; photo: P }[],
  crew: readonly { id: string; name: string; job: Schemas["CrewJob"]; photo: P }[],
  t: Tr,
): { id: string; name: string; role: string | null; photo: P }[] {
  const out = cast.map((c) => ({ id: c.id, name: c.name, role: c.character, photo: c.photo }));
  for (const c of crew) {
    const job = t(CREW_KEY[c.job]);
    const had = out.find((p) => p.id === c.id);
    if (!had) out.push({ id: c.id, name: c.name, role: job, photo: c.photo });
    else if (!had.role?.split(" · ").includes(job)) had.role = had.role ? `${had.role} · ${job}` : job;
  }
  return out;
}

/** A "Mehr wie das" card's `why` line: "Teil von „Nachtzüge“", "Auch mit Alba Ferri", "Regie: …", "Ähnliche Stimmung". */
export function relatedWhy(w: Schemas["RelatedReason"], t: Tr): string {
  const key = {
    collection: "relatedCollection",
    cast: "relatedCast",
    director: "relatedDirector",
    creator: "relatedCreator",
    genre: "relatedGenre",
  } as const;
  return t(key[w.kind], { name: w.name });
}

/** Where the title's download stands on this device (the Download button, README build default 8). */
export type DownloadTile =
  | { kind: "idle" }
  | { kind: "preparing" | "saving"; pct: number | null; ids: string[] }
  | { kind: "paused" | "failed"; ids: string[] }
  | { kind: "done"; ids: string[] };

/** What the device knows beside the records: bytes saved so far (0-1) and the server's state of each download. */
export type DownloadLive = {
  progress: Record<string, number>;
  remote: Record<string, { state: "queued" | "preparing" | "ready" | "failed"; progress: number | null }>;
};

/**
 * The Download button's state from this device's records, counting only this profile's downloads on this
 * server (a shared tablet holds everyone's: `ours`). While any download of the title is not saved yet: failed when one
 * failed (on the server or here), else saving while a file comes (the mean over them), else preparing while the
 * server prepares (its mean, null before it says), else paused. Done when every one is saved, idle without any.
 */
export function downloadTile(
  records: {
    saved: Record<
      string,
      { titleId: string; state: "downloading" | "saved"; server: string; personId: string; profileId?: string }
    >;
    asked: Record<
      string,
      { titleId: string; server?: string; personId?: string; profileId?: string; paused?: boolean; error?: string }
    >;
  },
  ti: string,
  live: DownloadLive,
  who: Who & { server: string },
): DownloadTile {
  const own = (r: Parameters<typeof ours>[0]) => ours(r, who.server, who);
  const waiting = Object.entries(records.asked).filter(([id, a]) => {
    const s = records.saved[id];
    return a.titleId === ti && own(a) && (!s || (own(s) && s.state !== "saved"));
  });
  const ids = waiting.map(([id]) => id);
  const mean = (got: (number | null | undefined)[]) =>
    got.every((p) => p == null) ? null : Math.floor((100 * got.reduce<number>((n, p) => n + (p ?? 0), 0)) / got.length);
  if (waiting.length) {
    if (waiting.some(([id, a]) => a.error || live.remote[id]?.state === "failed")) return { kind: "failed", ids };
    const active = waiting.filter(([, a]) => !a.paused);
    if (active.some(([id]) => live.progress[id] !== undefined))
      return { kind: "saving", pct: mean(ids.map((id) => live.progress[id])), ids };
    if (active.length) return { kind: "preparing", pct: mean(active.map(([id]) => live.remote[id]?.progress)), ids };
    return { kind: "paused", ids };
  }
  const done = Object.entries(records.saved)
    .filter(([, s]) => s.titleId === ti && s.state === "saved" && own(s))
    .map(([id]) => id);
  return done.length ? { kind: "done", ids: done } : { kind: "idle" };
}

/** "endet um 23:54": when a film ends if started now (what is left of it). Times follow the language (10:25 PM in English). */
export function endsLine(leftMs: number | null, nowMs: number, locale: string, t: Tr): string | null {
  if (!leftMs || leftMs <= 0) return null;
  return t("titleEndsAt", { time: clockTime(nowMs + leftMs, locale) });
}

/** "ab 12": a number is a minimum age; a rating like "PG-13" stays as it is. */
export const ageLabel = (cert: string, t: Tr) => (/^\d{1,2}$/.test(cert) ? t("titleAge", { n: cert }) : cert);

/** The title in its original wording, when that differs from the name shown (shown small under the title). */
export const originalNameOf = (x: { name: string; originalName: string | null }) =>
  x.originalName && x.originalName.trim() !== x.name.trim() ? x.originalName : null;

type Season = Schemas["TitleScreen"]["seasons"][number];

/**
 * The sentence an empty season shows, and whether to offer "Staffel N wünschen" (DeskSeasonEmpty): announced (its date
 * is ahead), or known to TMDB but not in the library. null: nothing to say beyond the plain "no episodes".
 */
export function seasonEmptyNote(
  s: Pick<Season, "number" | "airDate" | "totalEpisodes">,
  nowMs: number,
  locale: string,
  t: Tr,
): { title: string; body: string } | null {
  const eps = s.totalEpisodes ?? 0;
  if (s.number === 0) return null;
  if (s.airDate && Date.parse(s.airDate) > nowMs && eps > 0) {
    const date = new Date(s.airDate).toLocaleDateString(locale, {
      day: "numeric",
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    });
    return { title: t("seasonAnnounced", { n: s.number }), body: t("seasonAnnouncedBody", { eps, date }) };
  }
  if (eps > 0) return { title: t("seasonNotHere", { n: s.number }), body: t("seasonNotHereBody", { eps }) };
  return null;
}

/**
 * The season tabs worth offering (V16): a season with episodes in the library, or one with something to say (an
 * announced season, one TMDB knows that the library lacks: DeskSeasonEmpty). Empty specials and unknown seasons go,
 * except the season shown (a link to it).
 */
export const shownSeasons = <S extends Pick<Season, "number" | "episodes" | "airDate" | "totalEpisodes">>(
  seasons: readonly S[],
  current: number | undefined,
  nowMs: number,
  locale: string,
  t: Tr,
): S[] =>
  seasons.filter((x) => x.number === current || x.episodes > 0 || seasonEmptyNote(x, nowMs, locale, t) !== null);

/** A generic season name from the scan or TMDB ("Season 5", "Staffel 5", "Specials"): we say it in the UI's language. */
const GENERIC_SEASON = /^(season|series|staffel|stagione|saison|temporada)\s*0*(\d+)$/i;
const GENERIC_SPECIALS = /^(specials?|extras|speciali|spéciaux|especiales|sonderfolgen)$/i;

/** A season tab's label (V28): its own name when it has one, else "Season N" / "Specials" in the UI's language. */
export function seasonLabel(x: Pick<Season, "number" | "name">, t: Tr): string {
  const name = x.name.trim();
  const generic =
    !name ||
    name === String(x.number) ||
    GENERIC_SEASON.exec(name)?.[2] === String(x.number) ||
    (x.number === 0 && GENERIC_SPECIALS.test(name));
  if (!generic) return name;
  return x.number === 0 ? t("seasonSpecials") : t("seasonN", { n: x.number });
}

/** A watchlist change, written into every cached screen of the title (its `onList`), so no label flips later. */
export function setOnList(qc: QueryClient, scope: readonly unknown[], ti: string, on: boolean) {
  qc.setQueriesData<Screen>({ queryKey: [...scope, "screen", "title", ti] }, (d) => (d ? { ...d, onList: on } : d));
}

type PlayState = Schemas["PlayState"];
type Home = Schemas["HomeScreen"];

/**
 * A mark-watched (`to`: an episode, a season up to an episode, null: the film or the whole series) written into a
 * cached title screen at once, before the server answers: the film's play state, the episodes' rows and their seasons'
 * counts, and the next-up entry it finished. The server's answer replaces it; episodes past the first 60 wait for it.
 */
export function markedScreen(s: Screen, to: Mark | null, watched: boolean): Screen {
  const flip = <P extends { watched: boolean; positionMs: number }>(p: P): P => ({ ...p, watched, positionMs: 0 });
  const hit = (e: Item) =>
    !to || ("item" in to ? e.id === to.item : e.season === to.season && e.number !== null && e.number <= to.upTo);
  const season = s.season;
  // Only the cached season's own episodes: a Continue card's episode may be of another season than the one shown.
  const ids = new Set(season?.items.filter(hit).map((e) => e.id));
  const marked = (id: string) => ids.has(id) || (!!to && "item" in to && id === to.item);
  const was = (season?.played ?? []).filter((p) => ids.has(p.itemId) && p.watched).length;
  const playState: PlayState | null =
    s.title.kind === "movie" && !to
      ? flip(s.playState ?? blankState(s.copies[0]?.itemId ?? ""))
      : s.playState && marked(s.playState.itemId)
        ? flip(s.playState)
        : s.playState;
  return {
    ...s,
    playState,
    nextUp: watched && s.nextUp && (!to || marked(s.nextUp.item.id)) ? null : s.nextUp,
    season: season && {
      ...season,
      played: [
        ...season.played.filter((p) => !ids.has(p.itemId)),
        ...[...ids].map((id) =>
          flip(season.played.find((p) => p.itemId === id) ?? { itemId: id, durationMs: null, positionMs: 0, watched }),
        ),
      ],
    },
    seasons: s.seasons.map((x) =>
      !to
        ? { ...x, watched: watched ? x.episodes : 0 }
        : x.number === season?.number
          ? { ...x, watched: Math.min(x.episodes, Math.max(0, x.watched + (watched ? ids.size : 0) - was)) }
          : x,
    ),
  };
}

const blankState = (itemId: string): PlayState => ({
  itemId,
  audioLang: null,
  durationMs: null,
  edition: null,
  finishedAt: null,
  playCount: 0,
  positionMs: 0,
  subtitle: null,
  updatedAt: new Date(0).toISOString(),
  versionId: null,
  watched: false,
});

/** Home after a mark-watched: the Continue cards of the episode (`item`) or of the whole title leave at once. */
export const markedHome = (h: Home, ti: string, item?: string): Home => ({
  ...h,
  continue: h.continue.filter((c) => (item ? c.item.id !== item : c.item.titleId !== ti)),
});

/**
 * Marks watched (or unwatched) at once, like My list: the title's cached screens and Home's Continue row change before
 * `send` goes out, and go back as they were when the server refuses (the caller toasts the reason). Then every screen
 * and the next-up rows read again, for what only the server knows (the next episode, the counts past 60).
 */
export async function markWatched(
  qc: QueryClient,
  scope: readonly unknown[],
  m: { ti: string; to: Mark | null; watched: boolean },
  send: () => Promise<unknown>,
) {
  const title = { queryKey: [...scope, "screen", "title", m.ti] };
  const home = { queryKey: [...scope, "screen", "home"] };
  const saved = [...qc.getQueriesData(title), ...qc.getQueriesData(home)];
  // A refetch on its way would land the old answer over the mark.
  await Promise.all([qc.cancelQueries(title), qc.cancelQueries(home)]);
  qc.setQueriesData<Screen>(title, (d) => d && markedScreen(d, m.to, m.watched));
  const season = m.to && !("item" in m.to);
  if (m.watched && !season)
    qc.setQueriesData<Home>(home, (d) => d && markedHome(d, m.ti, m.to && "item" in m.to ? m.to.item : undefined));
  try {
    await send();
  } catch (e) {
    for (const [key, data] of saved) qc.setQueryData(key, data);
    throw e;
  }
  void qc.invalidateQueries({ queryKey: [...scope, "screen"] });
  void qc.invalidateQueries({ queryKey: [...scope, "next-up"] });
}
