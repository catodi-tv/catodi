// music.stream (spec.md): which file or transcode a client gets (`decide`), signed `/s/` URLs on core/share, and the
// handler that serves them: the file with HTTP ranges, or an ffmpeg transcode piped out (D21: ffmpeg in the server).
// `/s/*` carries no session: the signature is the only check there, so nothing below trusts anything else in the URL.
import { extname } from "node:path";
import type { playback } from "@catodi/contract/music";
import { limiter, type Me } from "@catodi/identity";
import { defineError, type Logger, Problem } from "@catodi/kernel";
import type { Share } from "@catodi/share";
import type { z } from "zod";
import { type Levelling, type Loudness, levelGainDb } from "./level.ts";

type StreamInput = z.infer<typeof playback.StreamInput>;
type Stream = z.infer<typeof playback.Stream>;
export type StreamFormat = z.infer<typeof playback.StreamFormat>;

/** A track as streaming needs it; music.library says what one is (`useTracks`). */
export type PlayableTrack = Loudness & {
  id: string;
  /** Absolute path of the file. */
  path: string;
  /** Lower-case codec name: flac, mp3, aac, opus, alac, … */
  codec: string;
  sampleRate: number;
  /** null: unknown (or lossless). */
  bitrateKbps: number | null;
  durationMs: number;
  explicit: boolean;
  title: string;
  /** The main artists, joined; null without one. */
  artist: string | null;
  album: string | null;
  /** A signable share path of the cover (served by music.library), or null. */
  art: string | null;
};

/** What music.stream needs of the library. W7.1's music.library sets it at start (spec.md). */
export type TrackSource = {
  /** The tracks of `ids` that `who` may play (their libraries; a kids profile's limits are checked here too), or
   *  every one that exists for `who: null` (a capability fetch, already checked when the URL was made). */
  tracks(ids: string[], who: Pick<Me, "libraries" | "profile"> | null): Promise<PlayableTrack[]>;
};

/** Podcast episodes (`ep_` ids), set by music.podcasts at start. `fetch`: download a missing one now (one play). */
export type EpisodeSource = { episodes(ids: string[], who: Me | null, fetch: boolean): Promise<PlayableTrack[]> };

export const streamErrors = {
  trackNotFound: defineError({ code: "music.track-not-found", status: 404, title: "There is no such track." }),
  filtered: defineError({ code: "music.filtered", status: 403, title: "Not on this profile." }),
  episodeUnavailable: defineError({
    code: "music.episode-unavailable",
    status: 404,
    title: "The episode could not be fetched from its podcast, or is not one of your podcasts.",
  }),
};

/** How long a stream URL plays: one sitting, with pauses. The app asks again after that. */
export const STREAM_TTL_MS = 6 * 3600_000;
/** A guest's stream URL outlives its track by this much (load time, a short pause); a revoke ends the rest. */
export const GUEST_SLACK_MS = 5 * 60_000;
/** At most this many ffmpeg processes at once; the next request gets 503 and tries again. */
export const MAX_TRANSCODES = 8;
/** Per address and minute on `/s/*`. A refused token counts as BAD_TOKEN_COST requests. */
export const RATE_LIMIT = 600;
export const BAD_TOKEN_COST = 20;
/**
 * A transcode whose client reads nothing for this long is ended and its slot freed (a paused player that filled its
 * buffer, or someone holding connections open). The player asks again with `?t=` when it resumes.
 * ponytail: the cap stays global; add one per address if a single holder of a URL ever crowds the others out.
 */
export const STALL_MS = 120_000;

type Target = Exclude<StreamFormat, "original">;
// Piped transcodes: Ogg Opus keeps length and gapless trim, FLAC is sample-exact, ADTS AAC is for devices without
// Opus, MP3 has no Xing header on a pipe and is a compatibility target only. The key is also the file extension.
const TARGETS: Record<Target, { mime: string; kbps: number; args: string[] }> = {
  opus: { mime: "audio/ogg", kbps: 128, args: ["-c:a", "libopus", "-f", "ogg"] },
  aac: { mime: "audio/aac", kbps: 192, args: ["-c:a", "aac", "-f", "adts"] },
  mp3: { mime: "audio/mpeg", kbps: 192, args: ["-c:a", "libmp3lame", "-f", "mp3"] },
  flac: { mime: "audio/flac", kbps: 0, args: ["-c:a", "flac", "-f", "flac"] },
};

// Renderers read the type from the header and the extension, so it is never left to guessing.
const MIME: Record<string, string> = {
  flac: "audio/flac",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  mp4: "audio/mp4",
  aac: "audio/aac",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  opus: "audio/ogg",
  wav: "audio/wav",
  aif: "audio/aiff",
  aiff: "audio/aiff",
  wma: "audio/x-ms-wma",
  ape: "audio/x-ape",
  wv: "audio/x-wavpack",
  dsf: "audio/x-dsf",
};

/** Output rates of a resample: each is valid for AAC, MP3 and FLAC. Opus is 48 kHz and nothing else. */
const RATES = [48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000];

/** `sampleRate`: what the client gets, in Hz (a renderer's player shows it while casting, SONOS-6). */
export type Decision = { format: StreamFormat; ext: string; params: string; mimeType: string; sampleRate: number };

/** Highest bitrate of a lossy re-encode that only applies a gain: the source's own, at most this. */
const LEVEL_MAX_KBPS = 320;

/**
 * The file as it is unless a limit forbids it: hi-res originals pass through untouched. `gainDb` (cast only: a renderer
 * plays what it is sent, MUSIC-4) puts the levelling into the stream: the original becomes a transcode in its own codec
 * (FLAC stays lossless, a lossy file keeps its bitrate up to 320k) and every transcode carries the gain in its path.
 */
export function decide(
  track: Pick<PlayableTrack, "path" | "codec" | "sampleRate" | "bitrateKbps">,
  req: Pick<StreamInput, "format" | "maxBitrateKbps" | "maxSampleRate">,
  gainDb: number | null = null,
): Decision {
  const g = gainDb ? Math.round(gainDb * 100) : 0;
  const gain = g ? `g${g}` : "";
  const resample = req.maxSampleRate !== undefined && track.sampleRate > req.maxSampleRate;
  // Unknown bitrate (or lossless) counts as too high once a cap is given.
  const tooBig =
    req.maxBitrateKbps !== undefined && (track.bitrateKbps ?? Number.POSITIVE_INFINITY) > req.maxBitrateKbps;
  if (!resample && !tooBig && (req.format === "original" || req.format === track.codec)) {
    // ponytail: a codec we cannot write (ALAC, WAV, Vorbis…) plays unlevelled; add its encoder to TARGETS if it matters.
    const same = track.codec as Target;
    if (gain && TARGETS[same]) {
      // Never past the renderer's own cap: the source fits it, the target's default may not.
      const kbps =
        TARGETS[same].kbps &&
        Math.min(LEVEL_MAX_KBPS, req.maxBitrateKbps ?? 512, Math.max(TARGETS[same].kbps, track.bitrateKbps ?? 0));
      return {
        format: same,
        ext: same,
        params: `${kbps}${gain}`,
        mimeType: TARGETS[same].mime,
        sampleRate: track.sampleRate,
      };
    }
    const ext = /^\.[0-9a-z]{1,8}$/.exec(extname(track.path).toLowerCase())?.[0].slice(1) ?? "bin";
    return {
      format: "original",
      ext,
      params: "o",
      mimeType: MIME[ext] ?? "application/octet-stream",
      sampleRate: track.sampleRate,
    };
  }
  // Opus always comes out at 48 kHz, so a client with a lower limit gets AAC instead (the format is a hint).
  const noOpus = req.maxSampleRate !== undefined && req.maxSampleRate < 48000;
  const format: Target =
    req.format === "original" || (req.format === "opus" && noOpus) ? (noOpus ? "aac" : "opus") : req.format;
  const kbps = Math.min(TARGETS[format].kbps, req.maxBitrateKbps ?? 512);
  // Resample to the highest common rate within the limit, at most 48 kHz. The schema's minimum is 8000.
  const rate = resample && format !== "opus" ? RATES.find((r) => r <= (req.maxSampleRate as number)) : undefined;
  return {
    format,
    ext: format,
    params: `${kbps}${rate ? `r${rate}` : ""}${gain}`,
    mimeType: TARGETS[format].mime,
    sampleRate: format === "opus" ? 48000 : (rate ?? track.sampleRate),
  };
}

/**
 * One file with HTTP ranges: 200, 206 for one range, 416 past the end. The bytes are never changed. A Range header
 * that is not valid is ignored (RFC 9110 §14.2), as is one for several ranges: the whole file.
 */
function original(path: string, mime: string, range: string | null): Response {
  const file = Bun.file(path);
  const size = file.size;
  const base = { "accept-ranges": "bytes", "content-type": mime };
  const m = /^bytes=(\d*)-(\d*)$/.exec(range ?? "");
  if (!m || (!m[1] && !m[2]) || (m[1] && m[2] && Number(m[1]) > Number(m[2])))
    return new Response(file, { headers: { ...base, "content-length": String(size) } });
  // "bytes=-N" is the last N bytes.
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  if (start >= size)
    return new Response(null, { status: 416, headers: { ...base, "content-range": `bytes */${size}` } });
  return new Response(file.slice(start, end + 1), {
    status: 206,
    headers: { ...base, "content-range": `bytes ${start}-${end}/${size}`, "content-length": String(end - start + 1) },
  });
}

/** "fLaC", a metadata block header and the STREAMINFO bytes up to the end of its 36-bit total sample count. */
const FLAC_HEAD = 26;
/** Writes `samples` into a FLAC stream's STREAMINFO (in place), when `head` starts with one; anything else is left. */
export function withFlacLength(head: Uint8Array, samples: number) {
  if (head.byteLength < FLAC_HEAD || String.fromCharCode(...head.subarray(0, 4)) !== "fLaC" || (head[4] ?? 1) & 0x7f)
    return;
  const n = Math.min(Math.max(0, Math.round(samples)), 2 ** 36 - 1);
  head[21] = ((head[21] ?? 0) & 0xf0) | Math.floor(n / 2 ** 32);
  new DataView(head.buffer, head.byteOffset).setUint32(22, n % 2 ** 32);
}

/** A plain status without a body (an `<audio>` element never reads one). */
const status = (code: number, headers?: Record<string, string>) => new Response(null, { status: code, headers });

/** The expiry (ms) inside a share token `<exp>.<mac>`; read only after `verify` said ok. */
export const tokenExpiry = (token: string) => Number.parseInt(token.split(".")[0] ?? "", 36);

export type StreamDeps = {
  share: Share;
  log: Logger;
  /** The client's address for the `/s/` rate limit (core/identity, behind trusted proxies). */
  address: (req: Request) => string;
  /** The ffmpeg command, for tests. */
  ffmpeg?: string[];
  now?: () => number;
  stallMs?: number;
  /** The person's levelling choice (music.stream's own table); without it levelling is off. */
  levelling?: (personId: string) => Promise<Levelling>;
};

export type Streams = ReturnType<typeof createStreams>;

export function createStreams(deps: StreamDeps) {
  const now = deps.now ?? Date.now;
  const ffmpeg = deps.ffmpeg ?? ["ffmpeg"];
  const stallMs = deps.stallMs ?? STALL_MS;
  const overLimit = limiter(RATE_LIMIT, 60_000, now);
  let source: TrackSource | undefined;
  let episodeSource: EpisodeSource | undefined;
  let transcodes = 0;

  const tracks = async (ids: string[], who: Me | null, fetch = false): Promise<PlayableTrack[]> => {
    if (!source) throw new Error("music.stream: no track source (music.library has not started)");
    const eps = ids.filter((i) => i.startsWith("ep_"));
    const rest = ids.filter((i) => !i.startsWith("ep_"));
    const [a, b] = await Promise.all([
      rest.length ? source.tracks(rest, who) : [],
      eps.length && episodeSource ? episodeSource.episodes(eps, who, fetch) : [],
    ]);
    return [...a, ...b];
  };

  /** The track as `me` may play it; throws music.track-not-found or music.filtered. */
  async function playable(me: Me, trackId: string) {
    const [track] = await tracks([trackId], me, true);
    // An episode is fetched on play: its own code, so the app does not say "not in the library" for a failed download.
    if (!track)
      throw new Problem(trackId.startsWith("ep_") ? streamErrors.episodeUnavailable : streamErrors.trackNotFound);
    // A kids profile hears no explicit track, whatever the library hook decided.
    if (track.explicit && me.profile?.kidsMaxAge != null) throw new Problem(streamErrors.filtered);
    return track;
  }

  /** A signed path, valid for STREAM_TTL_MS (or until `until`, when sooner). */
  const sign = (path: string, until = Number.POSITIVE_INFINITY) => {
    const expiresAt = Math.min(now() + STREAM_TTL_MS, until);
    return { url: deps.share.url(path, expiresAt), expiresAt: new Date(expiresAt).toISOString() };
  };

  /** The answer of a stream request for `track`, levelled by `personId`'s choice. */
  async function answer(personId: string, track: PlayableTrack, input: StreamInput, until?: number): Promise<Stream> {
    const d = decide(track, input);
    return {
      ...sign(`t/${track.id}/${d.params}.${d.ext}`, until),
      format: d.format,
      mimeType: d.mimeType,
      seek: d.format === "original" ? "bytes" : "offset",
      durationMs: track.durationMs,
      gainDb: levelGainDb(track, (await deps.levelling?.(personId)) ?? "off"),
    };
  }

  return {
    useTracks(s: TrackSource) {
      source = s;
    },
    useEpisodes(s: EpisodeSource) {
      episodeSource = s;
    },
    tracks,
    playable,
    sign,
    decide,
    /** The levelling gain `me` chose for `track`, or null (off, or nothing known). */
    gainFor: async (me: Me, track: PlayableTrack) =>
      levelGainDb(track, (await deps.levelling?.(me.person.id)) ?? "off"),

    /** POST /api/v1/music/streams. */
    async stream(me: Me, input: StreamInput): Promise<Stream> {
      return answer(me.person.id, await playable(me, input.trackId), input);
    },

    /**
     * music.guest: what POST /streams answers the sharer for one of their `tr_` tracks (the same decision and
     * levelling), signed to end by `until` (the link's expiry) and at most GUEST_SLACK_MS after the track would end,
     * so a revoked link's URLs stop soon. Episodes are not shared. Undefined: not playable.
     */
    async guestStream(sharer: { personId: string; libraries: Me["libraries"] }, input: StreamInput, until: number) {
      if (!source || !input.trackId.startsWith("tr_")) return undefined;
      const [track] = await source.tracks([input.trackId], { libraries: sharer.libraries, profile: null });
      if (!track) return undefined;
      return answer(sharer.personId, track, input, Math.min(until, now() + track.durationMs + GUEST_SLACK_MS));
    },

    /**
     * Before verifying any `/s/` token: the address's budget. Returns a 429 to send, or null. `bad` charges a refused
     * token on top, so guessing tokens runs out fast.
     */
    limit(req: Request, bad = false): Response | null {
      try {
        overLimit(deps.address(req) || "unknown", bad ? BAD_TOKEN_COST : 1);
        return null;
      } catch (e) {
        if (!(e instanceof Problem) || e.def.status !== 429) throw e;
        return status(429, { "retry-after": String(e.params?.retryAfterS ?? 60) });
      }
    },

    /** Serves `<params>.<ext>` of one track, as a signed path named it. */
    async serve(trackId: string, file: string, req: Request): Promise<Response> {
      const m = /^(o|(\d{1,3})(?:r(\d{4,5}))?(?:g(-?\d{1,4}))?)\.([0-9a-z]{1,8})$/.exec(file);
      if (!m) return status(404);
      const [, params, kbps, rate, centiDb, ext = ""] = m;
      const gain = Number(centiDb ?? 0) / 100;
      const [track] = await tracks([trackId], null);
      if (!track || !(await Bun.file(track.path).exists())) return status(404);
      const headers = { "x-content-type-options": "nosniff", "cache-control": "private, no-store" };

      if (params === "o") {
        const res = original(track.path, MIME[ext] ?? "application/octet-stream", req.headers.get("range"));
        for (const [k, v] of Object.entries(headers)) res.headers.set(k, v);
        return res;
      }
      const target = TARGETS[ext as Target];
      if (!target) return status(404);
      // No length and no byte ranges on a pipe: the client seeks with ?t=<seconds> (outside the signature).
      const out = { ...headers, "content-type": target.mime, "accept-ranges": "none" };
      if (req.method === "HEAD") return new Response(null, { headers: out });
      if (transcodes >= MAX_TRANSCODES) return status(503, { "retry-after": "2" });
      const t = Number(new URL(req.url).searchParams.get("t"));
      const args = [
        ...["-nostdin", "-loglevel", "error"],
        ...(t > 0 && Number.isFinite(t) ? ["-ss", String(t)] : []),
        ...["-i", `file:${track.path}`, "-vn", "-map", "0:a:0"],
        // Opus is always 48 kHz; the others keep the source rate unless the recipe names one the client can play.
        ...(ext === "opus" ? ["-ar", "48000"] : rate ? ["-ar", rate] : []),
        // Levelling for a renderer. A raise also goes through a limiter at -1 dBFS (no auto level, delay compensated):
        // the gain is already held below the known peak, this catches an unknown peak and a lossy encoder's overs.
        ...(gain ? ["-af", `volume=${gain}dB${gain > 0 ? ",alimiter=limit=0.891:level=0:latency=1" : ""}`] : []),
        ...target.args,
        ...(Number(kbps) ? ["-b:a", `${kbps}k`] : []),
        "pipe:1",
      ];
      const proc = Bun.spawn([...ffmpeg, ...args], { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
      transcodes++;
      void proc.exited.then((code) => {
        transcodes--;
        // Killed on disconnect is normal; anything else is worth a line. No URL, no path: only the track id.
        if (code !== 0 && !proc.killed) deps.log("warn", "transcode failed", { trackId, format: ext, code });
      });
      const reader = proc.stdout.getReader();
      // A pipe's FLAC header says "length unknown": the real Sonos Move takes such a stream for live radio and drops it
      // on a pause, so Play from the speaker skipped the rest of the track (SONOS-2). The length is known: it goes in.
      const from = t > 0 && Number.isFinite(t) ? t * 1000 : 0;
      const samples =
        ext === "flac" ? Math.round(((track.durationMs - from) * Number(rate || track.sampleRate)) / 1000) : 0;
      let head = samples > 0;
      // SIGTERM is not enough: ffmpeg then tries to finish its output into a pipe nobody reads and never exits, so
      // its slot in MAX_TRANSCODES stays taken until a restart (staging, 29 Nov: a Sonos dropped ten loads in a row
      // and every transcode after that got 503). Kill it outright and close our end of the pipe.
      const end = () => {
        proc.kill("SIGKILL");
        void reader.cancel().catch(() => {});
      };
      // A listener that left must not keep ffmpeg running, and neither must one that stopped reading: the timer runs
      // only while a chunk waits to be taken, so a slow ffmpeg is never mistaken for a slow client.
      req.signal.addEventListener("abort", end);
      let stalled: ReturnType<typeof setTimeout> | undefined;
      const body = new ReadableStream<Uint8Array>({
        async pull(ctrl) {
          clearTimeout(stalled);
          let { done, value } = await reader.read();
          while (head && value && value.byteLength < FLAC_HEAD) {
            const more = await reader.read();
            if (more.done) break;
            value = Buffer.concat([value, more.value]);
          }
          if (head && value) withFlacLength(value, samples);
          head = false;
          if (done || !value) return ctrl.close();
          ctrl.enqueue(value);
          stalled = setTimeout(() => {
            end();
            // An error, not a clean end: the player must not take the cut for the end of the track.
            ctrl.error(new Error("stalled"));
          }, stallMs);
        },
        cancel() {
          clearTimeout(stalled);
          end();
        },
      });
      return new Response(body, { headers: out });
    },

    /** Running transcodes, for tests and status. */
    running: () => transcodes,
  };
}
