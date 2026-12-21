// The El Dorado reproduction (W14.10) against a running server, as the Test account: signs in as a webOS TV, opens a
// playback session with the LG C1's device profile at a resume point, plays it like hls.js in real time (heartbeats,
// 30 s buffer, 503 retries), then one far seek, and prints the time to the first segment, every wait, the stalls and
// whether the first segment starts where the playlist says. Stops the session and signs out at the end (tools/e2e/staging.ts); prints the
// session's playback report when the account may read it. Changes nothing else.
//
//   bun tools/e2e/live-resume.ts [--env .local/video-test.env] [--item it_…] [--copy cp_…]
//                                [--start-ms 1501709] [--play-s 150] [--seek-s 600]
//
// The env file has VIDEO_URL, VIDEO_USER and VIDEO_PASSWORD (never printed). Exit code 1 when the first segment took
// over 8 s, landed off its playlist time by over a second, or the stream broke.
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { playLike } from "./live-player.ts";
import { readAccount, withSignIn } from "./staging.ts";

/** The LG C1's device profile as its playback reports show it (webOS 6, Chromium 79). */
export const C1 = {
  os: "webOS (Chromium 79)",
  platform: "webos",
  modelYear: 2021,
  network: "unknown",
  containers: ["mp4", "webm", "mpegts"],
  hls: { native: true, mse: true, fmp4: true },
  webvtt: true,
  ass: false,
  audio: [
    { codec: "aac", maxChannels: 6 },
    { codec: "ac3", maxChannels: 6 },
    { codec: "eac3", maxChannels: 8 },
    { codec: "mp3", maxChannels: 2 },
  ],
  video: [
    {
      codec: "h264",
      ranges: ["sdr"],
      maxLevel: 51,
      maxWidth: 3840,
      maxHeight: 2160,
      profiles: ["Constrained Baseline", "Baseline", "Main", "High"],
      bitDepths: [8],
      interlaced: true,
    },
    {
      codec: "hevc",
      ranges: ["sdr", "hdr10", "hlg", "dv"],
      maxLevel: 153,
      maxWidth: 3840,
      maxHeight: 2160,
      profiles: ["Main", "Main 10"],
      bitDepths: [8, 10],
      dvProfiles: [5, 8],
      interlaced: true,
    },
    {
      codec: "vp9",
      ranges: ["sdr", "hdr10", "hlg"],
      maxWidth: 3840,
      maxHeight: 2160,
      bitDepths: [8, 10],
      interlaced: true,
    },
    {
      codec: "av1",
      ranges: ["sdr", "hdr10", "hlg"],
      maxWidth: 3840,
      maxHeight: 2160,
      bitDepths: [8, 10],
      interlaced: true,
    },
  ],
};

/** The first segment must arrive within this (the TV shows a spinner; its stall watch gives up at 25 s). */
export const FIRST_BUDGET_MS = 8000;

if (import.meta.main) {
  const { values: a } = parseArgs({
    options: {
      env: { type: "string", default: join(resolve(import.meta.dir, "../.."), ".local/video-test.env") },
      item: { type: "string", default: "it_7pgb2ky09nqzmar8" }, // The Road to El Dorado on staging
      copy: { type: "string" },
      "start-ms": { type: "string", default: "1501709" },
      "play-s": { type: "string", default: "150" },
      "seek-s": { type: "string", default: "600" },
    },
  });
  const acct = readAccount(a.env as string);
  const url = acct.url;
  const t = () => new Date().toISOString().slice(11, 23);
  const say = (s: string) => console.log(`${t()} ${s}`);
  const failed = await withSignIn(acct, { name: "Repro W14.10", platform: "webos" }, async (api) => {
    say("signed in");
    let ps = "";
    let failed = false;
    try {
      const startMs = Number(a["start-ms"]);
      const t0 = performance.now();
      const r = await api("/api/v1/playback-sessions", {
        body: { itemId: a.item, ...(a.copy ? { copyId: a.copy } : {}), startMs, deviceProfile: C1 },
      });
      if (!r.ok) throw new Error(`session: ${r.status} ${await r.text()}`);
      const s = (await r.json()) as {
        id: string;
        url: string;
        mode: string;
        startMs: number;
        heartbeatS: number;
        reasons: unknown;
      };
      ps = s.id;
      say(
        `session ${s.id} ${s.mode} startMs ${s.startMs} (asked ${startMs}) in ${Math.round(performance.now() - t0)} ms reasons ${JSON.stringify(s.reasons)}`,
      );
      if (s.mode === "direct-play") throw new Error("plays directly: nothing to reproduce");
      const res = await playLike({
        master: url + s.url,
        get: (u) => fetch(u),
        beat: async (body) => {
          const b = await api(`/api/v1/playback-sessions/${s.id}`, { method: "PATCH", body });
          if (!b.ok) say(`heartbeat ${b.status}`);
        },
        heartbeatS: s.heartbeatS,
        startMs: s.startMs || startMs,
        playMs: Number(a["play-s"]) * 1000,
        seekMs: Number(a["seek-s"]) * 1000,
        log: say,
      });
      const waits = res.segments.map((x) => x.waitMs).sort((x, y) => x - y);
      say(
        `RESULT first segment ${res.firstSegmentMs} ms, starts at ${res.firstStartS?.toFixed(2)} s (playlist ${res.firstPlaylistS} s); ` +
          `seek first ${res.seekFirstMs} ms at ${res.seekStartS?.toFixed(2)} s (playlist ${res.seekPlaylistS} s); ` +
          `${res.segments.length} segments, wait p50 ${waits[waits.length >> 1]} max ${waits.at(-1)} ms; ` +
          `stalls ${JSON.stringify(res.stalls)}; position ${res.positionMs}${res.error ? `; ERROR ${res.error}` : ""}`,
      );
      const off = (x: number | null | undefined, y: number | undefined) =>
        x == null || y === undefined || Math.abs(x - y) > 1;
      failed =
        !!res.error ||
        res.firstSegmentMs > FIRST_BUDGET_MS ||
        off(res.firstStartS, res.firstPlaylistS) ||
        (!!Number(a["seek-s"]) && off(res.seekStartS, res.seekPlaylistS));
    } finally {
      if (ps) await api(`/api/v1/playback-sessions/${ps}`, { method: "DELETE" }).catch(() => {});
      if (ps) {
        const list = await api("/api/v1/playback-reports");
        if (list.ok) {
          const items = ((await list.json()) as { items: { id: string; sessionId: string }[] }).items;
          const rp = items.find((x) => x.sessionId === ps);
          if (rp) {
            const d = (await (await api(`/api/v1/playback-reports/${rp.id}`)).json()) as Record<string, unknown>;
            say(`report ${rp.id}: ${JSON.stringify({ timings: d.timings, triggers: d.triggers })}`);
            const ff = (d.ffmpeg as { argv: string[] }[] | undefined) ?? [];
            for (const f of ff)
              say(
                `ffmpeg ${f.argv.filter((x, i, v) => ["-ss", "-start_number", "-output_ts_offset"].includes(v[i - 1] ?? "") || ["-ss", "-start_number", "-output_ts_offset"].includes(x)).join(" ")}`,
              );
          } else say("no report kept for this session");
        } else say(`reports not readable as this account (${list.status})`);
      }
      say("stopped");
    }
    return failed;
  });
  process.exit(failed ? 1 : 0);
}
