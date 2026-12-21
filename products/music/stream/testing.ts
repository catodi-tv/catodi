// Test helpers for the playback modules: a signed-in person as music sees one, a fake library hook, and a generated
// audio fixture (ffmpeg from PATH or the repo's `.local/tools`, never real media).
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import type { Me } from "@catodi/identity";
import type { PlayableTrack, TrackSource } from "./stream.ts";

const ROOT = resolve(import.meta.dir, "../../..");
// `.local/tools` in the main checkout; a worktree under .worktrees/<branch> links main's .local (tools/wt-link.sh).
export const PATH = [resolve(ROOT, ".local/tools"), resolve(ROOT, "../../.local/tools"), process.env.PATH].join(
  delimiter,
);
export const FFMPEG = Bun.which("ffmpeg", { PATH });

/** The profile every `me` acts in; a test that stores listens inserts it with `profileRow`. */
export const ME_PROFILE = "pr_01kav9ft00b9d5mpjtb9d5mpjt";
export const profileRow = (personId: string) => ({
  id: ME_PROFILE,
  personId,
  name: "Profile",
  kidsMaxAge: null,
  audioLanguages: [],
  subtitleLanguages: [],
  subtitleMode: "foreign" as const,
  chips: [],
  createdAt: new Date(0),
});

export const me = (id: string, o: { kids?: boolean; deviceId?: string; name?: string } = {}) =>
  ({
    person: { id, name: o.name ?? id.slice(-4), language: "de", email: null },
    profile: { id: ME_PROFILE, kidsMaxAge: o.kids ? 10 : null },
    deviceId: o.deviceId ?? `dv_${id.slice(3)}`,
  }) as unknown as Me;

/** A library hook over a fixed list: `hidden` ids are not visible to anyone signed in. */
export function fakeTracks(list: PlayableTrack[], hidden = new Set<string>()): TrackSource {
  return {
    tracks: async (ids, who) => list.filter((t) => ids.includes(t.id) && !(who && hidden.has(t.id))),
  };
}

export const track = (id: string, path: string, o: Partial<PlayableTrack> = {}): PlayableTrack => ({
  id,
  path,
  codec: "flac",
  sampleRate: 44100,
  bitrateKbps: null,
  durationMs: 2000,
  explicit: false,
  title: `Tone ${id.slice(-2)}`,
  artist: "Ada Vale",
  album: "Fixtures",
  art: null,
  ...o,
});

/** A short sine FLAC (and its directory); null without ffmpeg. */
export async function toneFlac(seconds = 2, rate = 44100): Promise<string | null> {
  if (!FFMPEG) return null;
  const dir = mkdtempSync(join(tmpdir(), "catodi-music-tone-"));
  const out = join(dir, `tone-${rate}.flac`);
  const p = Bun.spawn(
    [
      FFMPEG,
      "-nostdin",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      `sine=frequency=440:sample_rate=${rate}:duration=${seconds}`,
      "-c:a",
      "flac",
      out,
    ],
    { stdout: "ignore", stderr: "inherit" },
  );
  if ((await p.exited) !== 0) throw new Error("ffmpeg could not make the tone fixture");
  return out;
}
