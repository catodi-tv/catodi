// Words for the admin page (board DeskAdmin): the shared ones of packages/account/admin.ts, kept under this path for
// the screens and the test that already import them, and what only the Music pages need.
import { tidyJobs } from "@catodi/account";

export { ago, jobName, progressText, tidyJobs } from "@catodi/account";

/**
 * The admin page's two lists of background tasks: `coming` holds the next run of each kind, soonest first; `recent` the
 * running ones, then what ended, newest first (only the last finished one of a kind, every failed one).
 */
export function splitJobs<J extends { kind: string; state: string; runAt: string }>(jobs: readonly J[]) {
  const queued = jobs.filter((j) => j.state === "queued").sort((a, b) => Date.parse(a.runAt) - Date.parse(b.runAt));
  const rest = tidyJobs(jobs.filter((j) => j.state !== "queued"));
  return {
    coming: queued.filter((j, i) => queued.findIndex((x) => x.kind === j.kind) === i),
    recent: [...rest.filter((j) => j.state === "running"), ...rest.filter((j) => j.state !== "running")].slice(0, 30),
  };
}

/** A health issue (contract `MusicHealthIssue`, the part the page shows). */
export type HealthIssue = {
  id: string;
  kind: string;
  albumId: string | null;
  detail: string[];
  files: { path: string }[];
};

/**
 * What one health issue shows: its heading, the codes behind it (the tags missing, why two files are duplicates) and
 * the lines under it (files, a playlist's entries). An album without a cover is named by its folder.
 */
export function healthLines(i: HealthIssue): { title: string; codes: string[]; lines: string[] } {
  const paths = i.files.map((f) => f.path);
  const first = paths[0] ?? "";
  if (i.kind === "playlist-entry") return { title: i.detail[0] ?? "", codes: [], lines: i.detail.slice(1) };
  if (i.kind === "missing-art") {
    const folder = first.split("/").slice(0, -1).join("/");
    return folder && paths.every((p) => p.startsWith(`${folder}/`))
      ? { title: folder, codes: [], lines: paths.map((p) => p.slice(folder.length + 1)) }
      : { title: first, codes: [], lines: paths.slice(1) };
  }
  return { title: first, codes: i.detail, lines: paths.slice(1) };
}
