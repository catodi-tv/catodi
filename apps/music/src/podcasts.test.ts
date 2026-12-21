import { expect, test } from "bun:test";
import {
  episodeTrack,
  fraction,
  isEpisode,
  minutesLeft,
  pausedEpisode,
  plain,
  resumeFrom,
  sideBySide,
} from "./podcasts.ts";

const ep = (durationMs: number | null, positionMs: number, completed = false) => ({
  durationMs,
  progress: { positionMs, completed },
});

test("two columns from 1200, two pages below", () => {
  expect(sideBySide(1199)).toBe(false);
  expect(sideBySide(1200)).toBe(true);
});

test("minutes left only for a started, unfinished episode", () => {
  expect(minutesLeft(ep(52 * 60_000, 21 * 60_000))).toBe(31);
  expect(minutesLeft(ep(52 * 60_000, 0))).toBeNull();
  expect(minutesLeft(ep(52 * 60_000, 50 * 60_000, true))).toBeNull();
  expect(minutesLeft({ durationMs: 60_000, progress: null })).toBeNull();
  expect(minutesLeft(ep(null, 5))).toBeNull();
  expect(fraction(ep(100, 25))).toBe(0.25);
  expect(fraction({ durationMs: 100, progress: null })).toBe(0);
});

test("feed descriptions lose their markup", () => {
  expect(plain("<p>Ada kocht &amp; erzählt.</p>\n<p>Jede   Woche</p>")).toBe("Ada kocht & erzählt. Jede Woche");
  expect(plain(null)).toBe("");
});

test("an episode resumes where it was left, from the start when finished or nearly at the end", () => {
  const min = 60_000;
  expect(resumeFrom({ positionMs: 21 * min, completed: false }, 52 * min)).toBe(21 * min);
  expect(resumeFrom({ positionMs: 21 * min, completed: true }, 52 * min)).toBe(0);
  expect(resumeFrom({ positionMs: 52 * min - 5000, completed: false }, 52 * min)).toBe(0);
  expect(resumeFrom({ positionMs: 0, completed: false }, 52 * min)).toBe(0);
  expect(resumeFrom(null, 52 * min)).toBe(0);
  expect(resumeFrom({ positionMs: 90_000, completed: false }, 0)).toBe(90_000);
});

test("an episode is a queue item with the show as its album", () => {
  const t = episodeTrack({
    id: "ep_01kav9ft00b9d5mpjtb9d5mpjt",
    podcastId: "pc_01kav9ft00b9d5mpjtb9d5mpjt",
    title: "Folge 3",
    podcast: "Der Podcast",
    author: null,
    durationMs: 1000,
    explicit: false,
    artUrl: "/s/x/pcart/pc_1",
  });
  expect(isEpisode(t.id)).toBe(true);
  expect(isEpisode("tr_aaaaaaaaaaaaaaaa")).toBe(false);
  expect([t.albumTitle, t.artists[0]?.name, t.art?.url]).toEqual(["Der Podcast", "Der Podcast", "/s/x/pcart/pc_1"]);
});

test("a pause saves the episode's place only while its own stream plays (MUSIC-29)", () => {
  const item = { key: "q2", track: { id: "ep_1" } };
  expect(pausedEpisode("q2", item)).toBe("ep_1");
  // The stream failed or is on its way: the element still held the previous track, whose position is not the episode's.
  expect(pausedEpisode(null, item)).toBeNull();
  expect(pausedEpisode("q1", item)).toBeNull();
  expect(pausedEpisode("q2", { key: "q2", track: { id: "tr_1" } })).toBeNull();
  expect(pausedEpisode("q2", undefined)).toBeNull();
});
