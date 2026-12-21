// Speakers in the settings (board PhoneRooms, DeskSettings): what a speaker's state says in plain words, and "Check
// again". The server only knows what a phone last reported; a phone on the speaker's network checks for real
// (packages/upnp `diagnose`, standard calls only) and reports. Pure over its inputs, so the words are tested.
import type { playback } from "@catodi/contract/music";
import type { Key } from "@catodi/i18n";
import { type DeviceHealth, diagnose } from "@catodi/upnp";

type DeviceHealthState = DeviceHealth["state"];

import type { z } from "zod";
import type { Lan } from "./cast.ts";
import type { Renderer } from "./rooms.ts";

type Reason = NonNullable<Renderer["reason"]>;
export type Report = z.input<typeof playback.RendererReport>;

/** The one state both the server's reason and a fresh check map onto. */
const FROM_REASON: Record<Reason, DeviceHealthState> = {
  offline: "off",
  refused: "refusesControl",
  cannotReachServer: "cannotReachServer",
  otherNetwork: "otherNetwork",
  unknown: "unknown",
};
/** What a fresh check tells the server (it keeps the reason, not the state). */
const TO_REASON: Record<DeviceHealthState, Reason | null> = {
  ok: null,
  off: "offline",
  asleep: "offline",
  refusesControl: "refused",
  cannotReachServer: "cannotReachServer",
  otherNetwork: "otherNetwork",
  unknown: "unknown",
};

/** Each state: what it means in words, what to do about it. */
const WORDS: Record<DeviceHealthState, Key> = {
  ok: "musicSpeakerOk",
  off: "musicSpeakerOff",
  asleep: "musicSpeakerAsleep",
  refusesControl: "musicSpeakerRefuses",
  cannotReachServer: "musicSpeakerNoServer",
  otherNetwork: "musicSpeakerOtherNetwork",
  unknown: "musicSpeakerUnknown",
};

/** The line under a speaker: from the last check on this device, else from what a phone reported. */
export function speakerStatus(r: Renderer, checked?: DeviceHealthState): { key: Key; canWake: boolean } {
  let state = checked ?? (r.reachable ? "ok" : FROM_REASON[r.reason ?? "unknown"]);
  // A speaker that is off but can be woken is "asleep": the line says so and the button shows.
  if (state === "off" && r.wakeMac) state = "asleep";
  return { key: WORDS[state], canWake: state === "asleep" || (state === "off" && !!r.wakeMac) };
}

/**
 * Check again: every speaker this device can reach on its own network is asked for real and the answer goes to the
 * server; the others keep what a phone reported (a browser cannot reach the LAN). Returns the fresh states.
 */
export async function checkAgain(
  speakers: readonly Renderer[],
  deps: {
    lanOf(id: string): Lan | undefined;
    report(id: string, body: Report): Promise<unknown>;
    onWifi?: boolean;
  },
): Promise<Map<string, DeviceHealthState>> {
  const out = new Map<string, DeviceHealthState>();
  await Promise.all(
    speakers.map(async (r) => {
      const lan = deps.lanOf(r.id);
      if (!lan) return;
      const h = await diagnose(
        { id: r.id, location: lan.description.location, wakeMac: r.wakeMac },
        { fetch: lan.fetch, onWifi: deps.onWifi ?? true },
      );
      out.set(r.id, h.state);
      await deps.report(r.id, {
        friendlyName: lan.description.friendlyName,
        model: r.model,
        reachable: h.state === "ok",
        reason: TO_REASON[h.state],
        capabilities: r.capabilities,
      });
    }),
  );
  return out;
}
