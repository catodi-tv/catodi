// Podcast pieces without a screen, pure for the test (boards DeskPodcasts, PodcastShowDesk).
import type { Track } from "./api.ts";

/** An episode as the show page lists it (contract `MusicEpisode`, the part the page uses). */
export type Episode = {
  id: string;
  podcastId: string;
  title: string;
  description: string | null;
  publishedAt: string | null;
  durationMs: number | null;
  explicit: boolean;
  progress: { positionMs: number; completed: boolean } | null;
};

/** An episode id: the player queues it like a track, saves its place instead of sending a listen. */
export const isEpisode = (id: string) => id.startsWith("ep_");

/**
 * The episode whose place a pause saves: the current item, only when the audio element holds its stream (`streamKey`).
 * A pause of the audio being left, or of one whose stream never started, saves nothing (MUSIC-29).
 */
export const pausedEpisode = (streamKey: string | null, item: { key: string; track: { id: string } } | undefined) =>
  item && streamKey === item.key && isEpisode(item.track.id) ? item.track.id : null;

/** What the lookup of episodes answers (contract `MusicEpisodeTrack`). */
export type EpisodeTrack = {
  id: string;
  podcastId: string;
  title: string;
  podcast: string;
  author: string | null;
  durationMs: number;
  explicit: boolean;
  artUrl: string | null;
};

/** An episode as a queue item. The album fields are the show; nothing links to an album. */
export const episodeTrack = (e: EpisodeTrack): Track =>
  ({
    id: e.id,
    title: e.title,
    albumId: e.podcastId,
    albumTitle: e.podcast,
    artists: [{ artistId: e.podcastId, name: e.author ?? e.podcast, role: "main" }],
    albumArtists: [{ artistId: e.podcastId, name: e.author ?? e.podcast, role: "main" }],
    discNumber: 1,
    trackNumber: null,
    durationMs: e.durationMs,
    explicit: e.explicit,
    genres: [],
    quality: { codec: "mp3", lossless: false, bitDepth: null, sampleRate: 44100, bitrateKbps: null, channels: 2 },
    art: e.artUrl ? { url: e.artUrl, seedColor: null } : null,
    replayGain: null,
    loudness: null,
  }) as unknown as Track;

/** Where an episode starts: where it was left, not when finished, and from the start when the end was nearly reached. */
export function resumeFrom(p: { positionMs: number; completed: boolean } | null, durationMs: number) {
  if (!p || p.completed || p.positionMs <= 0) return 0;
  return durationMs > 0 && p.positionMs > durationMs - 15_000 ? 0 : p.positionMs;
}

/** The list and the open show side by side from this width; below it they are two pages. */
export const SIDE_BY_SIDE = 1200;
export const sideBySide = (width: number) => width >= SIDE_BY_SIDE;

/** Minutes left of an episode that was started and not finished, else null: "noch 31 Min.". */
export function minutesLeft(e: {
  durationMs: number | null;
  progress: { positionMs: number; completed: boolean } | null;
}) {
  const p = e.progress;
  if (!e.durationMs || !p || p.completed || p.positionMs <= 0) return null;
  return Math.max(1, Math.ceil((e.durationMs - p.positionMs) / 60_000));
}

/** How far in (0–1) for the thin progress bar. */
export const fraction = (e: { durationMs: number | null; progress: { positionMs: number } | null }) =>
  e.durationMs && e.progress ? Math.min(1, e.progress.positionMs / e.durationMs) : 0;

/** A feed description comes as HTML sometimes: the text only, one line of spaces. */
export const plain = (html: string | null) =>
  html
    ? html
        .replace(/<[^>]*>/g, " ")
        .replace(/&nbsp;/g, " ")
        .replace(/&amp;/g, "&")
        .replace(/\s+/g, " ")
        .trim()
    : "";
