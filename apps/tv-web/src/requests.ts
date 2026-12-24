// The TV shows request status only: on a title's page, the person's own latest request for it, with
// its phase while it is on its way. Requesting happens in the app. ES2019 only (no `?.`, no `??`) for Chromium 79.
import { type Key, longDay } from "@catodi/i18n";
import type { S } from "./api.ts";

type T = (key: Key, vars?: Record<string, string | number>) => string;
type Phase = { kind: string; pct?: number; releaseAt?: string | null };

export const requestsPath = "/api/v1/requests?mine=true&limit=100";

/** The request subject of a library title (its TMDB key), or null. */
export const subjectOf = (title: Pick<S["Title"], "kind" | "externalIds">) =>
  title.externalIds.tmdb === null ? null : `tmdb:${title.kind === "movie" ? "movie" : "tv"}:${title.externalIds.tmdb}`;

const STATUS: Record<S["RequestStatus"], Key> = {
  pending: "requestPending",
  approved: "requestApproved",
  processing: "requestProcessing",
  available: "requestAvailable",
  declined: "requestDeclined",
  failed: "requestFailed",
  cancelled: "requestCancelled",
};
const PHASE: Record<string, Key> = {
  queued: "phaseQueued",
  searching: "phaseSearching",
  importing: "phaseImporting",
  "not-found": "phaseNotFound",
  stalled: "phaseStalled",
};

/** "Request: Downloading · 40 %" for the newest of the person's requests for `subject` (cancelled ones skipped). */
export function requestLine(t: T, items: S["Request"][], subject: string | null): string | null {
  if (!subject) return null;
  const r = items.filter((x) => x.subject === subject && x.status !== "cancelled")[0]; // newest change first
  if (!r) return null;
  const p = r.phase as unknown as Phase | null;
  let status = t(STATUS[r.status]);
  if (r.status === "processing" && p) {
    if (p.kind === "downloading") status = t("phaseDownloading", { pct: Math.floor(p.pct || 0) });
    else if (p.kind === "waiting")
      status = p.releaseAt ? t("phaseWaitingUntil", { date: longDay(p.releaseAt, t("tvLocale")) }) : t("phaseWaiting");
    else status = t(PHASE[p.kind] || "phaseQueued");
  } else if (r.status === "declined" && r.reason) status = `${status}: ${r.reason}`;
  const lang = r.scope.language ? ` (${r.scope.language.toUpperCase()})` : "";
  return t("tvRequest", { status: status + lang });
}
