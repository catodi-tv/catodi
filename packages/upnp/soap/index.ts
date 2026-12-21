// SOAP over the injected `Fetch`, plus the few XML helpers the package needs. UPnP replies are small and flat, so
// a tag regex is enough (as in spikes/cast); every value read is XML-unescaped once.
import { type Fetch, globalTimers, type Timers, UpnpError } from "../index";

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" };
export const xmlEscape = (s: string): string => s.replace(/[&<>"']/g, (c) => ESC[c] as string);
export const xmlUnescape = (s: string): string =>
  s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e: string) => {
    const k = e.toLowerCase();
    if (k[0] === "#") {
      const n = k[1] === "x" ? Number.parseInt(k.slice(2), 16) : Number(k.slice(1));
      // A renderer's broken entity (past U+10FFFF) stays as written instead of throwing.
      return n <= 0x10ffff ? String.fromCodePoint(n) : m;
    }
    return { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }[k] as string;
  });

/** Raw inner text of the first `<name>` (any namespace prefix), or null. `<name/>` is "". */
export function rawTag(xml: string, name: string): string | null {
  const m = new RegExp(`<(?:[\\w-]+:)?${name}(?:\\s[^>]*?)?(?:/>|>([\\s\\S]*?)</(?:[\\w-]+:)?${name}\\s*>)`).exec(xml);
  return m ? (m[1] ?? "") : null;
}
/** Unescaped text of the first `<name>`, or null. */
export const tag = (xml: string, name: string): string | null => {
  const raw = rawTag(xml, name);
  return raw === null ? null : xmlUnescape(raw.trim());
};
/** Every `<name>…</name>` block, raw. */
export const blocks = (xml: string, name: string): string[] =>
  [...xml.matchAll(new RegExp(`<(?:[\\w-]+:)?${name}[\\s>][\\s\\S]*?</(?:[\\w-]+:)?${name}>`, "g"))].map((m) => m[0]);
/** An attribute of the first `<name …>` start tag, unescaped. */
export function attr(xml: string, name: string, attribute: string): string | null {
  const start = new RegExp(`<(?:[\\w-]+:)?${name}\\s[^>]*>`).exec(xml)?.[0];
  const m = start && new RegExp(`\\s${attribute}="([^"]*)"`).exec(start);
  return m ? xmlUnescape(m[1] as string) : null;
}

/** Replies above this are refused (a renderer's SOAP answers are a few KiB). */
export const MAX_REPLY = 512 * 1024;

export type TextResponse = { status: number; headers: { get(name: string): string | null }; text: string };

/**
 * Fetch and read the body with one timeout and an optional outer signal: a device that sends its headers and then
 * trickles (or streams megabytes of) body cannot hang or flood the caller. Bodies above `maxBytes` are refused
 * while streaming. Network failures become `UpnpError`.
 */
export async function timedFetch(
  fetch: Fetch,
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: string },
  timeoutMs: number,
  signal?: AbortSignal,
  maxBytes = MAX_REPLY,
  timers: Timers = globalTimers,
): Promise<TextResponse> {
  const ctl = new AbortController();
  const timer = timers.setTimeout(() => ctl.abort(), timeoutMs);
  const onAbort = () => ctl.abort();
  signal?.addEventListener("abort", onAbort);
  if (signal?.aborted) ctl.abort();
  // Also races the read: an injected fetch may not stop a body read on abort.
  const aborted = new Promise<never>((_, reject) =>
    ctl.signal.addEventListener("abort", () => reject(new UpnpError("timeout"))),
  );
  try {
    const res = await Promise.race([fetch(url, { ...init, signal: ctl.signal, redirect: "manual" }), aborted]);
    // A device answers for itself: no redirect to another host (a fetch that follows anyway shows it in `url`).
    const landed = (res as { url?: string }).url;
    if ((res.status >= 300 && res.status < 400) || (landed && new URL(landed).origin !== new URL(url).origin))
      throw new UpnpError("bad_reply", "redirected");
    const text = await Promise.race([readBody(res, maxBytes), aborted]);
    return { status: res.status, headers: res.headers, text };
  } catch (e) {
    if (e instanceof UpnpError) throw e;
    throw new UpnpError(ctl.signal.aborted ? "timeout" : "unreachable", e instanceof Error ? e.message : undefined);
  } finally {
    timers.clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
    ctl.abort(); // drops a body left unread
  }
}

async function readBody(res: Awaited<ReturnType<Fetch>>, max: number): Promise<string> {
  const tooLarge = () => new UpnpError("bad_reply", "reply too large");
  if (Number(res.headers.get("content-length") ?? 0) > max) throw tooLarge();
  const body = (res as { body?: ReadableStream<Uint8Array> | null }).body;
  if (!body) {
    // A fetch without a stream (tests): the cap applies after the read.
    const text = await res.text();
    if (text.length > max) throw tooLarge();
    return text;
  }
  const reader = body.getReader();
  const dec = new TextDecoder();
  let text = "";
  let n = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return text + dec.decode();
      n += value.byteLength;
      if (n > max) throw tooLarge();
      text += dec.decode(value, { stream: true });
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}

export type SoapArgs = Record<string, string | number>;

/**
 * One SOAP action. Answers the out-arguments as unescaped strings. A UPnP fault throws `upnp_<errorCode>`, another
 * non-2xx `http_<status>`.
 */
export async function soap(
  fetch: Fetch,
  service: { controlUrl: string; serviceType: string },
  action: string,
  args: SoapArgs = {},
  opts: { timeoutMs?: number; signal?: AbortSignal; timers?: Timers } = {},
): Promise<Record<string, string>> {
  const inner = Object.entries(args)
    .map(([k, v]) => `<${k}>${xmlEscape(String(v))}</${k}>`)
    .join("");
  const body =
    '<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" ' +
    's:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body>' +
    `<u:${action} xmlns:u="${xmlEscape(service.serviceType)}">${inner}</u:${action}></s:Body></s:Envelope>`;
  const res = await timedFetch(
    fetch,
    service.controlUrl,
    {
      method: "POST",
      headers: { "Content-Type": 'text/xml; charset="utf-8"', SOAPACTION: `"${service.serviceType}#${action}"` },
      body,
    },
    opts.timeoutMs ?? 5000,
    opts.signal,
    MAX_REPLY,
    opts.timers,
  );
  const { text } = res;
  if (res.status < 200 || res.status > 299) {
    const code = tag(text, "errorCode");
    throw new UpnpError(
      code && /^\d+$/.test(code) ? `upnp_${code}` : `http_${res.status}`,
      tag(text, "errorDescription") ?? `${action} failed`,
    );
  }
  const reply = rawTag(text, `${action}Response`);
  if (reply === null) throw new UpnpError("bad_reply", `no ${action}Response`);
  const out: Record<string, string> = {};
  for (const m of reply.matchAll(/<([\w-]+)(?:\s[^>]*)?(?:\/>|>([\s\S]*?)<\/\1\s*>)/g)) {
    out[m[1] as string] = xmlUnescape((m[2] ?? "").trim());
  }
  return out;
}

/** "H:MM:SS[.mmm]" → ms; null for "NOT_IMPLEMENTED", "" and anything else. */
export function parseTime(s: string | null | undefined): number | null {
  const m = /^(\d+):([0-5]?\d):([0-5]?\d)(?:\.(\d{1,3}))?$/.exec(s?.trim() ?? "");
  if (!m) return null;
  return (
    ((Number(m[1]) * 60 + Number(m[2])) * 60 + Number(m[3])) * 1000 + Number((m[4] ?? "0").padEnd(3, "0").slice(0, 3))
  );
}

/** ms → "H:MM:SS" (whole seconds; what Seek REL_TIME and DIDL accept everywhere). */
export function formatTime(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const p = (n: number) => String(n).padStart(2, "0");
  return `${Math.floor(s / 3600)}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}`;
}
