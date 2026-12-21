// A player stand-in for HLS sessions (W14.10): pulls a live session's playlists and segments the way hls.js does on
// the LG C1 (start at the session's position, keep about 30 s buffered, retry a 503 after its Retry-After, play in
// real time, stall when the buffer runs dry) and sends the TV's heartbeats with its event log. Used by the staging
// reproduction (live-resume.ts) and the CI one (live-resume.test.ts). Times in ms.

export type Get = (url: string) => Promise<Response>;
export type Beat = (body: {
  positionMs: number;
  paused: boolean;
  buffering: boolean;
  events: { at: string; kind: string; positionMs: number; detail?: string }[];
}) => Promise<unknown>;

/** Where each segment starts (ms) and the segment names, from a media playlist's EXTINF lines. */
export function parseMedia(m3u8: string): { starts: number[]; names: string[]; durationMs: number } {
  const starts: number[] = [];
  const names: string[] = [];
  let at = 0;
  let dur = 0;
  for (const line of m3u8.split("\n")) {
    const m = /^#EXTINF:([0-9.]+),/.exec(line);
    if (m) dur = Number(m[1]) * 1000;
    else if (line && !line.startsWith("#")) {
      starts.push(Math.round(at));
      names.push(line.trim());
      at += dur;
    }
  }
  return { starts, names, durationMs: Math.round(at) };
}

/** The segment that holds `ms`. */
export const indexAt = (starts: number[], ms: number) => {
  let i = 0;
  while (i + 1 < starts.length && (starts[i + 1] as number) <= ms) i++;
  return i;
};

/** Boxes of an ISO BMFF buffer (enough for init.mp4 and one fragment): type → payload views, depth first. */
function* boxes(b: DataView, from = 0, to = b.byteLength): Generator<[string, number, number]> {
  for (let at = from; at + 8 <= to; ) {
    let size = b.getUint32(at);
    const type = String.fromCharCode(b.getUint8(at + 4), b.getUint8(at + 5), b.getUint8(at + 6), b.getUint8(at + 7));
    let head = 8;
    if (size === 1) {
      size = Number(b.getBigUint64(at + 8));
      head = 16;
    }
    if (size < head || at + size > to) return;
    yield [type, at + head, at + size];
    if (["moov", "trak", "mdia", "moof", "traf"].includes(type)) yield* boxes(b, at + head, at + size);
    at += size;
  }
}

/**
 * Where a fragment's first track starts, in seconds: its `tfdt` over the timescale of the same track in init.mp4
 * (`tkhd` ID → `mdhd` timescale). null when either is missing.
 */
export function fragmentStartS(init: ArrayBuffer, seg: ArrayBuffer): number | null {
  const scales = new Map<number, number>();
  const iv = new DataView(init);
  let track = 0;
  for (const [type, s] of boxes(iv)) {
    if (type === "tkhd") track = iv.getUint32(s + (iv.getUint8(s) === 1 ? 20 : 12));
    if (type === "mdhd") scales.set(track, iv.getUint32(s + (iv.getUint8(s) === 1 ? 20 : 12)));
  }
  const sv = new DataView(seg);
  let id = 0;
  for (const [type, s] of boxes(sv)) {
    if (type === "tfhd") id = sv.getUint32(s + 4);
    if (type === "tfdt") {
      const t = sv.getUint8(s) === 1 ? Number(sv.getBigUint64(s + 4)) : sv.getUint32(s + 4);
      const scale = scales.get(id);
      return scale ? t / scale : null;
    }
  }
  return null;
}

export type SegmentLog = { n: number; atMs: number; waitMs: number; status503: number; bytes: number };
export type PlayResult = {
  /** From asking for the first segment to having it (the init segment included). */
  firstSegmentMs: number;
  /** Where the first segment's video really starts, s (from its tfdt), and where the playlist says it does. */
  firstStartS: number | null;
  firstPlaylistS: number;
  seekFirstMs?: number;
  seekStartS?: number | null;
  seekPlaylistS?: number;
  segments: SegmentLog[];
  stalls: { atMs: number; ms: number }[];
  positionMs: number;
  error?: string;
};

export type PlayOptions = {
  /** The session's master playlist URL (absolute). */
  master: string;
  get: Get;
  beat: Beat;
  heartbeatS: number;
  /** hls.js `startPosition`: the asked position (the TV passes `s.startMs || atMs`). */
  startMs: number;
  /** Plays this long (wall clock, stalls included) before the seek and again after it. */
  playMs: number;
  /** A far seek this far from the position after `playMs` (negative: back); 0: none. */
  seekMs?: number;
  /** Gives up when one wait passes this (the TV's stall watch: 25 s). */
  stallMs?: number;
  /**
   * As the C1's native HLS when it ignores EXT-X-START: loads the playlist's first segment, and only then (on
   * `loadedmetadata`) the app seeks to the start. `firstSegmentMs` then counts until the start's segment.
   */
  firstSegmentFirst?: boolean;
  bufferMs?: number;
  log?: (line: string) => void;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

/** Plays a session like hls.js; never throws for the stream's own failures (they land in `error`). */
export async function playLike(o: PlayOptions): Promise<PlayResult> {
  const now = o.now ?? (() => performance.now());
  const sleep = o.sleep ?? ((ms: number) => Bun.sleep(ms));
  const log = o.log ?? (() => {});
  const stallMs = o.stallMs ?? 25_000;
  const bufferMs = o.bufferMs ?? 30_000;
  const base = o.master.slice(0, o.master.lastIndexOf("/") + 1);
  const events: Parameters<Beat>[0]["events"] = [];
  const ev = (kind: string, positionMs: number, detail?: string) =>
    events.push({
      at: new Date().toISOString(),
      kind,
      positionMs: Math.round(positionMs),
      ...(detail ? { detail } : {}),
    });

  const text = async (u: string) => {
    const r = await o.get(u);
    // With the body: a 410 is a swept session (empty) or a failed job (its problem code), and the log tells which.
    if (!r.ok)
      throw new Error(`${u.slice(u.lastIndexOf("/") + 1)}: ${r.status} ${(await r.text()).slice(0, 300)}`.trim());
    return r.text();
  };
  await text(o.master);
  const media = parseMedia(await text(`${base}media.m3u8`));
  const out: PlayResult = {
    firstSegmentMs: 0,
    firstStartS: null,
    firstPlaylistS: 0,
    segments: [],
    stalls: [],
    positionMs: o.startMs,
  };

  /** One file, retried on 503 as hls.js does; null after `stallMs`. */
  async function fetchWait(name: string): Promise<{ body: ArrayBuffer; waitMs: number; n503: number } | null> {
    const t0 = now();
    let n503 = 0;
    for (;;) {
      const r = await o.get(base + name);
      if (r.status === 200) return { body: await r.arrayBuffer(), waitMs: Math.round(now() - t0), n503 };
      if (r.status !== 503) throw new Error(`${name}: ${r.status}`);
      n503++;
      if (now() - t0 > stallMs) return null;
      await sleep(Number(r.headers.get("retry-after") ?? "1") * 1000);
    }
  }

  let init: ArrayBuffer | null = null;
  let pos = o.startMs;
  let stalled = false;
  const heartbeat = () =>
    o
      .beat({ positionMs: Math.round(pos), paused: false, buffering: stalled, events: events.splice(0) })
      .catch(() => {});
  // As the TV: on a timer, whatever the downloads are doing.
  const timer = setInterval(heartbeat, o.heartbeatS * 1000);

  /** Plays from `from` for `ms` of wall clock: fetches ahead, the clock runs while something is buffered. */
  async function run(from: number, ms: number, first: (waitMs: number, seg: ArrayBuffer, n: number) => void) {
    pos = from;
    let next = indexAt(media.starts, from);
    let bufferedTo = media.starts[next] as number; // nothing yet
    let firstDone = false;
    const end = now() + ms;
    let tick = now();
    let stalledAt: number | null = null;
    while (now() < end && next < media.names.length) {
      if (bufferedTo - pos < bufferMs) {
        if (!init) {
          const i = await fetchWait("init.mp4");
          if (!i) {
            out.error = "init.mp4 never came";
            return;
          }
          init = i.body;
        }
        const t0 = now();
        const f = await fetchWait(media.names[next] as string);
        if (!f) {
          out.error = `segment ${next} never came (${stallMs} ms)`;
          return;
        }
        // The playhead moved meanwhile, as far as the buffer reached.
        const dt = now() - tick;
        tick = now();
        if (bufferedTo > pos) pos = Math.min(bufferedTo, pos + dt);
        const seg: SegmentLog = {
          n: next,
          atMs: media.starts[next] as number,
          waitMs: Math.round(now() - t0),
          status503: f.n503,
          bytes: f.body.byteLength,
        };
        out.segments.push(seg);
        log(`seg ${next} @${(seg.atMs / 1000).toFixed(1)}s wait ${seg.waitMs} ms (${f.n503}x 503) ${seg.bytes} B`);
        if (!firstDone) {
          firstDone = true;
          first(Math.round(now() - t0), f.body, next);
        }
        bufferedTo = (media.starts[next + 1] ?? media.durationMs) as number;
        next++;
        if (stalledAt !== null && bufferedTo > pos) {
          out.stalls.push({ atMs: Math.round(pos), ms: Math.round(now() - stalledAt) });
          ev("stall-end", pos);
          stalledAt = null;
          stalled = false;
        }
      } else await sleep(200);
      const dt = now() - tick;
      tick = now();
      if (pos + dt <= bufferedTo) pos += dt;
      else {
        pos = bufferedTo;
        if (stalledAt === null && firstDone) {
          stalledAt = now();
          stalled = true;
          ev("stall", pos);
        }
      }
    }
  }

  ev("play", pos);
  try {
    return await play();
  } catch (e) {
    // Where the picture got to: a player goes on from there.
    return { ...out, positionMs: Math.round(pos), error: String(e) };
  } finally {
    clearInterval(timer);
    await heartbeat();
  }

  async function play(): Promise<PlayResult> {
    const t0 = now();
    let initWait = 0;
    if (o.firstSegmentFirst) {
      const i = await fetchWait("init.mp4");
      const f = i && (await fetchWait(media.names[0] as string));
      if (!i || !f) return { ...out, error: "the first segment never came" };
      init = i.body;
      log(`first segment ${f.waitMs} ms, now the seek to the start`);
      ev("seek", o.startMs);
    }
    await run(o.startMs, o.playMs, (_w, seg, n) => {
      initWait = Math.round(now() - t0);
      out.firstSegmentMs = initWait;
      out.firstStartS = init ? fragmentStartS(init, seg) : null;
      out.firstPlaylistS = (media.starts[n] as number) / 1000;
    });
    if (!out.error && o.seekMs) {
      const to = Math.max(0, Math.min(media.durationMs - 1000, pos + o.seekMs));
      ev("seek", to);
      log(`seek to ${(to / 1000).toFixed(1)} s`);
      const t1 = now();
      await run(to, o.playMs / 2, (_w, seg, n) => {
        out.seekFirstMs = Math.round(now() - t1);
        out.seekStartS = init ? fragmentStartS(init, seg) : null;
        out.seekPlaylistS = (media.starts[n] as number) / 1000;
      });
    }
    out.positionMs = Math.round(pos);
    return out;
  }
}
