// The server's event stream (core/kernel/events, `GET /api/v1/events`): one connection for the whole app, opened while
// something listens. Events are thin (type, subject, data); screens refetch. The web uses an EventSource with the
// cookie; React Native has none, so the apps read the same stream over XHR (its `responseText` grows as the server
// writes, framing in sse.ts) with the session as `Authorization: Bearer`, and reconnect with a growing pause.
import { useEffect, useRef } from "react";
import { authHeaders, isWeb, serverBase } from "./server.ts";
import { useSession } from "./session.tsx";
import { parseSse } from "./sse.ts";

export type Event = { type: string; subject: string; data: unknown };
type Listener = { types: readonly string[]; fn: (e: Event) => void };
type Source = { addEventListener(type: string, fn: (m: { data: string }) => void): void; close(): void };

const listeners = new Set<Listener>();
let source: Source | null = null;
const bound = new Set<string>();

/** A long response's text stays in memory: past this the stream is opened afresh (from the last event id). */
const MAX_TEXT = 1_000_000;

/**
 * Silence past this (two of the server's 25 s keep-alives) and the stream is opened afresh: a connection the network
 * left half-open (Wi-Fi roaming, a server gone while the phone never heard the close) otherwise waits forever.
 */
const STALE_MS = 60_000;

/**
 * The apps' stand-in for EventSource. The URL is read at every open: a stream started while the saved server was
 * still being read (a library page shows at once on launch) would otherwise ask "/api/v1/events" for good.
 */
export function xhrSource(url: () => string, staleMs = STALE_MS): Source {
  const fns = new Map<string, Set<(m: { data: string }) => void>>();
  let xhr: XMLHttpRequest | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stale: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  let last: string | null = null;
  let wait = 1000;
  const open = () => {
    if (closed) return;
    const x = new XMLHttpRequest();
    xhr = x;
    let seen = 0;
    let rest = "";
    const watch = () => {
      clearTimeout(stale);
      stale = setTimeout(() => x.abort(), staleMs);
    };
    watch();
    x.open("GET", last ? `${url()}?lastEventId=${encodeURIComponent(last)}` : url());
    x.setRequestHeader("accept", "text/event-stream");
    for (const [k, v] of Object.entries(authHeaders())) x.setRequestHeader(k, v);
    // Set before send: React Native then hands the text over as it arrives, not only at the end.
    x.onprogress = () => {
      watch();
      const text = x.responseText;
      const r = parseSse(rest + text.slice(seen));
      seen = text.length;
      rest = r.rest;
      if (x.status === 200) wait = 1000;
      for (const e of r.events) {
        if (e.id) last = e.id;
        for (const fn of fns.get(e.event) ?? []) fn({ data: e.data });
      }
      if (seen > MAX_TEXT) x.abort();
    };
    x.onloadend = () => {
      if (closed || xhr !== x) return;
      clearTimeout(stale);
      timer = setTimeout(open, wait);
      wait = Math.min(wait * 2, 30_000);
    };
    x.send();
  };
  open();
  return {
    addEventListener(type, fn) {
      const set = fns.get(type) ?? new Set();
      fns.set(type, set);
      set.add(fn);
    },
    close() {
      closed = true;
      clearTimeout(timer);
      clearTimeout(stale);
      xhr?.abort();
    },
  };
}

/**
 * The web's EventSource, reopened when it gives up: a non-200 answer to its own reconnect (a 502 while the server
 * redeploys) closes it for good, so it starts afresh from the last event id, with the same growing pause.
 * Closed while the page is hidden away (`pagehide`) and reopened when it comes back from the back/forward cache: a
 * cached page kept its stream's connection, and five page loads in one tab filled the browser's six per server, so
 * every later request waited (an approve click hung on the approval page).
 */
export function webSource(url: string): Source {
  const fns = new Map<string, Set<(m: { data: string }) => void>>();
  let es: EventSource | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  let last = "";
  let wait = 1000;
  const listen = (e: EventSource, type: string) =>
    e.addEventListener(type, (m) => {
      if (m.lastEventId) last = m.lastEventId;
      for (const fn of fns.get(type) ?? []) fn(m);
    });
  const open = () => {
    if (closed) return;
    const e = new EventSource(last ? `${url}?lastEventId=${encodeURIComponent(last)}` : url, { withCredentials: true });
    es = e;
    for (const type of fns.keys()) listen(e, type);
    e.onopen = () => {
      wait = 1000;
    };
    e.onerror = () => {
      if (closed || es !== e || e.readyState !== 2) return;
      e.close();
      timer = setTimeout(open, wait);
      wait = Math.min(wait * 2, 30_000);
    };
  };
  const hide = () => {
    clearTimeout(timer);
    es?.close();
    es = null;
  };
  const show = (e: { persisted?: boolean }) => {
    if (e.persisted && !es) open();
  };
  addEventListener("pagehide", hide);
  addEventListener("pageshow", show);
  open();
  return {
    addEventListener(type, fn) {
      let set = fns.get(type);
      if (!set) {
        set = new Set();
        fns.set(type, set);
        if (es) listen(es, type);
      }
      set.add(fn);
    },
    close() {
      closed = true;
      removeEventListener("pagehide", hide);
      removeEventListener("pageshow", show);
      hide();
    },
  };
}

function bind(type: string) {
  if (!source || bound.has(type)) return;
  bound.add(type);
  source.addEventListener(type, (m) => {
    let e: Event;
    try {
      // The type is the event's name: `reset` (the stream lost its place) carries no body of its own.
      e = { ...(JSON.parse(m.data) as Event), type };
    } catch {
      return;
    }
    for (const l of listeners) if (l.types.includes(type)) l.fn(e);
  });
}

/**
 * Calls `fn` for every event of `types` while mounted (and `on`) and someone is signed in: the stream answers anyone
 * else 401, over and over (the setup and sign-in pages sit in the same shell as the rest).
 */
export function useEvents(types: readonly string[], fn: (e: Event) => void, on = true) {
  const open = !!useSession().me && on;
  const latest = useRef(fn);
  latest.current = fn;
  const key = types.join(",");
  useEffect(() => {
    if (!open || (isWeb && typeof EventSource === "undefined")) return;
    const l: Listener = { types: key.split(","), fn: (e) => latest.current(e) };
    listeners.add(l);
    if (!source) {
      bound.clear();
      // No topics: rooms and take-over events go to everyone or to the person, and are few.
      const url = () => `${serverBase()}/api/v1/events`;
      source = isWeb ? webSource(url()) : xhrSource(url);
    }
    for (const t of l.types) bind(t);
    return () => {
      listeners.delete(l);
      if (listeners.size === 0) {
        source?.close();
        source = null;
      }
    };
  }, [key, open]);
}
