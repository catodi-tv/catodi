// RenderingControl: volume and mute on the Master channel. The app wires them up in wave 6 (W6.1, src/volume/).
import type { Fetch, ServiceInfo } from "../index";
import { soap } from "../soap";

const I = { InstanceID: 0, Channel: "Master" };

export async function getVolume(fetch: Fetch, rc: ServiceInfo): Promise<number> {
  return Number((await soap(fetch, rc, "GetVolume", I)).CurrentVolume ?? 0);
}
export async function setVolume(fetch: Fetch, rc: ServiceInfo, volume: number): Promise<void> {
  await soap(fetch, rc, "SetVolume", { ...I, DesiredVolume: Math.round(Math.min(100, Math.max(0, volume))) });
}
export async function getMute(fetch: Fetch, rc: ServiceInfo): Promise<boolean> {
  return (await soap(fetch, rc, "GetMute", I)).CurrentMute === "1";
}
export async function setMute(fetch: Fetch, rc: ServiceInfo, muted: boolean): Promise<void> {
  await soap(fetch, rc, "SetMute", { ...I, DesiredMute: muted ? 1 : 0 });
}
