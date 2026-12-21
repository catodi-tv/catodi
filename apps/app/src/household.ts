// Pure helpers of the wave 4 screens (bun test covers them): ratings, list entries, moves, share links, health and
// content-report labels. No React here.
import type { Schemas } from "@catodi/client";
import { ratingValue as sharedRating } from "@catodi/client/home";
import type { Key } from "@catodi/i18n";

/** The parts of a list entry the screens read (the generated `ListEntry` types `card` oddly, so structural). */
export type ListEntry = {
  ref: string;
  card: { id: string; name: string } | null;
  item: { item: Schemas["Item"]; titleName: string } | null;
  wanted: { name: string; year: number | null } | null;
};
export type SmartFilter = NonNullable<Schemas["SmartFilter"]>;

/** "7.8" in the person's locale (one decimal, as IMDb shows it); empty for no rating. */
export const ratingValue = (v: number | null | undefined, locale = "en") => sharedRating(v, locale);

/** The entry before `ref`, for "move up" (moveListEntry takes `before`); undefined when it is first or not there. */
export function moveUpBefore<T>(entries: readonly T[], at: number, refOf: (e: T) => string): string | undefined {
  return at > 0 && at < entries.length ? refOf(entries[at - 1] as T) : undefined;
}

/** What one list entry shows: a title (card), a playlist item, or a wanted subject not in the library yet. */
export function entryLabel(e: ListEntry): { name: string; titleId: string | null; itemId: string | null } {
  if (e.card) return { name: e.card.name, titleId: e.card.id, itemId: null };
  if (e.item) {
    const { item, titleName } = e.item;
    const name =
      item.kind === "episode" && item.season != null && item.number != null
        ? `${titleName} · ${item.season}×${String(item.number).padStart(2, "0")} ${item.name}`
        : titleName || item.name;
    return { name, titleId: item.titleId, itemId: item.id };
  }
  const w = e.wanted;
  return { name: w ? (w.year ? `${w.name} (${w.year})` : w.name) : e.ref, titleId: null, itemId: null };
}

/** The four fields the smart list form edits. */
export type SmartFields = {
  kind: "movie" | "series" | null;
  unwatched: boolean;
  minRating: number | null;
  sort: SmartFilter["sort"];
};

/**
 * The smart list filter the form builds: only the fields set, so an empty form is the whole library. Editing keeps
 * what the form does not show (`base`: languages, genres, years an assistant set over MCP).
 */
export function smartFilter(f: SmartFields, base: SmartFilter | null = null): SmartFilter {
  const { kind: _k, unwatched: _u, minRating: _m, sort: _s, ...rest } = base ?? { sort: f.sort };
  return {
    ...rest,
    sort: f.sort,
    ...(f.kind ? { kind: f.kind } : {}),
    ...(f.unwatched ? { unwatched: true } : {}),
    ...(f.minRating != null ? { minRating: f.minRating } : {}),
  };
}

/** The form's fields of a saved filter (a new list: the empty form). */
export const smartFields = (f: SmartFilter | null): SmartFields => ({
  kind: f?.kind ?? null,
  unwatched: !!f?.unwatched,
  minRating: f?.minRating ?? null,
  sort: f?.sort ?? "added",
});

/** Days a share link may run (core/share: 1-30); the form offers these. */
export const SHARE_DAYS = [1, 7, 30] as const;

export const problemKey: Record<Schemas["ContentProblem"], Key> = {
  "wrong-match": "problemWrongMatch",
  "wrong-language": "problemWrongLanguage",
  "bad-subtitles": "problemBadSubtitles",
  "audio-out-of-sync": "problemAudioSync",
  "bad-quality": "problemBadQuality",
  "missing-episode": "problemMissingEpisode",
  other: "problemOther",
};

export const reportStateKey: Record<Schemas["ContentReport"]["state"], Key> = {
  open: "contentStateOpen",
  fixed: "contentStateFixed",
  "wont-fix": "contentStateWontFix",
};

export const issueKey: Record<Schemas["HealthIssueKind"], Key> = {
  missing: "healthMissing",
  unmatched: "healthUnmatched",
  "probe-failed": "healthProbeFailed",
};

/** Megabytes or gigabytes for a file size. */
export function fileSize(bytes: number, locale = "en"): string {
  const gb = bytes / 1e9;
  return gb >= 1
    ? `${gb.toLocaleString(locale, { maximumFractionDigits: 1 })} GB`
    : `${Math.max(1, Math.round(bytes / 1e6)).toLocaleString(locale)} MB`;
}
