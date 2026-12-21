// video.remote (spec.md): "Play on TV". In memory: which TV apps hold a long poll now, their queued commands and their
// last reported state. Every command is checked against the caller's account and the TV's live session.
// ponytail: one server process holds the queues; a restart drops them (TVs re-poll at once, phones re-send). Move them
// to Postgres LISTEN/NOTIFY if Catodi ever runs more than one server process.
import { type Audit, defineActivity } from "@catodi/audit";
import type { remote as contract } from "@catodi/contract";
import type { Me } from "@catodi/identity";
import { defineError, Problem } from "@catodi/kernel";
import { type z, z as zod } from "zod";

export type TvCommand = z.infer<typeof contract.TvCommand>;
export type TvState = z.infer<typeof contract.TvState>;
export type RemoteTv = z.infer<typeof contract.RemoteTv>;
export type Delivered = z.infer<typeof contract.DeliveredTvCommand>;

/** A wait answers empty after this long; the TV calls again at once. */
export const WAIT_MS = 25_000;
/** A TV that has not waited for this long is off (a wait's length plus a slow re-poll). */
export const ONLINE_MS = 40_000;
/** A command the TV has not collected within this long is dropped: a TV coming back later never plays a stale one. */
export const COMMAND_TTL_MS = 30_000;
/** Commands per sending device per minute. */
export const PER_MINUTE = 60;

export const remoteErrors = {
  tvNotFound: defineError({
    code: "remote.tv-not-found",
    status: 404,
    title: "That TV is not on, or not signed in to this account.",
  }),
  notAllowed: defineError({
    code: "remote.not-allowed",
    status: 403,
    title: "The profile on that TV may not watch this title.",
  }),
  throttled: defineError({ code: "remote.throttled", status: 429, title: "Too many commands. Wait a moment." }),
};

export const remoteActivity = {
  played: defineActivity("remote.played", zod.object({ item: zod.string() })),
};

type Tv = {
  personId: string;
  name: string;
  platform: RemoteTv["platform"];
  seenAt: number;
  seq: number;
  queue: (Delivered & { at: number })[];
  waiters: Set<() => void>;
  state: TvState | null;
  /** The person's play progress changed on another device since the last answer: the TV revalidates its screens. */
  stale: boolean;
};

export type RemoteDeps = {
  now?: () => number;
  /** The live session's Me, null when it is signed out or gone (identity.meBySession). */
  meOf: (deviceId: string) => Promise<Me | null>;
  /** The session's device name and platform (identity.devices). */
  device: (me: Me) => Promise<{ name: string; platform: RemoteTv["platform"] } | null>;
  /** Whether the session's active profile may see and play the item (catalog.items with its viewer). */
  visible: (me: Me, itemId: string) => Promise<boolean>;
  /** Writes the activity entry. */
  record: (entry: Parameters<Audit["record"]>[1]) => Promise<void>;
};

export function createRemote(deps: RemoteDeps) {
  const now = deps.now ?? Date.now;
  const tvs = new Map<string, Tv>();
  const sent = new Map<string, number[]>();

  const online = (tv: Tv | undefined, personId: string): tv is Tv =>
    !!tv && tv.personId === personId && (tv.waiters.size > 0 || now() - tv.seenAt < ONLINE_MS);

  /** Drops TVs that are off with nobody waiting, and senders with no command in the last minute. */
  function prune() {
    const t = now();
    for (const [id, tv] of tvs) if (!tv.waiters.size && t - tv.seenAt >= ONLINE_MS) tvs.delete(id);
    for (const [key, times] of sent) if (!times.some((x) => t - x < 60_000)) sent.delete(key);
  }

  async function register(me: Me): Promise<Tv> {
    prune();
    let tv = tvs.get(me.deviceId);
    if (!tv || tv.personId !== me.person.id) {
      const d = await deps.device(me);
      tv = {
        personId: me.person.id,
        name: d?.name ?? "TV",
        platform: d?.platform ?? "other",
        seenAt: now(),
        seq: tv?.seq ?? 0,
        queue: [],
        waiters: new Set(),
        state: null,
        stale: false,
      };
      tvs.set(me.deviceId, tv);
    }
    tv.seenAt = now();
    return tv;
  }

  /** The commands after `since` that have not expired; older ones leave the queue. */
  const pending = (tv: Tv, since: number) => {
    tv.queue = tv.queue.filter((c) => c.seq > since && now() - c.at < COMMAND_TTL_MS);
    return tv.queue.map(({ at: _, ...c }) => c);
  };

  /** The account's TVs that are on (an agent token's owner sees them all). */
  function listFor(personId: string): RemoteTv[] {
    const out: RemoteTv[] = [];
    for (const [id, tv] of tvs)
      if (online(tv, personId)) out.push({ id, name: tv.name, platform: tv.platform, state: tv.state });
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  return {
    /**
     * The TV's long poll: queued commands after `since` at once, else the first that arrives within WAIT_MS. Without
     * `since` (a listener starting) it answers at once with the TV's current position and no commands: a restarted
     * TV app never replays what an earlier listener already played.
     */
    async wait(
      me: Me,
      since: number | undefined,
      signal?: AbortSignal,
    ): Promise<{ since: number; commands: Delivered[]; stale?: true }> {
      const tv = await register(me);
      if (since === undefined) return { since: tv.seq, commands: [] };
      // A since ahead of the server (it restarted) starts over at 0.
      const from = since > tv.seq ? 0 : since;
      let commands = pending(tv, from);
      if (!commands.length && !tv.stale && !signal?.aborted) {
        await new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timer);
            tv.waiters.delete(done);
            signal?.removeEventListener("abort", done);
            resolve();
          };
          const timer = setTimeout(done, WAIT_MS);
          tv.waiters.add(done);
          signal?.addEventListener("abort", done);
        });
        commands = pending(tv, from);
      }
      tv.seenAt = now();
      const stale = tv.stale;
      tv.stale = false;
      return {
        since: commands.length ? (commands[commands.length - 1] as Delivered).seq : from,
        commands,
        ...(stale ? { stale: true as const } : {}),
      };
    },

    /**
     * `play-state.updated` (video.state, already throttled): the person's TVs other than `origin`, the device that
     * played, answer their wait with `stale` so they revalidate Continue watching and the title page.
     */
    progressed(personId: string, origin: string | undefined) {
      for (const [id, tv] of tvs) {
        if (tv.personId !== personId || id === origin) continue;
        tv.stale = true;
        for (const w of [...tv.waiters]) w();
      }
    },

    async report(me: Me, state: TvState): Promise<void> {
      (await register(me)).state = state;
    },

    /** The caller's account's TVs that are on, without the caller's own device. */
    list(me: Me): RemoteTv[] {
      return listFor(me.person.id).filter((tv) => tv.id !== me.deviceId);
    },

    /**
     * A command from `caller` (a phone's session, or an agent token's owner): `key` counts towards the throttle,
     * `actor` goes into the activity log, `name` into the TV's toast ("" for an agent).
     */
    async send(
      caller: { personId: string; deviceId?: string; key: string; actor: string; name: string },
      deviceId: string,
      command: TvCommand,
    ): Promise<void> {
      prune();
      const t = now();
      const times = (sent.get(caller.key) ?? []).filter((x) => t - x < 60_000);
      if (times.length >= PER_MINUTE) throw new Problem(remoteErrors.throttled);
      times.push(t);
      sent.set(caller.key, times);

      const tv = tvs.get(deviceId);
      // Same answer for another account's TV as for none: nothing about other accounts leaks.
      if (deviceId === caller.deviceId || !online(tv, caller.personId)) throw new Problem(remoteErrors.tvNotFound);
      // The TV's session must still be live and the same account's (signed out or revoked since its last wait).
      const tvMe = await deps.meOf(deviceId);
      if (!tvMe || tvMe.person.id !== caller.personId) {
        tvs.delete(deviceId);
        throw new Problem(remoteErrors.tvNotFound);
      }
      if (command.action === "play") {
        if (!(await deps.visible(tvMe, command.itemId))) throw new Problem(remoteErrors.notAllowed);
        await deps.record({
          kind: remoteActivity.played,
          actor: caller.actor,
          subject: deviceId,
          params: { item: command.itemId },
        });
      }
      tv.seq += 1;
      tv.queue.push({ seq: tv.seq, from: caller.name, command, at: t });
      for (const w of [...tv.waiters]) w();
    },

    /** The caller as a phone's session: its device name for the TV's toast. */
    async phone(me: Me) {
      const d = await deps.device(me);
      return {
        personId: me.person.id,
        deviceId: me.deviceId,
        key: me.deviceId,
        actor: me.person.id,
        name: d?.name ?? "",
      };
    },

    listFor,
    /** How many TVs and senders are remembered (tests: both are pruned). */
    sizes: () => ({ tvs: tvs.size, senders: sent.size }),
  };
}

export type Remote = ReturnType<typeof createRemote>;
