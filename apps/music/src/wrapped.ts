// The numbers of a Wrapped year (board PhoneWrapped), pure for the test: whole hours, month bars as parts of the
// biggest month, and the top day as hours and minutes.
import type { personal } from "@catodi/contract/music";
import type { z } from "zod";

export type Wrapped = z.output<typeof personal.Wrapped>;

export const hours = (ms: number) => Math.round(ms / 3_600_000);

/** Each month as a part (0–1) of the biggest one; all zero when nothing was heard. */
export const monthBars = (months: readonly number[]) => {
  const top = Math.max(0, ...months);
  return months.map((m) => (top ? m / top : 0));
};

/** Listening time as people say it: minutes under an hour ("6 min", not "0 h"), else whole hours. */
export const listenTime = (ms: number): { h: number } | { min: number } =>
  ms < 3_600_000 ? { min: Math.floor(ms / 60_000) } : { h: hours(ms) };

/** 33_120_000 ms → { h: 9, min: 12 }. */
export const hm = (ms: number) => ({ h: Math.floor(ms / 3_600_000), min: Math.floor((ms % 3_600_000) / 60_000) });

/** The phone story: six pages (answer 30), then the "Dein Jahr in Musik" page behind it. */
export const STORY = ["year", "months", "artist", "top5", "discovered", "card"] as const;
export type StoryPage = (typeof STORY)[number];
export const storyStep = (page: number, by: 1 | -1) => Math.min(STORY.length - 1, Math.max(0, page + by));

/** The top songs as the items of a new playlist: ids made here so a repeated save adds nothing twice. */
export const playlistItems = (year: number, tracks: readonly { card: { id: string } }[]) =>
  tracks.slice(0, 50).map((x, i) => ({ id: `wrapped-${year}-${i}`, trackId: x.card.id }));

/** Month bars: only the peak month is amber (index from the server, null when nothing was heard). */
export const barKinds = (months: readonly number[], peak: number | null) =>
  months.map((_, i) => (i === peak ? "peak" : "plain") as "peak" | "plain");
