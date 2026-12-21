// music.rooms sessions with fakes and an injected clock: a phone playing itself, a phone casting to a renderer (one
// session, output the renderer, position counted on), a cast whose device is not the active one, the person filter
// (ID or name), the position never past the track's end, an episode of unknown length, and a revoked device.
import { expect, test } from "bun:test";
import { musicSessions, type SessionsDeps } from "./sessions.ts";

const T0 = Date.parse("2026-11-30T20:00:00Z");
const ANN = "us_01kav9ft00b9d5mpjtb9d5mpja";
const BOB = "us_01kav9ft00b9d5mpjtb9d5mpjb";
const PHONE = "dv_01kav9ft00b9d5mpjtb9d5mpp1";
const LAPTOP = "dv_01kav9ft00b9d5mpjtb9d5mpp2";
const BOBS = "dv_01kav9ft00b9d5mpjtb9d5mpb1";
const TRACK = (n: string) => `tr_${n.repeat(16)}`;

type Active = Awaited<ReturnType<SessionsDeps["active"]>>[number];
type Cast = ReturnType<SessionsDeps["casts"]>[number];

function deps(active: Active[], casts: Cast[], now = T0, gone: string[] = []): SessionsDeps {
  const devices = {
    [ANN]: [
      { id: PHONE, name: "Ann's phone", platform: "android" as const },
      { id: LAPTOP, name: "Ann's laptop", platform: "web" as const },
    ],
    [BOB]: [{ id: BOBS, name: "Bob's phone", platform: "ios" as const }],
  };
  return {
    active: async () => active,
    casts: () => casts,
    personName: async (id) => ({ [ANN]: "Ann", [BOB]: "Bob" })[id],
    devices: async (id) => (devices[id as keyof typeof devices] ?? []).filter((d) => !gone.includes(d.id)),
    tracks: async (ids) => ids.map((id) => ({ id, title: `Song ${id.at(-1)}`, artist: "Band", durationMs: 200_000 })),
    now: () => now,
  };
}
const profileOf = (personId: string) => ({ id: `pr_${personId.slice(3)}`, name: personId === ANN ? "Ann" : "Bob" });
const active = (personId: string, deviceId: string, over: Partial<Active> = {}): Active => ({
  personId,
  profile: profileOf(personId),
  deviceId,
  trackId: TRACK("a"),
  positionMs: 30_000,
  playing: true,
  at: new Date(T0).toISOString(),
  ...over,
});
const cast = (personId: string, deviceId: string, over: Partial<Cast> = {}): Cast => ({
  rendererId: "kitchen-sonos",
  rendererName: "Kitchen",
  room: "Kitchen",
  startedBy: { id: personId, profileId: profileOf(personId).id, name: profileOf(personId).name },
  controllerDeviceId: deviceId,
  trackId: TRACK("b"),
  title: "Song b",
  artist: "Band",
  playing: true,
  at: new Date(T0).toISOString(),
  atMs: T0,
  positionMs: 60_000,
  ...over,
});

test("a phone playing itself is a session with its device as the output", async () => {
  const [s, ...rest] = await musicSessions(deps([active(ANN, PHONE)], []));
  expect(rest).toEqual([]);
  expect(s).toEqual({
    person: { id: ANN, name: "Ann" },
    profile: profileOf(ANN),
    device: { id: PHONE, name: "Ann's phone", platform: "android" },
    output: { kind: "device", rendererId: null, name: "Ann's phone", room: null },
    trackId: TRACK("a"),
    title: "Song a",
    artist: "Band",
    durationMs: 200_000,
    positionMs: 30_000,
    playing: true,
    at: new Date(T0).toISOString(),
  });
});

test("a phone casting is one session: the renderer is the output, its position counts on while it plays", async () => {
  const items = await musicSessions(deps([active(ANN, PHONE, { playing: false })], [cast(ANN, PHONE)], T0 + 20_000));
  expect(items.length).toBe(1);
  expect(items[0]?.output).toEqual({ kind: "renderer", rendererId: "kitchen-sonos", name: "Kitchen", room: "Kitchen" });
  expect([items[0]?.trackId, items[0]?.playing, items[0]?.positionMs]).toEqual([TRACK("b"), true, 80_000]);
  const paused = await musicSessions(deps([], [cast(ANN, PHONE, { playing: false })], T0 + 20_000));
  expect(paused[0]?.positionMs).toBe(60_000);
});

test("a cast from a device that is not the active one is a session of its own; sorted by name", async () => {
  const items = await musicSessions(deps([active(BOB, BOBS), active(ANN, LAPTOP)], [cast(ANN, PHONE)]));
  expect(items.map((s) => [s.person.name, s.device.id, s.output.kind])).toEqual([
    ["Ann", PHONE, "renderer"],
    ["Ann", LAPTOP, "device"],
    ["Bob", BOBS, "device"],
  ]);
});

test("two profiles of one person are two sessions, each naming its profile; the filter takes a profile too", async () => {
  const kid = { id: "pr_kid", name: "Kid" };
  const d = deps(
    [active(ANN, LAPTOP), active(ANN, PHONE, { profile: kid })],
    [cast(ANN, PHONE, { startedBy: { id: ANN, profileId: kid.id, name: kid.name } })],
  );
  const all = await musicSessions(d);
  expect(all.map((s) => [s.profile.name, s.device.id, s.output.kind])).toEqual([
    ["Ann", LAPTOP, "device"],
    ["Kid", PHONE, "renderer"],
  ]);
  expect((await musicSessions(d, "kid")).map((s) => s.device.id)).toEqual([PHONE]);
  expect((await musicSessions(d, "pr_kid")).map((s) => s.device.id)).toEqual([PHONE]);
});

test("the person filter takes an ID or a name, in any case", async () => {
  const d = deps([active(BOB, BOBS), active(ANN, LAPTOP)], []);
  expect((await musicSessions(d, BOB)).map((s) => s.person.id)).toEqual([BOB]);
  expect((await musicSessions(d, " ann ")).map((s) => s.person.id)).toEqual([ANN]);
  expect(await musicSessions(d, "carl")).toEqual([]);
});

test("the position never runs past the track's end; a revoked device has no name", async () => {
  const [s] = await musicSessions(deps([], [cast(ANN, PHONE, { positionMs: 190_000 })], T0 + 60_000, [PHONE]));
  expect(s?.positionMs).toBe(200_000);
  expect(s?.device).toEqual({ id: PHONE, name: null, platform: null });
});

test("an episode of unknown length has no duration and its position runs on", async () => {
  const d = deps([], [cast(ANN, PHONE, { positionMs: 190_000 })], T0 + 60_000);
  d.tracks = async (ids) => ids.map((id) => ({ id, title: "Episode", artist: null, durationMs: 0 }));
  const [s] = await musicSessions(d);
  expect(s?.durationMs).toBeNull();
  expect(s?.positionMs).toBe(250_000);
});
