// music.queue (spec.md): one profile's devices around one queue. No websocket per device: every
// change is an HTTP call and every device hears of it on core's event stream (architecture §9: one bus, re-checked
// sessions), then refetches. The server is the authority: ops are applied in the order they arrive and numbered;
// where playback is lives next to the queue and does not raise the version. Memory holds only who is present.
import type { playback } from "@catodi/contract/music";
import type { Me } from "@catodi/identity";
import { defineError, Problem } from "@catodi/kernel";
import type { Db } from "@catodi/kernel/db";
import type { Events, Tx } from "@catodi/kernel/events";
import { eq, sql } from "drizzle-orm";
import type { z } from "zod";
import { applyQueueOp, EMPTY_QUEUE } from "./ops.ts";
import { musicPlay, musicQueue } from "./schema.ts";

type QueueState = playback.QueueState;
type Snapshot = z.infer<typeof playback.QueueSnapshot>;
type Playback = z.infer<typeof playback.Playback>;
type OpInput = z.infer<typeof playback.QueueOpInput>;
type Command = z.infer<typeof playback.RemoteCommand>;
type PlayEvent = z.infer<typeof playback.PlayEvent>;
type Device = z.infer<typeof playback.PresenceDevice>;
type Recent = [opId: string, version: number, deviceId: string];

export const queueErrors = {
  protocol: defineError({
    code: "music.queue-protocol",
    status: 400,
    title: "This app speaks another queue protocol: update it.",
  }),
  notActive: defineError({
    code: "music.not-active-device",
    status: 409,
    title: "Another device is playing; take over first.",
  }),
};

/** Op ids remembered per device: a device resends at most what it keeps pending (500), so that many are kept. */
export const RECENT_PER_DEVICE = 500;
const RECENT_OPS = 4 * RECENT_PER_DEVICE;
/** The active device reports every 10 s while playing; a pause or take-over counts at most this much on top. */
const MAX_DRIFT_MS = 15_000;
/** A device says it is here every 30 s while the player is open; without that for this long it is gone. */
export const PRESENCE_TTL_MS = 75_000;

/**
 * Whose queue a call is: the session's profile, or the person's first when none is selected (core/profiles). A kids
 * profile has its own queue, so it never sees or plays the grown-up's.
 */
export type Owner = { personId: string; profileId: string; first: boolean; name: string };

export type QueueDeps = {
  db: Db;
  /** The person's profiles, oldest first (core/profiles `list`, which makes the first one when there is none). */
  profiles: (personId: string) => Promise<{ id: string; name: string }[]>;
  events: Pick<Events, "emit">;
  /** The person's live sessions (core/identity); a revoked one is missing. */
  devices: (
    personId: string,
  ) => Promise<{ id: string; name: string; platform: Device["platform"]; createdAt: string }[]>;
  /** The tracks `me` may play (music.stream's library hook), for listens. */
  tracks: (ids: string[], me: Me) => Promise<{ id: string }[]>;
  now?: () => number;
};

export type Queue = ReturnType<typeof createQueue>;

export function createQueue(deps: QueueDeps) {
  const d = deps.db.db;
  const now = deps.now ?? Date.now;
  /** profile → its person and device → last seen (ms). A device is here for one profile at a time. */
  const present = new Map<string, { personId: string; seen: Map<string, number> }>();

  /** `profileId` null: the person's first profile, as for a session with none selected. */
  async function ownerOf(personId: string, profileId: string | null): Promise<Owner | null> {
    const all = await deps.profiles(personId);
    const p = profileId ? all.find((x) => x.id === profileId) : all[0];
    return p ? { personId, profileId: p.id, first: p.id === all[0]?.id, name: p.name } : null;
  }
  async function owner(me: Me): Promise<Owner> {
    // A selected profile that is gone meanwhile counts as the first one, as core/profiles `active` does.
    const o = (await ownerOf(me.person.id, me.profile?.id ?? null)) ?? (await ownerOf(me.person.id, null));
    if (!o) throw new Error("a person without a profile");
    return o;
  }
  /** Events for one profile: only its sessions get them (core/kernel/events `forProfile`). */
  const event = (o: Owner, type: string, subject: string, data: Record<string, unknown> = {}) => ({
    type,
    subject,
    audience: o.personId,
    data: { ...data, profile: o.profileId, firstProfile: o.first },
  });

  const here = (o: Owner, deviceId: string) => {
    for (const [id, p] of present)
      if (id !== o.profileId && p.seen.delete(deviceId) && !p.seen.size) present.delete(id);
    const p = present.get(o.profileId) ?? { personId: o.personId, seen: new Map<string, number>() };
    p.seen.set(deviceId, now());
    present.set(o.profileId, p);
  };
  async function devices(o: Owner): Promise<Device[]> {
    const seen = present.get(o.profileId)?.seen;
    if (!seen) return [];
    const t = now();
    return (await deps.devices(o.personId))
      .filter((dv) => t - (seen.get(dv.id) ?? Number.NEGATIVE_INFINITY) <= PRESENCE_TTL_MS)
      .map((dv) => ({ id: dv.id, name: dv.name.slice(0, 80), platform: dv.platform, signedInAt: dv.createdAt }));
  }

  type Row = typeof musicQueue.$inferSelect;
  const emptyRow = (o: Owner) => {
    const { version: _, ...state } = EMPTY_QUEUE;
    return { profileId: o.profileId, personId: o.personId, state, positionAt: new Date(0), updatedAt: new Date(now()) };
  };
  /** The row, locked for this transaction; made first when the profile has none. */
  async function lock(tx: Tx, o: Owner): Promise<Row> {
    await tx.insert(musicQueue).values(emptyRow(o)).onConflictDoNothing();
    const [row] = await tx.select().from(musicQueue).where(eq(musicQueue.profileId, o.profileId)).for("update");
    return row as Row;
  }
  const rowOf = async (profileId: string) =>
    (await d.select().from(musicQueue).where(eq(musicQueue.profileId, profileId)))[0];
  const queueOf = (r: Row | undefined): QueueState =>
    r ? { ...(r.state as Omit<QueueState, "version">), version: r.version } : EMPTY_QUEUE;
  const playbackOf = (r: Row | undefined): Playback => ({
    activeDeviceId: r?.activeDeviceId ?? null,
    itemId: r?.itemId ?? null,
    positionMs: r?.positionMs ?? 0,
    playing: r?.playing ?? false,
    at: (r?.positionAt ?? new Date(0)).toISOString(),
  });
  /** Where playback is at `t`, as a position reported at `t`. */
  const settle = (r: Row, t: number) => ({
    positionMs: r.positionMs + (r.playing ? Math.min(Math.max(0, t - r.positionAt.getTime()), MAX_DRIFT_MS) : 0),
    positionAt: new Date(t),
  });
  async function setPlayback(tx: Tx, o: Owner, set: Partial<Row>): Promise<Playback> {
    const [r] = await tx
      .update(musicQueue)
      .set({ ...set, updatedAt: new Date(now()) })
      .where(eq(musicQueue.profileId, o.profileId))
      .returning();
    await deps.events.emit(tx, event(o, "music-playback.changed", o.profileId));
    return playbackOf(r);
  }
  const devicesChanged = (o: Owner) =>
    d.transaction((tx) => deps.events.emit(tx, event(o, "music-devices.changed", o.profileId)));

  return {
    owner,

    /** `have`: the version the caller has; the queue (thousands of items) goes out only when it is newer. */
    async snapshot(me: Me, have = -1): Promise<Snapshot> {
      const o = await owner(me);
      const r = await rowOf(o.profileId);
      return {
        profileId: o.profileId,
        queue: (r?.version ?? 0) > have ? queueOf(r) : null,
        playback: playbackOf(r),
        devices: await devices(o),
        now: new Date(now()).toISOString(),
      };
    },

    /**
     * music.guest: where a profile's playback is now (the position settled as for `active`), the item playing and up
     * to `ahead` items after it, and when the row last changed. `profileId` null: the person's first profile. Null:
     * that profile never had a queue (or is not the person's).
     */
    async shared(personId: string, profileId: string | null, ahead: number) {
      const id = profileId ?? (await ownerOf(personId, null))?.profileId;
      const r = id ? await rowOf(id) : undefined;
      if (!r || r.personId !== personId) return null;
      const state = r.state as Omit<QueueState, "version">;
      const at = state.items.findIndex((i) => i.id === (r.itemId ?? state.currentId));
      return {
        current: state.items[at] ?? null,
        next: at < 0 ? [] : state.items.slice(at + 1, at + 1 + ahead),
        playing: r.playing && at >= 0,
        positionMs: settle(r, now()).positionMs,
        updatedAt: r.updatedAt.getTime(),
      };
    },

    /** PUT presence: this session is here. A device new to the list is told to the others. */
    async presence(me: Me) {
      const o = await owner(me);
      const fresh = !(await devices(o)).some((dv) => dv.id === me.deviceId);
      here(o, me.deviceId);
      if (fresh) await devicesChanged(o);
    },

    async op(me: Me, input: OpInput) {
      if (input.protocol !== 1) throw new Problem(queueErrors.protocol);
      const o = await owner(me);
      here(o, me.deviceId);
      return d.transaction(async (tx) => {
        const row = await lock(tx, o);
        const recent = row.recentOps as Recent[];
        // Sent again after a lost answer: it is in already. The old version tells the sender to let go of it.
        const seen = recent.find(([opId]) => opId === input.opId);
        if (seen) return { version: seen[1], opId: input.opId, applied: true };
        const next = applyQueueOp(queueOf(row), input.op);
        if (!next) return { version: row.version, opId: input.opId, applied: false };
        const version = row.version + 1;
        let own = 0;
        const kept = [...recent, [input.opId, version, me.deviceId] satisfies Recent]
          .reverse()
          .filter((r) => r[2] !== me.deviceId || ++own <= RECENT_PER_DEVICE)
          .reverse()
          .slice(-RECENT_OPS);
        const { version: _, ...state } = next;
        await tx
          .update(musicQueue)
          .set({ version, state, recentOps: kept, updatedAt: new Date(now()) })
          .where(eq(musicQueue.profileId, o.profileId));
        await deps.events.emit(tx, event(o, "music-queue.changed", o.profileId, { version, deviceId: me.deviceId }));
        return { version, opId: input.opId, applied: true };
      });
    },

    /** Only the device that makes the sound says where it is. */
    async position(me: Me, p: { itemId: string | null; positionMs: number; playing: boolean }) {
      const o = await owner(me);
      here(o, me.deviceId);
      return d.transaction(async (tx) => {
        const row = await lock(tx, o);
        if (row.activeDeviceId !== me.deviceId) throw new Problem(queueErrors.notActive);
        return setPlayback(tx, o, { ...p, positionAt: new Date(now()) });
      });
    },

    /** Make `deviceId` (default: this session) the one that plays; it resumes at the known position. */
    async takeOver(me: Me, deviceId?: string) {
      const o = await owner(me);
      here(o, me.deviceId);
      const target = deviceId ?? me.deviceId;
      // Only a device here for this profile: a kids session cannot take over the grown-up's playback, nor hand its own.
      const ok = (await devices(o)).some((dv) => dv.id === target);
      return d.transaction(async (tx) => {
        const row = await lock(tx, o);
        // A device that is not here cannot play: the asker hears where playback still is.
        if (!ok) return playbackOf(row);
        return setPlayback(tx, o, { ...settle(row, now()), activeDeviceId: target });
      });
    },

    /**
     * Admins' now playing: every profile whose active device is here, with the current track and the position settled
     * to now. A remembered queue whose device left is no session.
     */
    async active() {
      const t = now();
      const rows = await d.select().from(musicQueue).where(sql`${musicQueue.activeDeviceId} is not null`);
      const live = rows.filter((r) => {
        const seen = present.get(r.profileId)?.seen.get(r.activeDeviceId as string);
        return seen !== undefined && t - seen <= PRESENCE_TTL_MS;
      });
      const names = new Map(
        (await Promise.all([...new Set(live.map((r) => r.personId))].map(deps.profiles))).flat().map((p) => [p.id, p]),
      );
      return live.map((r) => {
        const item = (r.state as Omit<QueueState, "version">).items.find((i) => i.id === r.itemId);
        return {
          personId: r.personId,
          profile: { id: r.profileId, name: names.get(r.profileId)?.name ?? "" },
          deviceId: r.activeDeviceId as string,
          trackId: item?.trackId ?? null,
          positionMs: settle(r, t).positionMs,
          playing: r.playing,
          at: r.positionAt.toISOString(),
        };
      });
    },

    /** Remote control: handed to the active device on the event stream (thin: the command itself). */
    async command(me: Me, command: Command) {
      const o = await owner(me);
      here(o, me.deviceId);
      const r = await rowOf(o.profileId);
      if (!r?.activeDeviceId) return;
      await d.transaction((tx) =>
        deps.events.emit(
          tx,
          event(o, "music-command.sent", r.activeDeviceId as string, { command, fromDeviceId: me.deviceId }),
        ),
      );
    },

    /** One listen; a resent id changes nothing. "applied", "duplicate", or "rejected" for a track `me` may not play. */
    async play(me: Me, id: string, e: PlayEvent): Promise<"applied" | "duplicate" | "rejected"> {
      // ponytail: a track gone from the library (or hidden from this profile) drops its listen; keep them if missed.
      if ((await deps.tracks([e.trackId], me)).length === 0) return "rejected";
      const rows = await d
        .insert(musicPlay)
        .values({
          personId: me.person.id,
          id,
          profileId: me.profile?.id ?? null,
          trackId: e.trackId,
          // A phone's clock may run ahead; a listen is never in the future.
          startedAt: new Date(Math.min(Date.parse(e.startedAt), now())),
          playedMs: e.playedMs,
          completed: e.completed,
          deviceId: me.deviceId,
          contextKind: e.context?.kind ?? null,
          contextId: e.context?.id ?? null,
          contextTitle: e.context?.title ?? null,
        })
        .onConflictDoNothing()
        .returning({ id: musicPlay.id });
      return rows.length ? "applied" : "duplicate";
    },

    /** Plays and queues of `from` (a duplicate that went to the trash) are `to`'s from now on; the devices hear of it. */
    async replaceTrack(tx: Tx, from: string, to: string) {
      await tx.update(musicPlay).set({ trackId: to }).where(eq(musicPlay.trackId, from));
      const rows = await tx
        .select()
        .from(musicQueue)
        .where(sql`${musicQueue.state} -> 'items' @> ${JSON.stringify([{ trackId: from }])}::jsonb`)
        .for("update");
      for (const r of rows) {
        const state = r.state as Omit<QueueState, "version">;
        const items = state.items.map((i) => (i.trackId === from ? { ...i, trackId: to } : i));
        const version = r.version + 1;
        await tx
          .update(musicQueue)
          .set({ version, state: { ...state, items } })
          .where(eq(musicQueue.profileId, r.profileId));
        const o = await ownerOf(r.personId, r.profileId);
        if (o) await deps.events.emit(tx, event(o, "music-queue.changed", o.profileId, { version }));
      }
    },

    /**
     * Every 30 s: devices gone quiet leave presence; an active device that left while playing is paused where it was,
     * and one that was revoked (its session is gone) is active no more.
     */
    async sweep() {
      const t = now();
      for (const [profileId, { personId, seen }] of present) {
        const live = new Set((await deps.devices(personId)).map((dv) => dv.id));
        let left = false;
        for (const [id, at] of seen)
          if (t - at > PRESENCE_TTL_MS || !live.has(id)) {
            seen.delete(id);
            left = true;
          }
        if (!seen.size) present.delete(profileId);
        const o = left ? await ownerOf(personId, profileId) : null;
        if (o) await devicesChanged(o);
      }
      const rows = await d.select().from(musicQueue).where(sql`${musicQueue.activeDeviceId} is not null`);
      for (const r of rows) {
        const active = r.activeDeviceId as string;
        const revoked = !(await deps.devices(r.personId)).some((dv) => dv.id === active);
        const gone = !present.get(r.profileId)?.seen.has(active);
        if (!revoked && !(gone && r.playing)) continue;
        const o = await ownerOf(r.personId, r.profileId);
        if (!o) continue;
        await d.transaction(async (tx) => {
          // Read again under the lock: meanwhile another device may have taken over, or this one came back.
          const row = await lock(tx, o);
          const back = present.get(r.profileId)?.seen.has(active);
          if (row.activeDeviceId !== active || (!revoked && (back || !row.playing))) return;
          await setPlayback(tx, o, { ...settle(row, t), playing: false, activeDeviceId: revoked ? null : active });
        });
      }
    },
  };
}
