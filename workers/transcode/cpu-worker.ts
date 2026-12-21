// The CPU-heavy steps of a job, off the worker's main thread (jobs.ts `offThread`), so heartbeats, claims and a live
// job's segment hand-over never wait for them: fingerprint hashing (a second or more of CPU per window; on 0666c1d,
// on the main thread, it froze the loop for 14 to 21 s on staging and a live job lost its lease), the container index
// (up to 32 MB per element, also trickplay's keyframe positions) and a whole-file packet list. A second entry point of the compiled binary (Dockerfile).
import { fingerprint } from "@catodi/fingerprint";
import { keyIndex, keyTimes, openReader } from "./keyindex.ts";
import { parseKeyframes } from "./probe.ts";

export type Task =
  | { op: "fingerprint"; pcm: Int16Array }
  /** `keyframesArgv`'s output → keyframe times in ms. */
  | { op: "keyframes"; csv: string }
  /**
   * The container index of a file or signed URL → keyframe times in s (null without a usable one), bytes read, and
   * whether it lists every keyframe by construction (MP4 sample tables; Matroska Cues may list only some).
   */
  | { op: "index"; input: string; timeoutMs: number }
  /** The same with every keyframe's position, the codec setup and the bytes read (trickplay's keyread.ts); null without one. */
  | { op: "keyindex"; input: string; timeoutMs: number };

async function perform(t: Task): Promise<unknown> {
  switch (t.op) {
    case "fingerprint":
      return fingerprint(t.pcm);
    case "keyframes":
      return parseKeyframes(t.csv);
    case "index":
      return openReader(t.input, AbortSignal.timeout(t.timeoutMs))
        .then((r) =>
          keyIndex(r)
            .then((ix) => ({ times: keyTimes(ix), bytes: r.bytes, complete: ix?.container === "mp4" }))
            .finally(() => r.close()),
        )
        .catch(() => null);
    case "keyindex":
      return openReader(t.input, AbortSignal.timeout(t.timeoutMs))
        .then((r) =>
          keyIndex(r)
            .then((ix) => ix && { ...ix, bytes: r.bytes })
            .finally(() => r.close()),
        )
        .catch(() => null);
  }
}

declare const self: Worker;
self.onmessage = async (e: MessageEvent<Task>) => self.postMessage(await perform(e.data));
