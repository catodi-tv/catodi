// GENA: SUBSCRIBE, renew and UNSUBSCRIBE over the injected `Fetch`. NOTIFY bodies arrive at the `EventSink` (the
// native module's listener); the renderer only uses them as a cue to read the state, so nothing here parses them
// beyond the LastChange transport state.
import { type Fetch, UpnpError } from "../index";
import { tag, timedFetch } from "../soap";

export type Subscription = { sid: string; timeoutS: number };

/** Subscribes `callbackUrl` (or renews `sid` when given). Throws `UpnpError`; 412 means the sid is gone. */
export async function subscribe(
  fetch: Fetch,
  eventSubUrl: string,
  opts: { callbackUrl: string; sid?: string; timeoutS?: number },
): Promise<Subscription> {
  const headers: Record<string, string> = { TIMEOUT: `Second-${opts.timeoutS ?? 1800}` };
  if (opts.sid) headers.SID = opts.sid;
  else Object.assign(headers, { CALLBACK: `<${opts.callbackUrl}>`, NT: "upnp:event" });
  const res = await timedFetch(fetch, eventSubUrl, { method: "SUBSCRIBE", headers }, 3000);
  if (res.status !== 200) throw new UpnpError(`http_${res.status}`, "SUBSCRIBE refused");
  const sid = res.headers.get("sid");
  if (!sid) throw new UpnpError("bad_reply", "no SID");
  const t = /Second-(\d+)/i.exec(res.headers.get("timeout") ?? "")?.[1];
  return { sid, timeoutS: t ? Math.max(30, Number(t)) : (opts.timeoutS ?? 1800) };
}

export async function unsubscribe(fetch: Fetch, eventSubUrl: string, sid: string): Promise<void> {
  await timedFetch(fetch, eventSubUrl, { method: "UNSUBSCRIBE", headers: { SID: sid } }, 3000);
}

/** The `TransportState` value of an AVTransport LastChange NOTIFY body, or null. */
export function lastChangeTransport(body: string): string | null {
  const last = tag(body, "LastChange");
  return last ? (/<TransportState\s+val="([^"]*)"/.exec(last)?.[1] ?? null) : null;
}
