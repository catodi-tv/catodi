// What Music Home shows, as plain data (README "Home rhythm": each title once; designer default for Music Home).
// Weiterhören is the albums of the recent listens, newest first; "Deine Alben" the favourite albums; "Neu in der
// Mediathek" the newest albums neither already shows. Mixes are not single titles, so they do not count.
import { passing } from "@catodi/account";
import { type Key, type Lang, translator } from "@catodi/i18n";
import { here } from "./volume.ts";

/** The listens' albums or tracks in the listens' order (newest first), at most `max`, each once. */
export function recentOnce<A extends { id: string }>(fromListens: readonly (A | null | undefined)[], max: number): A[] {
  const seen = new Set<string>();
  const out: A[] = [];
  for (const a of fromListens) {
    if (!a || seen.has(a.id)) continue;
    seen.add(a.id);
    out.push(a);
    if (out.length === max) break;
  }
  return out;
}

/**
 * Home's album rows with each album once in "Neu": Weiterhören, "Deine Alben" and the new releases keep theirs (the
 * second is the person's own shelf, with "Alle zeigen"), "Neu" leaves out what they show (never just its first N
 * cards, which would hide the newest).
 */
export function homeRows<R extends { id: string }, F extends { id: string }, A extends { id: string }>(
  recent: readonly R[],
  favourites: readonly F[],
  newest: readonly A[],
  max: number,
  released: readonly (string | undefined)[] = [],
) {
  const shown = new Set<string | undefined>([...[...recent, ...favourites].map((a) => a.id), ...released]);
  return {
    recent: [...recent],
    favourites: [...favourites],
    fresh: newest.filter((a) => !shown.has(a.id)).slice(0, max),
  };
}

/** The greeting by the hour of the day. */
export const greeting = (hour: number): Key =>
  hour >= 5 && hour < 12 ? "musicMorning" : hour >= 12 && hour < 18 ? "musicAfternoon" : "musicEvening";

export type MixLike = {
  kind: "daily" | "genre" | "rediscover" | "new" | "listenbrainz";
  titleParts: { artists?: string[]; genre?: string; n?: number; name?: string };
};

/** A playlist ListenBrainz made for the profile as a mix: "Weekly Jams for ada, week of 2026-11-16 Mon" is "Weekly
 * Jams". Its ID is ListenBrainz' own, never `mx_…`. */
export const madeMix = <T>(p: { id: string; title: string; tracks: T[] }) => ({
  id: p.id,
  kind: "listenbrainz" as const,
  titleParts: { name: p.title.replace(/ for [^,]+(, week of .*)?$/, "") },
  tracks: p.tracks,
  trackCount: p.tracks.length,
});

/** When a release came or comes out, as exactly as its date says: "2027", "February 2027" or "20 Nov 2026". */
export function releaseDate(date: string, l: Lang): string {
  const [y = 0, m, d] = date.split("-").map(Number);
  if (!m) return String(y);
  return new Date(y, m - 1, d ?? 1).toLocaleDateString(l, {
    year: "numeric",
    month: d ? "short" : "long",
    day: d ? "numeric" : undefined,
  });
}

/** A mix's generated cover: its kicker, title and subtitle, and the cover ground (`gen-*`). */
export function mixFace(
  m: MixLike,
  t: (k: Key, v?: Record<string, string | number>) => string,
): { kicker: string; title: string; meta: string; ground: "amber" | "teal" | "plum" | "ink" | "rust" } {
  const names = (m.titleParts.artists ?? []).slice(0, 2).join(", ");
  const meta = names ? t("musicMixArtists", { names }) : "";
  switch (m.kind) {
    case "daily": {
      const n = m.titleParts.n ?? 1;
      return {
        kicker: t("musicMixDaily", { n }),
        title: t("musicMixDailyTitle"),
        meta,
        ground: (["amber", "teal", "ink"] as const)[(n - 1) % 3] ?? "amber",
      };
    }
    case "genre":
      return { kicker: t("musicMixGenre"), title: m.titleParts.genre ?? "", meta, ground: "rust" };
    case "listenbrainz":
      return { kicker: "ListenBrainz", title: m.titleParts.name ?? "", meta, ground: "ink" };
    case "rediscover":
      return { kicker: t("musicMixRediscover"), title: t("musicMixRediscoverTitle"), meta, ground: "plum" };
    default:
      return { kicker: t("musicMixNew"), title: t("musicMixNewTitle"), meta, ground: "teal" };
  }
}

/** The four layouts by window width (README "Catodi Music layouts by width"). */
export type Layout = "phone" | "rail" | "railTop" | "side";
export const layoutFor = (width: number): Layout =>
  width < 768 ? "phone" : width < 1024 ? "rail" : width < 1200 ? "railTop" : "side";
/** From 1440 the queue column sits beside the content. */
export const queueColumn = (width: number) => width >= 1440;
/** The sidebar's, the icon rail's and the queue column's widths. */
export const SIDE = 240;
export const RAIL = 84;
export const COLUMN = 360;

export const COLUMN_KEY = "catodi.music.queue-column";
/** Whether the queue column stays open, remembered on this device: open until someone closes it. */
export function loadColumn(store: Pick<Storage, "getItem"> | null = here()): boolean {
  try {
    return store?.getItem(COLUMN_KEY) !== "closed";
  } catch {
    return true;
  }
}
export function saveColumn(open: boolean, store: Pick<Storage, "setItem"> | null = here()) {
  try {
    store?.setItem(COLUMN_KEY, open ? "open" : "closed");
  } catch {}
}

/** How long a list of durations takes together, minutes rounded up: "45 min", "1 h 5 min". */
export function lengthText(ms: readonly number[], l: Lang): string {
  const all = Math.ceil(ms.reduce((a, b) => a + b, 0) / 60_000);
  const h = Math.floor(all / 60);
  return h ? translator(l)("musicHoursMinutes", { h, min: all % 60 }) : translator(l)("musicMinutes", { n: all });
}

/**
 * The year whose Wrapped card Home shows now (answers 1, 2): from 1 December of that year, once the server lists it,
 * until the end of 31 January. Null outside the season. `years` are the ones the server has.
 */
export function wrappedSeason(now: Date, years: readonly number[]): number | null {
  const y = now.getMonth() === 0 ? now.getFullYear() - 1 : now.getFullYear();
  const inSeason = now.getMonth() === 11 || now.getMonth() === 0;
  return inSeason && years.includes(y) ? y : null;
}

/**
 * What Home shows besides its rows (MUSIC-36): a failed load with nothing to show is "down" (the server is
 * unreachable), never "empty"; "No music yet" is only for a server that answered with nothing.
 */
export const homeState = (loading: boolean, failed: boolean, hasRows: boolean) =>
  loading ? "loading" : hasRows ? "rows" : failed ? "down" : "empty";
/**
 * Every query's `refetchInterval` (app/_layout.tsx): while its server is out of reach, it tries again every 15 s, so
 * a page comes back by itself once the server answers (MUSIC-36). A refusal (404, 403) answers the same next time. A
 * browser that knows it is offline waits for its network instead (`refetchOnReconnect`).
 */
export const retryWhileDown = (q: { state: { error: unknown } }) =>
  passing(q.state.error) && globalThis.navigator?.onLine !== false ? 15_000 : false;
