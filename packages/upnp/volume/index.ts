// Volume and mute of one renderer (W6.1, M17b): standard RenderingControl only (InstanceID 0, Channel Master,
// 0-100), on any device that has it. Every set answers what the device reports afterwards, so sliders snap to it.

import type { CreateVolume, ServiceInfo } from "../index";
import { getMute, getVolume, setMute, setVolume } from "../rendering";
import { VOLUME_STEP } from "../types.ts";

/**
 * The plain RenderingControl service. Exact match: some devices list other services whose type merely contains the
 * word (a group volume next to it) and answer them differently.
 */
const isRenderingControl = (s: ServiceInfo) =>
  /^urn:schemas-upnp-org:service:RenderingControl:\d+$/.test(s.serviceType);

/** 0-100 whole numbers whatever the device answered ("", "abc", 140). */
const clamp = (v: number) => (Number.isFinite(v) ? Math.round(Math.min(100, Math.max(0, v))) : 0);

export const createVolume: CreateVolume = (description, { fetch }) => {
  const rc = description.services.find(isRenderingControl);
  if (!rc) return null;
  const read = async () => {
    const volume = clamp(await getVolume(fetch, rc));
    // Mute is optional in the standard: a device without it is simply never muted.
    const muted = await getMute(fetch, rc).catch(() => false);
    return { volume, muted };
  };
  return {
    read,
    async set(volume) {
      await setVolume(fetch, rc, clamp(volume));
      return read();
    },
    async step(direction) {
      // From what the device has now, not from what the app last saw: a press never moves it by more than one step.
      const now = clamp(await getVolume(fetch, rc));
      await setVolume(fetch, rc, clamp(now + direction * VOLUME_STEP));
      return read();
    },
    setMuted: (muted) => setMute(fetch, rc, muted),
  };
};
