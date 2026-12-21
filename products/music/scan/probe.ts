// The in-server probe of Catodi Music (spec.md "Probe"; D21, no workers): core.files queues `transcode.probe` for
// every new or changed file, and music.scan runs it here with the tag reader instead of a worker's ffprobe. The
// result has the shape workers send (protocols/transcode `ProbeResult`), so core.files stores it the same way.
import { extname } from "node:path";
import type { ProbeResult } from "@catodi/transcode";
import { parseFile } from "music-metadata";

export const PROBE = "transcode.probe";

/** A file that is no readable audio fails for good with `probe.unreadable` (core.files lists it as unreadable). */
const unreadable = (why: string) => Object.assign(new Error(why), { code: "probe.unreadable", retryable: false });

export async function probeAudio(path: string): Promise<ProbeResult> {
  const { format: f } = await parseFile(path, { duration: true, skipCovers: true }).catch((err: unknown) => {
    throw unreadable(err instanceof Error ? err.message : "not readable");
  });
  if (!f.sampleRate) throw unreadable("no audio stream found");
  return {
    container: (f.container ?? extname(path).slice(1)).toLowerCase(),
    durationMs: f.duration ? Math.round(f.duration * 1000) : null,
    sizeBytes: null,
    bitrate: f.bitrate ? Math.round(f.bitrate) : null,
    chapters: [],
    streams: [
      {
        index: 0,
        type: "audio",
        codec: f.codec?.toLowerCase() ?? null,
        channels: f.numberOfChannels,
        bitDepth: f.bitsPerSample,
        default: true,
        forced: false,
        hearingImpaired: false,
      },
    ],
  };
}
