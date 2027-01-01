// Pure helpers of the admin and settings pages, so bun test covers them without a screen.
import type { Schemas } from "@catodi/client";
import { type Key, strings } from "@catodi/i18n";

/** How a person signs in, as the People table's words: password (and two steps), proxy, identity provider. */
export function signInKeys(u: Pick<Schemas["User"], "hasPassword" | "totp" | "proxyEmail" | "oidc">): Key[] {
  const out: Key[] = [];
  if (u.hasPassword) out.push("authPassword");
  if (u.hasPassword && u.totp) out.push("authTwoStep");
  if (u.proxyEmail) out.push("authProxy");
  if (u.oidc.linked || u.oidc.email) out.push("authOidc");
  return out.length ? out : ["authNone"];
}

/** The tone of a scan line on a library card: running is blue, failed red, never scanned dim. */
export function scanTone(state: Schemas["ScanSummary"]["state"]): "requested" | "danger" | "dust" | "sand" {
  if (state === "queued" || state === "running") return "requested";
  if (state === "failed") return "danger";
  return state === "never" ? "dust" : "sand";
}

/** A running scan's share done, 0–1, or null when it is not running or has no total yet. */
export function scanShare(s: Pick<Schemas["ScanSummary"], "state" | "progress">): number | null {
  if ((s.state !== "queued" && s.state !== "running") || !s.progress?.total) return null;
  return Math.min(1, s.progress.done / s.progress.total);
}

/** The audio order after moving one language: `up` swaps it with the one before, else it is removed. */
export function moveLanguage(list: readonly string[], code: string, up: boolean): string[] {
  const i = list.indexOf(code);
  if (i < 0) return [...list];
  if (!up) return list.filter((c) => c !== code);
  if (i === 0) return [...list];
  const out = [...list];
  [out[i - 1], out[i]] = [out[i] as string, out[i - 1] as string];
  return out;
}

/**
 * Problem reports of the same person, file and error as one (Admin → Playback), newest first: `count` of them in `ids`,
 * the first one at `since`. Without an error code, what set them off tells them apart; every note is kept.
 */
export function groupReports(reports: readonly Schemas["ReportSummary"][]) {
  const groups = new Map<string, Schemas["ReportSummary"] & { ids: string[]; since: string; notes: string[] }>();
  for (const r of reports) {
    const key = [r.person.id, r.versionId, r.errorCode ?? r.triggers.join()].join("|");
    const g = groups.get(key) ?? { ...r, ids: [], since: r.createdAt, notes: [] };
    g.ids.push(r.id);
    g.since = r.createdAt;
    if (r.note && !g.notes.includes(r.note)) g.notes.push(r.note);
    groups.set(key, g);
  }
  return [...groups.values()];
}

/** An error code as the person's words when the strings have it, else null (the page shows the code itself). */
export const codeKey = (code: string | null | undefined): Key | null =>
  code && code in strings.en ? (code as Key) : null;

/** The self-tuned kinds of a worker's `parallel` in the Libraries page's words (never the raw kind), in this order. */
export function parallelKeys(p: Record<string, number> | undefined): [Key, number][] {
  const words: [string, Key][] = [
    ["trickplay", "workerParallelTrickplay"],
    ["keyframes", "workerParallelKeyframes"],
    ["fingerprint", "workerParallelFingerprint"],
  ];
  return words.flatMap(([kind, key]) => (p?.[kind] === undefined ? [] : [[key, p[kind]] as [Key, number]]));
}
