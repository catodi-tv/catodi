// music.rooms (spec.md): the household's renderers, what plays where, the take-over question and the cast URLs a
// renderer fetches itself. The phones find and control the renderers (packages/upnp); the server remembers them
// without addresses, signs URLs and tells the family what plays where because the phones report it. Presence and
// questions live in memory: a restart forgets them until the next report (every 30 s).
import { randomUUID } from "node:crypto";
import { createSocket } from "node:dgram";
import { type Audit, defineActivity } from "@catodi/audit";
import type { playback } from "@catodi/contract/music";
import type { Me } from "@catodi/identity";
import { defineError, Problem } from "@catodi/kernel";
import type { Db } from "@catodi/kernel/db";
import type { Events } from "@catodi/kernel/events";
import type { Share } from "@catodi/share";
import { magicPacket } from "@catodi/upnp";
import { and, count, eq, inArray, isNull, lt, ne, or } from "drizzle-orm";
import { z } from "zod";
import type { Owner } from "../queue/queue.ts";
import { STREAM_TTL_MS, type Streams, tokenExpiry } from "../stream/stream.ts";
import { musicRenderer, musicRendererPref } from "./schema.ts";

type Renderer = z.infer<typeof playback.Renderer>;
type Report = z.infer<typeof playback.RendererReport>;
type Update = z.infer<typeof playback.RendererUpdate>;
type Presence = z.infer<typeof playback.RoomPresence>;
type RoomReport = z.infer<typeof playback.RoomReport>;
type Ask = z.infer<typeof playback.TakeOverAsk>;
type TakeOver = z.infer<typeof playback.TakeOver>;
type CastInput = z.infer<typeof playback.CastStreamInput>;
type CastStream = z.infer<typeof playback.CastStream>;
type Row = typeof musicRenderer.$inferSelect;

export const roomsErrors = {
  rendererNotFound: defineError({
    code: "music.renderer-not-found",
    status: 404,
    title: "No such renderer: search the network again.",
  }),
  tooMany: defineError({
    code: "music.too-many-renderers",
    status: 409,
    title: "The household remembers 200 renderers; an admin forgets one first.",
    next: "music_renderers",
  }),
  noWakeMac: defineError({
    code: "music.no-wake-mac",
    status: 409,
    title: "This speaker has no Wake-on-LAN address; add its MAC address first.",
  }),
  noPublicUrl: defineError({
    code: "music.no-public-url",
    status: 503,
    title: "The server's public address is not set, so a renderer cannot fetch from it.",
    next: "server_settings",
  }),
  takeOverNotFound: defineError({
    code: "music.take-over-not-found",
    status: 404,
    title: "That question is answered already.",
  }),
  takeOverForbidden: defineError({
    code: "music.take-over-forbidden",
    status: 403,
    title: "Only the person asked can answer.",
  }),
};

export const roomsActivity = {
  forgotten: defineActivity("music-renderer.forgotten", z.object({})),
};

/** How many renderers the household remembers; reports of new ones beyond that are refused. */
export const MAX_RENDERERS = 200;
/** A report older than this and the entry is gone ("started by Nicola" would be a lie by then). */
export const PRESENCE_TTL_MS = 120_000;
/** Seconds the owner has to answer before the take-over goes ahead (the owner may be away from the phone). */
export const TAKE_OVER_TIMEOUT_MS = 30_000;
/**
 * A renderer counts as reachable this long after a phone last found it (phones search whenever Play on or the speaker
 * settings open, and a playing cast reports every 30 s). The server keeps no address, so it cannot look itself.
 */
export const SEEN_MS = 15 * 60_000;
/** A renderer nobody ever used and no phone found for this long is deleted (a light bridge an old search took in). */
export const PRUNE_MS = 24 * 60 * 60_000;
/** Answered questions stay listed this long, so the asker's app sees the answer after a missed event. */
const ANSWERED_KEEP_MS = 60_000;

const iso = (d: Date | null) => d?.toISOString() ?? null;

export type RoomsDeps = {
  db: Db;
  events: Pick<Events, "emit">;
  audit: Pick<Audit, "record">;
  streams: Pick<Streams, "tracks" | "playable" | "decide" | "gainFor" | "serve">;
  share: Share;
  /** Whether the person still exists (a deleted person's cast URLs stop). */
  personExists: (id: string) => Promise<boolean>;
  publicUrl: () => string;
  /** Whose playback `me` drives (music.queue `owner`): casts and take-overs are per profile, like the queue. */
  owner: (me: Me) => Promise<Owner>;
  now?: () => number;
  takeOverMs?: number;
  /** Where the magic packet goes (default: the local broadcast address, UDP port 9). */
  wakeTo?: { host: string; port: number };
};

/** One UDP datagram, broadcast when it goes to the broadcast address. */
const sendUdp = (packet: Buffer, host: string, port: number) =>
  new Promise<void>((resolve, reject) => {
    const sock = createSocket("udp4");
    sock.once("error", (e) => {
      sock.close();
      reject(e);
    });
    sock.bind(0, () => {
      sock.setBroadcast(true);
      sock.send(packet, port, host, (err) => {
        sock.close();
        if (err) reject(err);
        else resolve();
      });
    });
  });

export type Rooms = ReturnType<typeof createRooms>;

export function createRooms(deps: RoomsDeps) {
  const d = deps.db.db;
  const now = deps.now ?? Date.now;
  const takeOverMs = deps.takeOverMs ?? TAKE_OVER_TIMEOUT_MS;
  /** rendererId → what plays there, plus whether it is explicit (hidden from kids profiles) and whose it is. */
  const entries = new Map<string, Presence & { explicit: boolean; atMs: number; positionMs: number; owner: Owner }>();
  /** Renderer → the profile that took it over (accepted or timed out), while it keeps reporting: others are ignored. */
  const takenBy = new Map<string, { profileId: string; at: number }>();
  const questions = new Map<
    string,
    { q: TakeOver; at: number; from: Owner; to: Owner; timer?: ReturnType<typeof setTimeout> }
  >();

  const roomsChanged = () =>
    d.transaction((tx) =>
      deps.events.emit(tx, { type: "music-rooms.changed", subject: "rooms", audience: "everyone" }),
    );
  /** A take-over event for one profile's sessions only (core/kernel/events `forProfile`). */
  const tell = (o: Owner, type: string, subject: string) =>
    d.transaction((tx) =>
      deps.events.emit(tx, {
        type,
        subject,
        audience: o.personId,
        data: { profile: o.profileId, firstProfile: o.first },
      }),
    );
  const pub = (o: Owner) => ({ id: o.personId, profileId: o.profileId, name: o.name });

  /** Reported reachable and found lately, or someone casts there now (its controller reports every 30 s). */
  const reachable = (r: Row) =>
    entries.has(r.id) || (r.reachable && !!r.lastSeenAt && now() - r.lastSeenAt.getTime() < SEEN_MS);
  const out = (r: Row, p?: { favourite: boolean; isDefault: boolean }): Renderer => ({
    id: r.id,
    name: r.name ?? r.friendlyName,
    room: r.room,
    model: r.model,
    reachable: reachable(r),
    // Reported reachable but not found lately: nobody knows why.
    reason: reachable(r) ? null : r.reachable ? "unknown" : ((r.reason as Renderer["reason"]) ?? "unknown"),
    lastSeenAt: iso(r.lastSeenAt),
    capabilities: (r.capabilities as Renderer["capabilities"]) ?? null,
    wakeMac: r.wakeMac,
    favourite: p?.favourite ?? false,
    isDefault: p?.isDefault ?? false,
  });
  const row = async (id: string) => (await d.select().from(musicRenderer).where(eq(musicRenderer.id, id)))[0];
  const prefsOf = async (personId: string, id: string) =>
    (
      await d
        .select()
        .from(musicRendererPref)
        .where(and(eq(musicRendererPref.personId, personId), eq(musicRendererPref.rendererId, id)))
    )[0];
  const one = async (personId: string, id: string) => {
    const r = await row(id);
    if (!r) throw new Problem(roomsErrors.rendererNotFound);
    return out(r, await prefsOf(personId, id));
  };

  /** After a rename or a forget: show the new name and room now, or drop a forgotten renderer. */
  async function rendererChanged(id: string) {
    const e = entries.get(id);
    if (!e) return;
    const r = await row(id);
    if (r) entries.set(id, { ...e, rendererName: (r.name ?? r.friendlyName).slice(0, 80), room: r.room });
    else {
      entries.delete(id);
      takenBy.delete(id);
    }
    await roomsChanged();
  }

  /** The first use counts: later ones leave it. */
  const markUsed = (tx: Pick<typeof d, "update">, id: string) =>
    tx
      .update(musicRenderer)
      .set({ usedAt: new Date(now()) })
      .where(and(eq(musicRenderer.id, id), isNull(musicRenderer.usedAt)));

  async function resolve(id: string, answer: "accepted" | "refused" | "expired") {
    const held = questions.get(id);
    if (!held || held.q.answer) return;
    clearTimeout(held.timer);
    held.q = { ...held.q, answer };
    held.at = now();
    // Added to their queue, the owner keeps driving the renderer: only a replace hands it over.
    if (answer !== "refused" && held.q.choice === "replace")
      takenBy.set(held.q.rendererId, { profileId: held.from.profileId, at: now() });
    await tell(held.from, "music-take-over.answered", id);
    // The owner's other devices drop the question too.
    await tell(held.to, "music-take-over.answered", id);
  }

  return {
    // --- renderers -------------------------------------------------------------------------------------------
    /**
     * The renderers reachable now, plus those that can be woken (an offline one with a MAC keeps its wake button);
     * `all` (admins' MCP) lists the offline ones too. Offline renderers keep their name, room and prefs.
     */
    async list(personId: string, all = false): Promise<Renderer[]> {
      const prefs = new Map(
        (await d.select().from(musicRendererPref).where(eq(musicRendererPref.personId, personId))).map((p) => [
          p.rendererId,
          p,
        ]),
      );
      return (await d.select().from(musicRenderer))
        .filter((r) => all || reachable(r) || !!r.wakeMac)
        .map((r) => out(r, prefs.get(r.id)))
        .sort(
          (a, b) =>
            Number(b.favourite) - Number(a.favourite) ||
            (a.room ?? "￿").localeCompare(b.room ?? "￿") ||
            a.name.localeCompare(b.name),
        );
    },

    /** A phone reports a renderer it found or checked (upsert; the household's name and room stay). */
    async report(personId: string, id: string, r: Report): Promise<Renderer> {
      const t = new Date(now());
      await d.transaction(async (tx) => {
        const [known] = await tx.select({ id: musicRenderer.id }).from(musicRenderer).where(eq(musicRenderer.id, id));
        if (!known) {
          const [n] = await tx.select({ n: count() }).from(musicRenderer);
          if ((n?.n ?? 0) >= MAX_RENDERERS) throw new Problem(roomsErrors.tooMany);
        }
        const set = {
          friendlyName: r.friendlyName,
          model: r.model,
          reachable: r.reachable,
          reason: r.reachable ? null : (r.reason ?? "unknown"),
          // An unreachable report keeps the profile found before: the device did not change, only its mood.
          ...(r.capabilities && { capabilities: r.capabilities }),
          ...(r.reachable && { lastSeenAt: t }),
          updatedAt: t,
        };
        await tx
          .insert(musicRenderer)
          .values({ id, ...set, createdAt: t })
          .onConflictDoUpdate({ target: musicRenderer.id, set });
      });
      return one(personId, id);
    },

    /** Name, room and wake MAC are the household's; favourite and default the caller's. */
    async update(personId: string, id: string, u: Update): Promise<Renderer> {
      if (!(await row(id))) throw new Problem(roomsErrors.rendererNotFound);
      const { name, room, favourite, isDefault, wakeMac } = u;
      await d.transaction(async (tx) => {
        // Named, placed, favoured: the household uses it, so it is kept while offline.
        await markUsed(tx, id);
        if (name !== undefined || room !== undefined || wakeMac !== undefined)
          await tx
            .update(musicRenderer)
            .set({
              ...(name !== undefined && { name }),
              ...(room !== undefined && { room: room || null }),
              ...(wakeMac !== undefined && { wakeMac }),
              updatedAt: new Date(now()),
            })
            .where(eq(musicRenderer.id, id));
        if (favourite === undefined && isDefault === undefined) return;
        if (isDefault)
          await tx
            .update(musicRendererPref)
            .set({ isDefault: false })
            .where(and(eq(musicRendererPref.personId, personId), ne(musicRendererPref.rendererId, id)));
        const set = { ...(favourite !== undefined && { favourite }), ...(isDefault !== undefined && { isDefault }) };
        await tx
          .insert(musicRendererPref)
          .values({ personId, rendererId: id, ...set })
          .onConflictDoUpdate({ target: [musicRendererPref.personId, musicRendererPref.rendererId], set });
      });
      if (name !== undefined || room !== undefined) await rendererChanged(id);
      return one(personId, id);
    },

    /** Admins: forgetting drops everyone's favourites and defaults for it and ends its cast URLs at once. */
    async forget(actor: string, id: string) {
      await d.transaction(async (tx) => {
        const gone = await tx.delete(musicRenderer).where(eq(musicRenderer.id, id)).returning({ id: musicRenderer.id });
        if (!gone.length) throw new Problem(roomsErrors.rendererNotFound);
        await deps.audit.record(tx, { kind: roomsActivity.forgotten, actor, subject: id });
      });
      await rendererChanged(id);
    },

    // --- rooms -----------------------------------------------------------------------------------------------
    /** What `me` may see: a kids profile sees that a room plays, not an explicit track. */
    rooms(me: Pick<Me, "profile">): Presence[] {
      const kids = me.profile?.kidsMaxAge != null;
      return [...entries.values()]
        .map(({ explicit, atMs: _, positionMs: __, owner: ___, ...p }) =>
          explicit && kids ? { ...p, trackId: null, title: null, artist: null } : p,
        )
        .sort((a, b) => (a.room ?? a.rendererName).localeCompare(b.room ?? b.rendererName));
    },

    async reportRooms(me: Me, r: RoomReport) {
      const t = now();
      const controller = me.deviceId;
      const o = await deps.owner(me);
      const ids = [...new Set(r.casts.map((c) => c.rendererId))];
      const known = new Map(
        ids.length
          ? (await d.select().from(musicRenderer).where(inArray(musicRenderer.id, ids))).map((x) => [x.id, x])
          : [],
      );
      const trackIds = [...new Set(r.casts.flatMap((c) => (c.trackId ? [c.trackId] : [])))];
      // Seen with the reporter's own profile: what they may not play, they cannot announce either.
      const tracks = new Map((await deps.streams.tracks(trackIds, me)).map((x) => [x.id, x]));
      const kids = me.profile?.kidsMaxAge != null;
      let changed = false;
      const seen = new Set<string>();
      for (const cast of r.casts) {
        const renderer = known.get(cast.rendererId);
        // Unknown renderers are reported first (PUT renderers/{id}); until then they are not shown.
        if (!renderer) continue;
        // ponytail: only an answered take-over settles who owns a renderer; two people driving it without asking
        // still flip "started by" on each report.
        const taken = takenBy.get(cast.rendererId);
        if (taken && taken.profileId !== o.profileId) continue;
        if (taken) taken.at = t;
        seen.add(cast.rendererId);
        const track = cast.trackId ? tracks.get(cast.trackId) : undefined;
        const visible = track && !(track.explicit && kids) ? track : undefined;
        const next = {
          rendererId: cast.rendererId,
          rendererName: (renderer.name ?? renderer.friendlyName).slice(0, 80),
          room: renderer.room,
          // Whoever controls it now started what plays there: a take-over makes it theirs.
          startedBy: pub(o),
          controllerDeviceId: controller,
          trackId: visible?.id ?? null,
          title: visible?.title.slice(0, 200) ?? null,
          artist: visible?.artist?.slice(0, 200) ?? null,
          playing: cast.playing,
          at: new Date(t).toISOString(),
          explicit: visible?.explicit ?? false,
          atMs: t,
          positionMs: Math.max(0, cast.positionMs),
          owner: o,
        };
        const before = entries.get(cast.rendererId);
        // Everything but the time and position, so a 30-second refresh that changes nothing tells nobody.
        const same = (e: typeof next) => JSON.stringify({ ...e, at: 0, atMs: 0, positionMs: 0 });
        if (!before || same(before) !== same(next)) changed = true;
        entries.set(cast.rendererId, next);
      }
      // What this controller played before and no longer reports has stopped.
      for (const [id, e] of entries)
        if (e.owner.profileId === o.profileId && e.controllerDeviceId === controller && !seen.has(id)) {
          entries.delete(id);
          if (takenBy.get(id)?.profileId === o.profileId) takenBy.delete(id);
          changed = true;
        }
      if (changed) await roomsChanged();
    },

    /** Admins' now playing: every cast as reported, the position as of its report (music.rooms sessions.ts). */
    casts() {
      return [...entries.values()].map(({ explicit: _, owner: __, ...e }) => e);
    },

    // --- take-over -------------------------------------------------------------------------------------------
    /** null: nobody (else) plays there, so the asker just takes the renderer. */
    async ask(me: Me, a: Ask): Promise<TakeOver | null> {
      if (!(await row(a.rendererId))) throw new Problem(roomsErrors.rendererNotFound);
      const entry = entries.get(a.rendererId);
      const o = await deps.owner(me);
      if (!entry || entry.owner.profileId === o.profileId) return null;
      // One open question per asker and renderer: asking again does not ring the owner's phones again; a changed
      // choice or track list updates the question (same id and deadline) so the owner answers what is meant.
      for (const held of questions.values()) {
        const q = held.q;
        if (q.answer || held.from.profileId !== o.profileId || q.rendererId !== a.rendererId) continue;
        if (q.choice !== a.choice || q.trackIds.join() !== a.trackIds.join()) {
          held.q = { ...q, choice: a.choice, trackIds: a.trackIds };
          await tell(held.to, "music-take-over.asked", q.id);
        }
        return held.q;
      }
      const q: TakeOver = {
        ...a,
        id: randomUUID(),
        from: pub(o),
        to: entry.startedBy,
        expiresAt: new Date(now() + takeOverMs).toISOString(),
        answer: null,
      };
      // No answer in time counts as accepted: the owner may be away from the phone.
      const timer = setTimeout(() => void resolve(q.id, "expired"), takeOverMs);
      timer.unref?.();
      questions.set(q.id, { q, at: now(), from: o, to: entry.owner, timer });
      await tell(entry.owner, "music-take-over.asked", q.id);
      return q;
    },

    /** The questions asked of `me`'s profile and its own: open, or answered in the last minute. */
    async takeOvers(me: Me): Promise<TakeOver[]> {
      const t = now();
      const { profileId } = await deps.owner(me);
      for (const [id, h] of questions) if (h.q.answer && t - h.at > ANSWERED_KEEP_MS) questions.delete(id);
      return [...questions.values()]
        .filter((h) => h.from.profileId === profileId || h.to.profileId === profileId)
        .map((h) => h.q);
    },

    /** Only the profile asked may answer; the asker may only withdraw ("refused"). */
    async answer(me: Me, id: string, answer: "accepted" | "refused") {
      const held = questions.get(id);
      if (!held || held.q.answer) throw new Problem(roomsErrors.takeOverNotFound);
      const { profileId } = await deps.owner(me);
      const withdraw = held.from.profileId === profileId && answer === "refused";
      if (held.to.profileId !== profileId && !withdraw) throw new Problem(roomsErrors.takeOverForbidden);
      await resolve(id, answer);
    },

    /**
     * Wake-on-LAN from the server (works when it sits on the speaker's network; a phone there can send the same
     * packet itself, packages/upnp `magicPacket`). A speaker that was never given a MAC cannot be woken.
     */
    async wake(id: string) {
      const r = await row(id);
      if (!r) throw new Problem(roomsErrors.rendererNotFound);
      if (!r.wakeMac) throw new Problem(roomsErrors.noWakeMac);
      const to = deps.wakeTo ?? { host: "255.255.255.255", port: 9 };
      await sendUdp(Buffer.from(magicPacket(r.wakeMac), "base64"), to.host, to.port);
    },

    // --- cast URLs -------------------------------------------------------------------------------------------
    /**
     * An absolute URL one renderer fetches for one track, and its cover. The path names the renderer and the person,
     * so forgetting the renderer or deleting the person ends it at once. It is no permission check on the renderer:
     * any signed-in person may report one, and the URL plays only what the person may stream anyway.
     */
    async castStream(me: Me, input: CastInput): Promise<CastStream> {
      let base: URL;
      try {
        base = new URL(deps.publicUrl());
      } catch {
        throw new Problem(roomsErrors.noPublicUrl);
      }
      if (!(await row(input.rendererId))) throw new Problem(roomsErrors.rendererNotFound);
      await markUsed(d, input.rendererId);
      const track = await deps.streams.playable(me, input.trackId);
      // A renderer plays what it is given, so the levelling goes into the stream itself (MUSIC-4).
      const dec = deps.streams.decide(track, input, await deps.streams.gainFor(me, track));
      const expiresAt = now() + STREAM_TTL_MS;
      const url = deps.share.url(
        `c/${input.rendererId}/${me.person.id}/${track.id}/${dec.params}.${dec.ext}`,
        expiresAt,
      );
      return {
        url,
        expiresAt: new Date(expiresAt).toISOString(),
        format: dec.format,
        mimeType: dec.mimeType,
        seek: dec.format === "original" ? "bytes" : "offset",
        durationMs: track.durationMs,
        sampleRate: dec.sampleRate,
        // Already applied in the stream: nobody turns it up or down again.
        gainDb: null,
        absoluteUrl: new URL(url, base).href,
        artUrl: track.art ? new URL(deps.share.url(track.art), base).href : null,
      };
    },

    /** Whether a verified cast token still holds: the renderer is the one it was made for, and the person exists. */
    async castValid(token: string, rendererId: string, personId: string) {
      const r = await row(rendererId);
      // Any phone that finds the renderer again re-creates its row; a URL from before that stays dead.
      if (!r || r.createdAt.getTime() > tokenExpiry(token) - STREAM_TTL_MS) return false;
      return deps.personExists(personId);
    },

    /** Every 30 s: reports that went quiet are dropped, and renderers never used and unseen for a day deleted. */
    async sweep() {
      const t = now();
      const old = new Date(t - PRUNE_MS);
      await d
        .delete(musicRenderer)
        .where(
          and(
            isNull(musicRenderer.usedAt),
            lt(musicRenderer.createdAt, old),
            or(isNull(musicRenderer.lastSeenAt), lt(musicRenderer.lastSeenAt, old)),
          ),
        );
      let changed = false;
      for (const [id, e] of entries)
        if (t - e.atMs > PRESENCE_TTL_MS) {
          entries.delete(id);
          changed = true;
        }
      for (const [id, tk] of takenBy) if (t - tk.at > PRESENCE_TTL_MS) takenBy.delete(id);
      if (changed) await roomsChanged();
    },

    stop() {
      for (const h of questions.values()) clearTimeout(h.timer);
    },
  };
}
