// music.rooms (spec.md "Sessions"): the admins' now playing. Nothing new is tracked: it joins where music.queue's
// active devices are (present, with their position) and what music.rooms' controllers report casting, one session
// per device; a device that casts shows the renderer as its output. Queues are per profile, so each session names it.
import type { playback } from "@catodi/contract/music";
import type { z } from "zod";
import type { Queue } from "../queue/queue.ts";
import type { Rooms } from "./rooms.ts";

type Session = z.infer<typeof playback.MusicSession>;
type Device = { id: string; name: string; platform: NonNullable<Session["device"]["platform"]> };

export type SessionsDeps = {
  active: Queue["active"];
  casts: Rooms["casts"];
  personName: (id: string) => Promise<string | undefined>;
  devices: (personId: string) => Promise<Device[]>;
  /** Every track of `ids` that exists (no profile filter: admins see what plays). */
  tracks: (ids: string[]) => Promise<{ id: string; title: string; artist: string | null; durationMs: number }[]>;
  now?: () => number;
};

/** `person`: only this person, by ID or name, or one of their profiles by ID or name (case-insensitive). */
export async function musicSessions(deps: SessionsDeps, person?: string): Promise<Session[]> {
  const t = (deps.now ?? Date.now)();
  const casts = deps.casts();
  const rows = (await deps.active()).map((a) => {
    const c = casts.find((x) => x.startedBy.profileId === a.profile.id && x.controllerDeviceId === a.deviceId);
    return { a, c };
  });
  const used = new Set(rows.flatMap((r) => (r.c ? [r.c] : [])));
  const raw = [
    ...rows.map(({ a, c }) =>
      c
        ? fromCast(c, t)
        : {
            personId: a.personId,
            profile: a.profile,
            deviceId: a.deviceId,
            output: null,
            ...pick(a),
            positionMs: a.positionMs,
          },
    ),
    ...casts.filter((c) => !used.has(c)).map((c) => fromCast(c, t)),
  ];
  const people = [...new Set(raw.map((r) => r.personId))];
  const names = new Map(await Promise.all(people.map(async (id) => [id, (await deps.personName(id)) ?? ""] as const)));
  // A cast keeps its reporter's name when the person is gone meanwhile.
  for (const c of casts) if (!names.get(c.startedBy.id)) names.set(c.startedBy.id, c.startedBy.name);
  const q = person?.trim().toLowerCase();
  const wanted = raw.filter(
    (r) =>
      !q ||
      [r.personId, r.profile.id].includes(person?.trim() ?? "") ||
      [names.get(r.personId), r.profile.name].some((n) => n?.toLowerCase() === q),
  );
  const devices = new Map(
    await Promise.all(
      [...new Set(wanted.map((r) => r.personId))].map(async (id) => [id, await deps.devices(id)] as const),
    ),
  );
  const tracks = new Map(
    (await deps.tracks([...new Set(wanted.flatMap((r) => (r.trackId ? [r.trackId] : [])))])).map((x) => [x.id, x]),
  );
  return wanted
    .map((r): Session => {
      const dv = devices.get(r.personId)?.find((x) => x.id === r.deviceId);
      const tr = r.trackId ? tracks.get(r.trackId) : undefined;
      return {
        person: { id: r.personId, name: names.get(r.personId) ?? "" },
        profile: r.profile,
        device: { id: r.deviceId, name: dv?.name ?? null, platform: dv?.platform ?? null },
        output: r.output ?? { kind: "device", rendererId: null, name: dv?.name ?? null, room: null },
        trackId: r.trackId,
        title: tr?.title ?? r.title,
        artist: tr?.artist ?? r.artist,
        // A podcast episode of unknown length has 0: no duration, and no clamp (it would pin the position at 0).
        durationMs: tr?.durationMs || null,
        // The settled position never runs past the track's end.
        positionMs: Math.round(tr && tr.durationMs > 0 ? Math.min(r.positionMs, tr.durationMs) : r.positionMs),
        playing: r.playing,
        at: r.at,
      };
    })
    .sort(
      (a, b) =>
        a.person.name.localeCompare(b.person.name) ||
        a.profile.name.localeCompare(b.profile.name) ||
        a.device.id.localeCompare(b.device.id),
    );
}

const pick = (a: { trackId: string | null; playing: boolean; at: string }) => ({
  trackId: a.trackId,
  title: null as string | null,
  artist: null as string | null,
  playing: a.playing,
  at: a.at,
});

/** A renderer is reported every 30 s: its position counts on while it plays. */
function fromCast(c: ReturnType<Rooms["casts"]>[number], t: number) {
  return {
    personId: c.startedBy.id,
    profile: { id: c.startedBy.profileId, name: c.startedBy.name },
    deviceId: c.controllerDeviceId,
    output: { kind: "renderer" as const, rendererId: c.rendererId, name: c.rendererName, room: c.room },
    trackId: c.trackId,
    title: c.title,
    artist: c.artist,
    playing: c.playing,
    at: c.at,
    positionMs: c.positionMs + (c.playing ? Math.max(0, t - c.atMs) : 0),
  };
}
