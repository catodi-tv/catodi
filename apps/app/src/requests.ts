// Requests in the app (core/requests spec §9): who may request, which target fits a language, the status and phase
// line and "Recently available". Pure, so bun test covers it; the queries and parts are in requests-ui.tsx.
import type { Schemas } from "@catodi/client";
import type { Key } from "@catodi/i18n";
import type { Me } from "./api.ts";

export type Request = Schemas["Request"];
export type Target = Schemas["RequestTarget"];
type Kind = "movie" | "series";
type T = (key: Key, vars?: Record<string, string | number>) => string;

/** How often an open requests screen asks again (phases move; no push, D6). */
export const POLL_MS = 30_000;

/** A kids profile or a person without the request flag gets no request button (spec §3). */
export const canRequest = (me: Me | null) => !!me && me.flags.request && me.profile?.kidsMaxAge == null;
export const canManage = (me: Me | null) =>
  !!me && (me.role === "admin" || me.role === "manager") && me.profile?.kidsMaxAge == null;

/**
 * Whether the requests page is offered (header, Home, settings): to managers always, to a requester only while an
 * enabled target exists (the music app's `showRequests`); targets still unknown: not yet, so nothing flashes.
 */
export const showRequests = (me: Me | null, targets: readonly Target[] | undefined) =>
  canManage(me) || (canRequest(me) && !!targets?.some((x) => x.enabled));

/** The request subject of a library title: its TMDB key, or null when it is known by file name only. */
export const subjectOf = (kind: Kind, tmdb: number | null) =>
  tmdb == null ? null : `tmdb:${kind === "movie" ? "movie" : "tv"}:${tmdb}`;

/** The enabled target that would take a request of this kind in `lang`: its language's, else the any-language one. */
export function targetFor(targets: readonly Target[], kind: Kind, lang: string): Target | null {
  const mine = targets.filter((x) => x.enabled && x.kind === kind);
  return mine.find((x) => x.language === lang) ?? mine.find((x) => x.language === null) ?? null;
}

export type AgainProblem = NonNullable<Schemas["RequestAgain"]>["problem"];
export const AGAIN: Record<AgainProblem, Key> = { broken: "againBroken", "better-quality": "againBetter" };

/**
 * What a request again may name for something the library has: broken wherever a target takes it, better quality
 * only where that target has a 4K profile. `lang` null: the profile's language decides, so the any-language target
 * (else the first of the kind) stands in. Single episodes need a target that takes them. Empty: no request again.
 */
export function againProblems(
  targets: readonly Target[],
  kind: Kind,
  lang: string | null,
  episodes = false,
): AgainProblem[] {
  const mine = targets.filter((x) => x.enabled && x.kind === kind);
  const tg = lang ? targetFor(targets, kind, lang) : (mine.find((x) => x.language === null) ?? mine[0] ?? null);
  if (!tg || (episodes && !tg.scopes.includes("episodes"))) return [];
  return tg.quality4k ? ["broken", "better-quality"] : ["broken"];
}

/**
 * Whether a list of titles the library lacks, of these kinds, shows (owner): only when an enabled request target takes
 * one of them, for everyone. `wish` is the server's (`NewScreen.wish`); still unknown (loading), nothing shows, so a
 * list never flashes up and vanishes.
 */
export const wishShown = (wish: readonly string[] | undefined, kinds: readonly Kind[]) =>
  !!wish && kinds.some((k) => wish.includes(k));

type NewTab = Schemas["NewTab"];
type NewTabKey = "newTabEpisodes" | "newTabAdded" | "newTabTrending" | "newTabCinema" | "newTabUpcoming";
/** "Neu und bald"'s tabs; those with `wish` list titles to wish for and show only per `wishShown`. */
export const NEW_TABS: { tab: NewTab; label: NewTabKey; wish?: Kind[] }[] = [
  { tab: "episodes", label: "newTabEpisodes" },
  { tab: "added", label: "newTabAdded" },
  { tab: "trending", label: "newTabTrending", wish: ["movie", "series"] },
  { tab: "cinema", label: "newTabCinema", wish: ["movie"] },
  { tab: "upcoming", label: "newTabUpcoming", wish: ["movie"] },
];

/** The tabs that show for this `wish`, and the one to open: `want` while it shows, else the first (episodes). */
export function newTabs(wish: readonly string[] | undefined, want: NewTab) {
  const tabs = NEW_TABS.filter((x) => !x.wish || wishShown(wish, x.wish));
  return { tabs, tab: tabs.some((x) => x.tab === want) ? want : (tabs[0]?.tab ?? "episodes") };
}

type Ep = { season: number; episode: number };
/** "S1E3, S1E5–E9, S2E1" for a request's single episodes, in order; three and more in a row as one range. */
export function episodeList(eps: readonly Ep[]): string {
  const runs: { season: number; from: number; to: number }[] = [];
  for (const e of [...eps].sort((a, b) => a.season - b.season || a.episode - b.episode)) {
    const last = runs.at(-1);
    if (last && last.season === e.season && last.to === e.episode - 1) last.to = e.episode;
    else runs.push({ season: e.season, from: e.episode, to: e.episode });
  }
  return runs
    .flatMap((r) => {
      const one = `S${r.season}E${r.from}`;
      return r.to === r.from ? one : r.to === r.from + 1 ? [one, `S${r.season}E${r.to}`] : `${one}–E${r.to}`;
    })
    .join(", ");
}

/** A long season's episodes in parts of 50, so the request sheet never holds hundreds of chips at once. */
export const episodeParts = (n: number) =>
  Array.from({ length: Math.ceil(n / 50) }, (_, i) => ({ from: i * 50 + 1, to: Math.min(n, (i + 1) * 50) }));

/**
 * The languages a request of this kind can name; null stands for "any" (the profile's language decides). `have`
 * (request search) drops the languages the library holds it in already, and "any" for a film held in any language.
 */
export const requestLangs = (targets: readonly Target[], kind: Kind, have: readonly string[] = []): (string | null)[] =>
  targets
    .filter((x) => x.enabled && x.kind === kind)
    .map((x) => x.language)
    .filter((l) => (l === null ? kind === "series" || have.length === 0 : !have.includes(l)));

/** The target that takes a request in `lang` (null: the any-language one). */
export const targetOfLang = (targets: readonly Target[], kind: Kind, lang: string | null) =>
  lang
    ? targetFor(targets, kind, lang)
    : (targets.find((x) => x.enabled && x.kind === kind && x.language === null) ?? null);

/**
 * Whether a request button sends at once: a film in its one offered language, where no 4K question comes. Anything
 * with a choice (a language, a series' seasons or episodes, HD or 4K) opens the request sheet first, and so does every
 * button with `sheet` (New and soon, the person page: what the title is shows first; owner decision 4).
 */
export const requestAtOnce = (
  targets: readonly Target[],
  kind: Kind,
  offer: readonly (string | null)[],
  sheet = false,
) => !sheet && kind === "movie" && offer.length === 1 && !targetOfLang(targets, kind, offer[0] ?? null)?.quality4k;

/** The sheet's first language: the first of find's targets (the profile's language first) that is offered. */
export const sheetLang = (offer: readonly (string | null)[], fits: readonly { language: string | null }[]) =>
  fits.find((f) => offer.includes(f.language))?.language ?? offer[0] ?? null;

export type SheetScope = "all" | "season" | "episodes";
/** What the sheet sends: the language, then a series' scope (every season, one season, or the picked episodes). */
export function sheetBody(
  subject: string,
  o: { language: string | null; scope: SheetScope; season: number | null; episodes: Ep[]; quality4k: boolean },
) {
  return {
    subject,
    ...(o.language ? { language: o.language } : {}),
    ...(o.scope === "season" && o.season != null ? { seasons: [o.season] } : {}),
    ...(o.scope === "episodes" ? { episodes: o.episodes } : {}),
    ...(o.quality4k ? { quality: "4k" as const } : {}),
  };
}

/**
 * "Auf {lang} wünschen" in a card's menu: the languages a target takes for the card's kind that the card lacks. Only
 * when the card names all its languages (no `+N`), so a hidden language is never offered.
 */
export function wishLangs(
  card: { kind: Kind; langs: readonly string[]; moreLangs: number },
  targets: readonly Target[],
) {
  if (card.moreLangs > 0) return [];
  const langs = targets.flatMap((x) =>
    x.enabled && x.kind === card.kind && x.language && !card.langs.includes(x.language) ? [x.language] : [],
  );
  return [...new Set(langs)];
}

const PHASE: Record<string, Key> = {
  queued: "phaseQueued",
  searching: "phaseSearching",
  importing: "phaseImporting",
  "not-found": "phaseNotFound",
  stalled: "phaseStalled",
};

/** "Downloading · 40 %" while processing, else the status in words (failed with its reason when known). */
export function statusText(r: Pick<Request, "status" | "detail" | "reason"> & { phase: unknown }, t: T): string {
  // The client types the phase as a plain object (CRP Phase in @catodi/request); only these fields are read.
  const p = r.phase as { kind: string; pct?: number; releaseAt?: string | null } | null;
  if (r.status === "processing" && p) {
    if (p.kind === "downloading") return t("phaseDownloading", { pct: Math.floor(p.pct ?? 0) });
    if (p.kind === "waiting")
      return p.releaseAt ? t("phaseWaitingUntil", { date: p.releaseAt.slice(0, 10) }) : t("phaseWaiting");
    return t(PHASE[p.kind] ?? "phaseQueued");
  }
  const status = t(STATUS[r.status]);
  if (r.status === "declined" && r.reason) return `${status}: ${r.reason}`;
  if (r.status === "failed" && r.detail?.message) return `${status}: ${r.detail.message}`;
  return status;
}

export const STATUS: Record<Request["status"], Key> = {
  pending: "requestPending",
  approved: "requestApproved",
  processing: "requestProcessing",
  available: "requestAvailable",
  declined: "requestDeclined",
  failed: "requestFailed",
  cancelled: "requestCancelled",
};

/**
 * Where a request stands on the RequestStatus bar (five steps: requested, searching, downloading, importing,
 * available) and how it is painted. Declined and failed show their reason in danger, without the bar; a cancelled
 * one is over too: a neutral line, no bar.
 */
export function requestSteps(r: Pick<Request, "status"> & { phase: unknown }): {
  done: number;
  state: "progress" | "available" | "failed" | "ended";
} {
  if (r.status === "available") return { done: 5, state: "available" };
  if (r.status === "cancelled") return { done: 0, state: "ended" };
  if (r.status === "declined" || r.status === "failed") return { done: 0, state: "failed" };
  const kind = r.status === "processing" ? (r.phase as { kind?: string } | null)?.kind : undefined;
  const step: Record<string, number> = { searching: 2, "not-found": 2, stalled: 3, downloading: 3, importing: 4 };
  return { done: (kind && step[kind]) || 1, state: "progress" };
}

/** "2 hours ago" in the person's language; the date where Intl cannot say it (older Hermes). */
export function ago(iso: string, now: number, locale: string): string {
  const s = Math.round((Date.parse(iso) - now) / 1000);
  if (typeof Intl.RelativeTimeFormat !== "function") return iso.slice(0, 10);
  const f = new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "short" });
  const a = Math.abs(s);
  if (a < 60) return f.format(0, "minute");
  if (a < 3600) return f.format(Math.trunc(s / 60), "minute");
  if (a < 86_400) return f.format(Math.trunc(s / 3600), "hour");
  if (a < 30 * 86_400) return f.format(Math.trunc(s / 86_400), "day");
  return iso.slice(0, 10);
}
