// Words for the admin page (board DeskAdmin): the shared ones of packages/account/admin.ts, kept under this path for
// the screens and the test that already import them, and what only the Music pages need.
import type { library } from "@catodi/contract/music";
import type { Key } from "@catodi/i18n";
import type { z } from "zod";

export { ago, jobName, progressText } from "@catodi/account";

export type HealthIssue = z.output<typeof library.HealthIssue>;

/**
 * What one health issue shows: its heading, the codes behind it (the tags missing) and the lines under it (files, a
 * playlist's entries). An album without a cover is named by its folder.
 */
export function healthLines(i: { kind: string; detail: string[]; files: { path: string }[] }): {
  title: string;
  codes: string[];
  lines: string[];
} {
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

/** "FLAC 24/96", "MP3 320": what tells two files of one song apart by ear. */
export const soundOf = (a: NonNullable<HealthIssue["files"][number]["audio"]>) =>
  a.lossless && a.bitDepth
    ? `${a.codec.toUpperCase()} ${a.bitDepth}/${Math.round(a.sampleRate / 100) / 10}`
    : [a.codec.toUpperCase(), a.lossless ? null : a.bitrateKbps].filter(Boolean).join(" ");

/** How the files of a duplicate differ, and why the first stays when they only differ in that. */
export const DIFFERS = {
  length: "musicDupLength",
  explicit: "musicDupExplicit",
  version: "musicDupVersion",
  library: "musicDupLibrary",
  edition: "musicDupEdition",
} as const;
const WHY: Record<string, Key> = { tags: "musicDupTags", folder: "musicDupFolder", older: "musicDupOlder" };

/** Which file of a duplicate stays and why, in a few words; `stays`: the server's choice or the person's. */
export function staysLine(
  i: Pick<HealthIssue, "stays" | "detail" | "files">,
  stays: string | null,
): { key: Key; vars?: Record<string, string | number> } {
  const kept = i.files.find((f) => f.fileId === stays);
  if (!kept) return { key: "musicDupPick" };
  const sound = (f: typeof kept) => (f.audio ? soundOf(f.audio) : "");
  const goes = [...new Set(i.files.filter((f) => f !== kept).map(sound))];
  if (!goes.includes(sound(kept)))
    return { key: "musicDupStays", vars: { stays: sound(kept), goes: goes.join(", "), n: goes.length } };
  return { key: (stays === i.stays && WHY[i.detail[0] ?? ""]) || "musicDupPicked" };
}
