// music.guest (spec.md): a shared queue's guests follow what the sharing profile plays, live, through a core.share link. No
// account, no state of their own: every call checks the link, counts the listener and reads the sharer's queue.
import type { guest as contract, playback } from "@catodi/contract/music";
import { defineError, Problem } from "@catodi/kernel";
import { type EventRow, forProfile } from "@catodi/kernel/events";
import { type LinkRow, type Links, shareErrors } from "@catodi/share";
import type { z } from "zod";
import type { Track, Viewer } from "../library/query.ts";
import type { Queue } from "../queue/index.ts";
import type { Streams } from "../stream/index.ts";

type GuestTrack = z.infer<typeof contract.GuestTrack>;
type GuestQueue = z.infer<typeof contract.GuestQueue>;
type StreamInput = z.infer<typeof playback.StreamInput>;

/** Listeners of one link at once (SQ-8). */
export const MAX_LISTENERS = 10;
/** A listener counts this long after its last call; the page asks every few seconds. */
export const LISTENER_TTL_MS = 30_000;
/** Guest calls a minute per link: 10 listeners polling every 5 s, plus their streams. */
export const PER_MINUTE = 300;
/** A link ends once its sharer has played nothing for this long (SQ-6). */
export const AWAY_MS = 4 * 3600_000;
/** A live stream re-checks its link, keeps its listener counted and sends a keep-alive this often. */
export const LIVE_CHECK_MS = 20_000;
/** The sharer's events that change what a guest sees. */
const LIVE_TYPES = new Set(["music-playback.changed", "music-queue.changed"]);
/** Up next on the guest page. */
export const AHEAD = 3;

export const guestErrors = {
  full: defineError({
    code: "music.share-full",
    status: 409,
    title: "Ten people already listen on this link; try again later.",
  }),
};

export type GuestDeps = {
  links: Links;
  queue: Pick<Queue, "shared">;
  streams: Pick<Streams, "guestStream">;
  /** music.library's tracks as `viewer` may see them. */
  tracks(viewer: Viewer, ids: string[]): Promise<Track[]>;
  /** music.lyrics: a track's lyrics, or null. */
  lyrics(track: Track): Promise<unknown | null>;
  libraries(personId: string): Promise<string[] | null>;
  /** core.events' in-process listeners (after commit): the live stream's push. */
  events: { onEvent(fn: (e: EventRow) => void): () => void };
  now?: () => number;
};

export type Guest = ReturnType<typeof createGuest>;

export function createGuest(deps: GuestDeps) {
  const now = deps.now ?? Date.now;
  // shortcut: counts live in this process, lost on restart; move them to the db for several processes.
  const calls = new Map<string, { minute: number; n: number }>();
  /** link → listener → last call (ms). */
  const listeners = new Map<string, Map<string, number>>();
  /** link → listener → its open live stream's close: one stream per listener. */
  const lives = new Map<string, Map<string, () => void>>();

  /** PER_MINUTE calls a minute per link. Only a token we made (its MAC holds) is counted: random tokens are refused
   * before the map, so they can neither fill it nor clear a real link's count. */
  function throttle(token: string) {
    const id = deps.links.id(token);
    if (!id) throw new Problem(shareErrors.notFound);
    const minute = Math.floor(now() / 60_000);
    const c = calls.get(id);
    if (c?.minute !== minute) {
      // ponytail: cleared when it grows past a household's few links; per process.
      if (c === undefined && calls.size > 1000) calls.clear();
      calls.set(id, { minute, n: 1 });
      return;
    }
    if (++c.n > PER_MINUTE) throw new Problem(shareErrors.slowDown);
  }

  /** Counts `listener` on the link; an eleventh at once is refused until one leaves. */
  function listen(linkId: string, listener: string) {
    const t = now();
    const m = listeners.get(linkId) ?? new Map<string, number>();
    for (const [id, at] of m) if (t - at > LISTENER_TTL_MS) m.delete(id);
    if (!m.has(listener) && m.size >= MAX_LISTENERS) throw new Problem(guestErrors.full);
    m.set(listener, t);
    listeners.set(linkId, m);
  }

  async function open(token: string, listener: string) {
    throttle(token);
    const { link, sharedBy } = await deps.links.check(token);
    listen(link.id, listener);
    const viewer: Viewer = { libraries: await deps.libraries(link.personId), kids: false };
    const s = await deps.queue.shared(link.personId, link.profileId, AHEAD);
    return { link, sharedBy, viewer, s };
  }

  const out = (t: Track, item: string): GuestTrack => ({
    id: t.id,
    item,
    title: t.title,
    artist: t.artists.map((a) => a.name).join(", ") || null,
    album: t.albumTitle,
    durationMs: t.durationMs,
    art: t.art,
  });

  return {
    /** core.share's hook, kept here: a queue link is playable while its sharer is not away (SQ-6). */
    async away(personId: string, link: Pick<LinkRow, "createdAt" | "profileId">) {
      const t = now();
      if (t - link.createdAt.getTime() < AWAY_MS) return false;
      const s = await deps.queue.shared(personId, link.profileId, 0);
      return !s || (!s.playing && t - s.updatedAt >= AWAY_MS);
    },

    async view(token: string, listener: string): Promise<GuestQueue> {
      const { link, sharedBy, viewer, s } = await open(token, listener);
      const ids = s ? [s.current, ...s.next].flatMap((i) => (i?.trackId.startsWith("tr_") ? [i.trackId] : [])) : [];
      const found = new Map((await deps.tracks(viewer, ids)).map((t) => [t.id, t]));
      const current = s?.current ? found.get(s.current.trackId) : undefined;
      return {
        sharedBy: sharedBy.trim().split(/\s+/)[0] ?? "",
        expiresAt: link.expiresAt.toISOString(),
        now: new Date(now()).toISOString(),
        playing: !!(s?.playing && current),
        positionMs: current && s ? Math.min(s.positionMs, current.durationMs) : 0,
        track: current && s?.current ? out(current, s.current.id) : null,
        next: (s?.next ?? []).flatMap((i) => {
          const t = found.get(i.trackId);
          return t ? [out(t, i.id)] : [];
        }),
      };
    },

    /** The stream of the track playing now or up next, as the sharer's own player gets it; any other is not found. */
    async stream(token: string, listener: string, input: StreamInput) {
      const { link, viewer, s } = await open(token, listener);
      const allowed = s ? [s.current, ...s.next].some((i) => i?.trackId === input.trackId) : false;
      const stream = allowed
        ? await deps.streams.guestStream(
            { personId: link.personId, libraries: viewer.libraries },
            input,
            link.expiresAt.getTime(),
          )
        : undefined;
      if (!stream) throw new Problem(shareErrors.notFound);
      return stream;
    },

    /**
     * GET …/live: a server-sent event stream for one listener. `change` when the sharer's playback or queue changes
     * (the page asks the guest call again at once), `end` once the link stops working (then it closes). Counted as
     * its listener while open; a second stream of the same listener replaces the first. Polling stays the fallback.
     */
    async live(token: string, listener: string): Promise<Response> {
      const { link } = await open(token, listener);
      // Only the sharing profile's changes: the same person's other profiles (a kids profile) have their own queue.
      const sharer = link.profileId ? { id: link.profileId } : null;
      const enc = new TextEncoder();
      let stop = () => {};
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          let closed = false;
          const send = (text: string) => {
            if (closed) return;
            try {
              c.enqueue(enc.encode(text));
            } catch {
              stop();
            }
          };
          const check = async () => {
            try {
              await deps.links.check(token);
              listen(link.id, listener);
              send(": keep-alive\n\n");
            } catch {
              send("event: end\ndata: {}\n\n");
              stop();
            }
          };
          const off = deps.events.onEvent((e) => {
            if (e.type === "share-link.changed" && e.subject === link.id) void check();
            else if (LIVE_TYPES.has(e.type) && e.audience === link.personId && forProfile(e, sharer))
              send("event: change\ndata: {}\n\n");
          });
          const timer = setInterval(() => void check(), LIVE_CHECK_MS);
          const mine = lives.get(link.id) ?? new Map<string, () => void>();
          mine.get(listener)?.();
          // After the replaced stream's stop: it drops the emptied map from `lives`, so this one would go untracked.
          lives.set(link.id, mine);
          stop = () => {
            if (closed) return;
            closed = true;
            off();
            clearInterval(timer);
            if (mine.get(listener) === stop) mine.delete(listener);
            if (!mine.size) lives.delete(link.id);
            try {
              c.close();
            } catch {}
          };
          mine.set(listener, stop);
          send(": connected\n\n");
        },
        cancel: () => stop(),
      });
      return new Response(body, {
        headers: {
          "content-type": "text/event-stream",
          "cache-control": "no-cache, no-transform",
          "x-accel-buffering": "no",
        },
      });
    },

    /** The lyrics of the track playing now, or null (none, or nothing plays). */
    async lyrics(token: string, listener: string) {
      const { viewer, s } = await open(token, listener);
      const id = s?.current?.trackId;
      const [t] = id ? await deps.tracks(viewer, [id]) : [];
      return t ? deps.lyrics(t) : null;
    },
  };
}
