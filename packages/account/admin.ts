// What the admin pages of both apps say the same way (W14.8): a background job's plain name, progress, start and
// failure reason, a backup's words, free space, and the About page's fixed credits. Takes the language, so a test
// needs no app. The screens differ per app; these words do not.
import { type Key, type Lang, strings, translator } from "@catodi/i18n";

/** "1,204 of 1,880" in the language; null without progress. */
export const progressText = (p: { done: number; total: number } | null, l: Lang) =>
  p && p.total > 0
    ? translator(l)("musicOf", { done: p.done.toLocaleString(l), total: p.total.toLocaleString(l) })
    : null;

/** "12 min ago", "3 h ago", or the date for anything older than a day. */
export function ago(iso: string | null, now: number, l: Lang): string {
  if (!iso) return "—";
  const t = translator(l);
  const min = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  if (min < 1) return t("musicJustNow");
  if (min < 60) return t("musicMinAgo", { n: min });
  if (min < 24 * 60) return t("musicHoursAgo", { n: Math.round(min / 60) });
  return new Date(iso).toLocaleDateString(l);
}

/** Kinds by what they do; `prune` and the scans are matched by their ending (below). */
const JOB_NAMES: Record<string, Key> = {
  "playback.warm": "jobWarm",
  "music.podcasts.refresh": "jobPodsRefresh",
  "music.podcasts.download": "jobPodsDownload",
  "music.enrich": "jobEnrich",
  "music.guest-sweep": "jobTidy",
  "music.loudness": "jobLoudness",
  "music.scrobble": "jobScrobble",
  "music.place": "jobPlace",
  "music.playlist-import": "jobPlaylistImport",
  "video.place": "jobPlace",
  "backup.nightly": "jobBackup",
  "backup.unpark": "jobUnpark",
  "catalog.daily": "jobCatalog",
  "catalog.refresh": "jobCatalog",
  "files.purge-trash": "jobTrash",
  "markers.scan": "jobMarkers",
  "ratings.import": "jobRatings",
  "requests.sync": "jobRequests",
  "requests.changed": "jobRequests",
  "transcode.probe": "jobAnalyse",
  "transcode.keyframes": "jobAnalyse",
  "transcode.keyframes-scan": "jobAnalyse",
  "transcode.trickplay": "jobAnalyse",
  "transcode.fingerprint": "jobAnalyse",
  "transcode.prepare": "jobConvert",
  "transcode.live": "jobConvert",
  "disc.repack": "jobRepack",
  "files.change": "jobFiles",
  "transcode.repack": "jobRepack",
  "transcode.frame": "jobFrame",
  "transcode.subtitles": "jobSubtitles",
  "transcode.selftest": "jobSelftest",
  "workers.selftest-nightly": "jobSelftest",
};

/** A background job's name from the language files; a kind nobody has named yet shows as it is. */
export function jobName(kind: string, l: Lang): string {
  const t = translator(l);
  const key = JOB_NAMES[kind];
  if (key) return t(key);
  if (kind.endsWith(".prune") || kind.endsWith(".prune-sessions")) return t("jobTidy");
  if (kind.includes("scan")) return t("jobScan");
  return kind;
}

/** Every unfinished or failed job, and only the newest finished one of each kind: thirty "done" rows say nothing. */
export function tidyJobs<J extends { kind: string; state: string }>(jobs: J[]): J[] {
  const seen = new Set<string>();
  return jobs.filter((j) => {
    if (j.state === "running" || j.state === "queued" || j.state === "failed") return true;
    if (seen.has(j.kind)) return false;
    seen.add(j.kind);
    return true;
  });
}

/**
 * The Tasks page in parts, one row per plain name (reading a file is four kinds): what runs, what comes up (soonest
 * first; `ids` are all a "Run now" starts, `waiting` how many are in line) and how each ended last (failed first, then
 * newest).
 */
export function splitJobs<
  J extends { id: string; kind: string; state: string; runAt: string; finishedAt: string | null; waiting?: number },
>(jobs: readonly J[], l: Lang) {
  const named = (list: J[]) => {
    const rows = new Map<string, J & { ids: string[]; waiting: number }>();
    for (const j of list) {
      const name = jobName(j.kind, l);
      const row = rows.get(name) ?? { ...j, ids: [], waiting: 0 };
      row.ids.push(j.id);
      row.waiting += j.waiting ?? 1;
      rows.set(name, row);
    }
    return [...rows.values()];
  };
  const failedFirst = (a: J, b: J) => Number(b.state === "failed") - Number(a.state === "failed");
  return {
    running: jobs.filter((j) => j.state === "running"),
    coming: named(jobs.filter((j) => j.state === "queued").sort((a, b) => Date.parse(a.runAt) - Date.parse(b.runAt))),
    recent: named(
      jobs
        .filter((j) => j.finishedAt)
        .sort((a, b) => failedFirst(a, b) || Date.parse(b.finishedAt ?? "") - Date.parse(a.finishedAt ?? "")),
    ),
  };
}

/** The word for a job's state (the Music admin's keys, shared). */
export const jobStateKey = (state: string): Key =>
  state === "running"
    ? "musicJobRunning"
    : state === "queued"
      ? "musicJobQueued"
      : state === "done"
        ? "musicJobDone"
        : state === "failed"
          ? "musicJobFailed"
          : "musicJobCancelled";

type JobLike = {
  state: string;
  error: string | null;
  progress: { done: number; total: number } | null;
  startedAt: string | null;
};

/** A failed job's reason in words when the language files know its error code, else the code itself. */
export const failureReason = (code: string | null, l: Lang): string | null =>
  code ? (code in strings.en ? translator(l)(code as Key) : code) : null;

/** The sand line under a job's name: why it failed, or how far it is, and when it started. */
export function jobLine(j: JobLike, now: number, l: Lang): string {
  const t = translator(l);
  const lead =
    j.state === "failed"
      ? t("jobFailedWhy", { why: failureReason(j.error, l) ?? t("errorGeneric") })
      : j.state === "running"
        ? progressText(j.progress, l)
        : null;
  const when = j.startedAt ? t("jobStarted", { when: ago(j.startedAt, now, l) }) : null;
  return [lead, when].filter(Boolean).join(" · ");
}

/** "1.2 GB", "350 MB": decimal units, as disks are sold. */
export function bytesText(n: number): string {
  if (n >= 1e12) return `${(n / 1e12).toFixed(1)} TB`;
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  if (n >= 1e6) return `${Math.round(n / 1e6)} MB`;
  return `${Math.max(1, Math.round(n / 1e3))} kB`;
}

/** "1.2 TB free of 4.0 TB". */
export const spaceLine = (f: { freeBytes: number; totalBytes: number }, l: Lang) =>
  translator(l)("healthFreeLine", { free: bytesText(f.freeBytes), total: bytesText(f.totalBytes) });

/** A disk with less than 5 % (or 20 GB when it is huge) free is a warning: a scan or a download may fail. */
export const spaceLow = (f: { freeBytes: number; totalBytes: number }) =>
  f.totalBytes > 0 && f.freeBytes < Math.min(f.totalBytes * 0.05, 20e9);

/** The commands that put a backup back, for a terminal in the folder with the compose file (core/backup spec). */
export function restoreCommand(service: "catodi" | "catodi-music", folder: string, name: string): string {
  const compose = service === "catodi" ? "docker compose" : "docker compose -f compose.music.yaml";
  return [
    `${compose} stop ${service}`,
    `${compose} run --rm ${service} bun cli.js restore ${folder.replace(/\/$/, "")}/${name}`,
    `${compose} up -d ${service}`,
  ].join("\n");
}

/** What the About page says besides the versions: the TMDB credit (its terms) and the main software Catodi stands on. */
export const TMDB_URL = "https://www.themoviedb.org";
export const LICENCES: readonly { name: string; licence: string }[] = [
  { name: "Bun", licence: "MIT" },
  { name: "Hono", licence: "MIT" },
  { name: "React, React Native, Expo", licence: "MIT" },
  { name: "Drizzle ORM", licence: "Apache-2.0" },
  { name: "PostgreSQL", licence: "PostgreSQL" },
  { name: "FFmpeg", licence: "LGPL-2.1+" },
];
