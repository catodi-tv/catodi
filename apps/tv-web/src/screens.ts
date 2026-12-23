// tv-web reads the library only through the screen routes (architecture §13): home, browse and title, each one
// call. A tiny cache keeps the last body per path with its ETag, so Back paints at once from memory and the
// revalidation costs a 304. Written in ES2019 on purpose (no `?.`, no `??`): Bun bundles it for Chromium 79.
import { refused, type S } from "./api.ts";

/** What one GET answered: 304 has no body. */
export type Got = { status: number; etag: string | null; body?: unknown };
export type Get = (path: string, etag?: string) => Promise<Got>;

/** Screens kept; the oldest goes first: home, a browse page or two, and the titles Home's stage filled (W8b.3). */
export const KEEP = 48;

export function screenCache(get: Get, keep = KEEP) {
  const kept = new Map<string, { etag: string | null; body: unknown }>();
  const cache = {
    /** The last body of `path`, if any: paint it while `load` revalidates. */
    peek<T>(path: string): T | undefined {
      const hit = kept.get(path);
      return hit ? (hit.body as T) : undefined;
    },
    /** The current body of `path`; `changed` is false when the server answered 304 to the kept ETag. */
    load<T>(path: string): Promise<{ body: T; changed: boolean }> {
      const hit = kept.get(path);
      return get(path, hit ? hit.etag || undefined : undefined).then((r) => {
        if (r.status === 304 && hit) return { body: hit.body as T, changed: false };
        kept.delete(path); // re-insert: Map order is age order
        kept.set(path, { etag: r.etag, body: r.body });
        if (kept.size > keep) kept.delete(kept.keys().next().value as string);
        return { body: r.body as T, changed: true };
      });
    },
    /** Reads every kept screen of `path` again (any query), after a change they show, such as My list. */
    reload(path: string): Promise<unknown> {
      const again: Promise<unknown>[] = [];
      kept.forEach((_, p) => {
        if (p === path || p.indexOf(`${path}?`) === 0) again.push(cache.load(p).catch(() => undefined));
      });
      return Promise.all(again);
    },
  };
  return cache;
}

export type Screens = ReturnType<typeof screenCache>;

/** A screen read that has not answered after this long fails as `timeout` (the apps' `TIMEOUT_MS`, packages/account). */
export const TIMEOUT_MS = 20_000;

/** Rejects with the `timeout` code after `ms` (status 0, so it tries again on its own); the late answer goes unheard. */
export function timed<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Object.assign(new Error("timeout"), { status: 0, code: "timeout" })), ms);
    p.then(resolve, reject).then(() => clearTimeout(timer));
  });
}

/** The GET for `screenCache` over fetch, with the session as a bearer token. Rejects like `call` does. */
export function fetchGet(base: string, token: string, ms = TIMEOUT_MS): Get {
  return (path, etag) => {
    const headers: Record<string, string> = { authorization: `Bearer ${token}` };
    if (etag) headers["if-none-match"] = etag;
    // no-store: the cache above owns revalidation, the browser's must not answer 304s for it. A server that never
    // answers would leave the skeleton up for good: after `ms` the screen says so instead (and tries again).
    return timed(fetch(base + path, { headers, cache: "no-store" }), ms).then((r) => {
      if (r.status === 304 || r.ok)
        return (r.status === 304 ? Promise.resolve(undefined) : r.json()).then((body) => ({
          status: r.status,
          etag: r.headers.get("etag"),
          body,
        }));
      return refused(r);
    });
  };
}

/** `?lang=de,it` for the selected chips; absent means the profile's own selection. */
export function query(params: Record<string, string | number | undefined>): string {
  const parts: string[] = [];
  for (const k of Object.keys(params)) {
    const v = params[k];
    if (v !== undefined && v !== "") parts.push(`${k}=${encodeURIComponent(String(v))}`);
  }
  return parts.length ? `?${parts.join("&")}` : "";
}

export const homePath = (lang?: string) => `/api/v1/screens/home${query({ lang })}`;
export const browsePath = (p: { kind: S["TitleKind"]; lang?: string; genre?: string; cursor?: string }) =>
  `/api/v1/screens/browse${query(p)}`;
/** "Gerade beliebt" (Home's trending row): the new screen's trending tab. */
export const trendingPath = "/api/v1/screens/new?tab=trending";
export const titlePath = (ti: string, season?: number) => `/api/v1/screens/title/${ti}${query({ season })}`;

/** Every episode of a season: the title screen carries only the first ones of a long season. */
export const episodesPath = (ti: string, season: number) => `/api/v1/titles/${ti}/seasons/${season}/items`;

// My list and collections (W4.9) are plain list routes, read through the same cache.
export const listsPath = "/api/v1/me/lists";
export const entriesPath = (ls: string) => `/api/v1/me/lists/${ls}/entries?limit=200`;
export const collectionsPath = "/api/v1/collections?limit=200";
export const collectionPath = (co: string) => `/api/v1/collections/${co}`;
export const watchlistPath = (ref: string) => `/api/v1/me/watchlist/${ref}`;

/** Art URLs are server paths (`/s/{token}/img/…`); the packaged app runs from file://, so they need the server. */
export const art = (base: string, img: S["Image"] | null) =>
  img ? (img.url[0] === "/" ? base + img.url : img.url) : "";

/** Toggles one chip; all on or all off both mean "no filter" and go back to every chip on. */
export function toggleChip(chips: S["Chips"], selected: string[], lang: string): string[] {
  const on = selected.indexOf(lang) >= 0 ? selected.filter((l) => l !== lang) : selected.concat(lang);
  return on.length === 0 ? chips.langs.slice() : chips.langs.filter((l) => on.indexOf(l) >= 0);
}

/** The waits before a read that failed tries again on its own: soon at first, then every 30 s. */
export const RETRY_S = [3, 6, 12, 30];
/**
 * Whether a failed read tries again on its own: when the server did not answer (no status: offline, Wi-Fi gone,
 * server restarting) or answered 5xx. A refusal (4xx) stays until the person presses Try again.
 */
export const retriesItself = (e: unknown) => {
  const status = e ? (e as { status?: number }).status : 0;
  return !status || status >= 500;
};
/** The wait in ms before the `n`th try on its own (0 first). */
export const retryWait = (n: number) => (RETRY_S[Math.min(n, RETRY_S.length - 1)] as number) * 1000;
