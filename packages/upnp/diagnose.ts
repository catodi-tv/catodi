// Device health (W6.3, M17h): what is wrong with one remembered renderer, told apart by standard replies only (the
// description fetch, AVTransport SOAP faults and transport state). No check names a brand (plan §3). Plus the
// Wake-on-LAN magic packet for the module's broadcast `sendUdp`.

import { describe } from "./discovery";
import { type Diagnose, type MagicPacket, UpnpError } from "./index";
import { soap } from "./soap";
import type { DeviceHealth, DeviceHealthState } from "./types.ts";

const codeOf = (e: unknown) => (e instanceof UpnpError ? e.code : "unreachable");
/** The device says no: HTTP 401/403 on its description or control. */
const forbidden = (code: string) => code === "http_401" || code === "http_403";
/** Nothing answers: switched off, asleep, or gone from this address. */
const silent = (code: string) => code === "timeout" || code === "unreachable";
/** Could not fetch or play the URL it was given: 714 illegal MIME type, 716 resource not found. */
const cannotFetch = (code: string) => code === "upnp_714" || code === "upnp_716";

const IDLE = ["STOPPED", "NO_MEDIA_PRESENT"];

export const diagnose: Diagnose = async (device, { fetch, testUrl, onWifi, signal }) => {
  const answer = (state: DeviceHealthState, code: string | null): DeviceHealth => ({
    deviceId: device.id,
    state,
    code: state === "ok" ? null : code,
    canWake: !!device.wakeMac && onWifi,
    checkedAt: Date.now(),
  });
  const off = (code: string) => answer(device.wakeMac ? "asleep" : "off", code);

  if (!onWifi) return answer("otherNetwork", "no_wifi");
  if (!device.location) return off("no_address");

  let avt: { controlUrl: string; serviceType: string } | undefined;
  try {
    // The remembered device, root or embedded (a speaker's renderer often has a UDN of its own). Another device at the
    // old address (addresses move when a router hands them out again) has none with that UDN: other_device.
    const d = await describe(device.location, { fetch, signal, udn: device.id });
    avt = d.services.find((s) => s.serviceType.includes(":service:AVTransport:"));
  } catch (e) {
    const code = codeOf(e);
    if (code === "other_device") return off(code);
    return answer(
      silent(code) ? (device.wakeMac ? "asleep" : "off") : forbidden(code) ? "refusesControl" : "unknown",
      code,
    );
  }
  // The type goes into a header: only a plain URN is sent.
  if (!avt || !/^[\w.:-]+$/.test(avt.serviceType)) return answer("refusesControl", "no_avtransport");

  const opts = { timeoutMs: 5000, signal };
  const transport = async () => {
    const r = await soap(fetch, avt, "GetTransportInfo", { InstanceID: 0 }, opts);
    return { state: r.CurrentTransportState ?? "", status: r.CurrentTransportStatus ?? "" };
  };
  let now: { state: string; status: string };
  try {
    now = await transport();
  } catch (e) {
    // It answered its description. Only a "no" (401/403, a UPnP fault) is control switched off; a silent or garbled
    // control is a device still waking up (its description often comes first) or busy.
    const code = codeOf(e);
    if (silent(code)) return off(code);
    return answer(forbidden(code) || code.startsWith("upnp_") ? "refusesControl" : "unknown", code);
  }
  if (now.status === "ERROR_OCCURRED" && IDLE.includes(now.state))
    return answer("cannotReachServer", "transport_error");
  // Never touch a device that plays (or is about to): its state is all we learn.
  if (!testUrl || !IDLE.includes(now.state)) return answer("ok", null);

  try {
    await soap(fetch, avt, "SetAVTransportURI", { InstanceID: 0, CurrentURI: testUrl, CurrentURIMetaData: "" }, opts);
    const after = await transport();
    return after.status === "ERROR_OCCURRED" ? answer("cannotReachServer", "transport_error") : answer("ok", null);
  } catch (e) {
    const code = codeOf(e);
    if (cannotFetch(code)) return answer("cannotReachServer", code);
    return answer(forbidden(code) ? "refusesControl" : "unknown", code);
  } finally {
    await soap(fetch, avt, "Stop", { InstanceID: 0 }, opts).catch(() => {});
  }
};

const MAC = /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/;

export const magicPacket: MagicPacket = (mac) => {
  const m = mac.trim().toLowerCase();
  if (!MAC.test(m)) throw new UpnpError("bad_request", "not a MAC address");
  const bytes = m.split(":").map((h) => Number.parseInt(h, 16));
  const packet = [...Array<number>(6).fill(0xff), ...Array.from({ length: 16 }, () => bytes).flat()];
  return btoa(String.fromCharCode(...packet));
};
