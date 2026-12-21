// The scenarios of cast-real.ts (see there): staging's real cast URLs as the Test account (the host firewall keeps
// the LAN from reaching this PC, so the speaker fetches from staging like it does for the apps), safety around the
// run, the steps.
import { resolve } from "node:path";
import { createVolume, soap } from "@catodi/upnp";
import type { Track } from "../src/api.ts";
import type { CastStream } from "../src/rooms.ts";
import { readRaw, speakerAt } from "./cast-real.ts";

export const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 23), ...a);

type Api = (path: string, init?: { method?: string; body?: unknown }) => Promise<Response>;
type Staging = {
  readAccount: (file: string) => unknown;
  withSignIn: <T>(a: unknown, device: { name: string }, fn: (api: Api) => Promise<T>) => Promise<T>;
};

/** Staging as the Test account, signed in by tools/e2e/staging.ts (which signs the device out after the run). */
export function staging(api: Api) {
  const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const r = await api(path, { method, body });
    if (!r.ok) throw new Error(`${method} ${path}: ${r.status}`);
    return (await r.json()) as T;
  };
  return {
    tracks: (album: string) => call<{ tracks: Track[] }>("GET", `/api/v1/albums/${album}`).then((a) => a.tracks),
    stream: (input: unknown) => call<CastStream>("POST", "/api/v1/music/cast-streams", input),
  };
}

export async function runAll(ip: string, volume: number, only: string[] | null) {
  const lan = await speakerAt(ip);
  const before = await readRaw(lan.description);
  log("speaker", lan.description.friendlyName, before.state, "volume", before.volume);
  if (before.state === "PLAYING" || before.state === "TRANSITIONING" || before.state === "PAUSED_PLAYBACK") {
    log("REFUSED: the speaker is in use (", before.state, "); try later");
    return;
  }
  const vol = createVolume(lan.description, { fetch: lan.fetch });
  // A dynamic import keeps tools/ out of the app's typecheck (as apps/app/e2e/consent.ts does).
  const { readAccount, withSignIn } = (await import(
    resolve(import.meta.dir, "../../../tools/e2e/staging.ts")
  )) as Staging;
  const env = process.env.MUSIC_ENV ?? resolve(import.meta.dir, "../../../.local/music-test.env");
  await withSignIn(readAccount(env), { name: "cast-real" }, (signedIn) =>
    scenariosOn(lan, vol, before, volume, only, staging(signedIn)),
  );
}

async function scenariosOn(
  lan: Awaited<ReturnType<typeof speakerAt>>,
  vol: ReturnType<typeof createVolume>,
  before: Awaited<ReturnType<typeof readRaw>>,
  volume: number,
  only: string[] | null,
  api: ReturnType<typeof staging>,
) {
  const tracks = (await api.tracks("al_kvgaj7tun4bzasyx")).slice(0, 5);
  try {
    await vol?.set(volume);
    const { scenarios } = await import("./cast-real-scenarios.ts");
    for (const [name, fn] of Object.entries(scenarios)) {
      if (only && !only.includes(name)) continue;
      log(`=== ${name}`);
      try {
        await fn({ lan, api, tracks });
        log(`=== ${name}: ok`);
      } catch (e) {
        log(`=== ${name}: FAILED`, (e as Error).message);
      }
      const av = lan.description.services.find((s) => s.serviceType.includes("AVTransport"));
      if (av) await soap(lan.fetch, av, "Stop", { InstanceID: 0 }).catch(() => {});
    }
  } finally {
    await vol?.set(before.volume).catch(() => {});
    log("restored", await readRaw(lan.description));
  }
}

export type Ctx = { lan: Awaited<ReturnType<typeof speakerAt>>; api: ReturnType<typeof staging>; tracks: Track[] };
