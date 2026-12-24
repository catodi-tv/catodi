// The web clients on the server's own origin, so the setup link from the log, invite and recovery links and the
// approval page open on the address the household already has (principle 1): the app's web export at `/`, with
// index.html for the paths it routes itself (and nothing else: a missing file or an API path falls through to the
// API's 404), and tv-web at `/tv/`, where its own-origin discovery finds the server. Expo's hashed files are cached
// for good; everything else (index.html, tv-web's fixed names) is revalidated on every load, so an update shows at
// once. The export's precompressed `.br`/`.gz` go out when the client takes them (APP-53). A folder that is not there
// (a server built without the clients) serves nothing.
import { existsSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";

/** The app's routes (apps/app/app); `/link` is the server's own page (core/identity). web.test.ts keeps it in sync. */
export const APP_ROUTES =
  /^\/(|setup|gallery|join|recover|connect|profiles|sign-in|search|approve-tv|(approve|browse|title|person|play|remote|g)\/[^/]+|downloads(\/play)?|(lists|collections|discover)(\/[^/]+)?|oauth\/consent|(settings|admin|requests)(\/.*)?)$/;
/** Expo's export names these after their content hash. */
const HASHED = /^\/(_expo|assets)\//;
const FOREVER = "public, max-age=31536000, immutable";
/** On every page: no framing (the approval page has an Approve button), no sniffing, no referrer. */
const HEADERS = {
  "x-frame-options": "DENY",
  "content-security-policy": "frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

/**
 * The precompressed variants the client takes, best first: br, then gzip (an explicit `q=0` or an absent `*` refuses
 * one). tools/precompress.ts writes them next to the export's files.
 */
export function encodings(accept: string | null): [string, string][] {
  const q = new Map<string, number>();
  for (const part of (accept ?? "").toLowerCase().split(",")) {
    const [name = "", ...params] = part.split(";").map((p) => p.trim());
    const qv = params.find((p) => p.startsWith("q="));
    if (name) q.set(name, qv ? Number(qv.slice(2)) : 1);
  }
  const ok = (e: string) => (q.get(e) ?? q.get("*") ?? 0) > 0;
  return (
    [
      ["br", ".br"],
      ["gzip", ".gz"],
    ] as [string, string][]
  ).filter(([e]) => ok(e));
}

/** A file with its precompressed variant when the client takes one (never for a range request), else as is. */
function send(req: Request, path: string, cache = "no-cache") {
  const headers = { ...HEADERS, "cache-control": cache, vary: "accept-encoding" };
  if (!req.headers.has("range"))
    for (const [enc, ext] of encodings(req.headers.get("accept-encoding")))
      if (existsSync(path + ext))
        return new Response(Bun.file(path + ext), {
          headers: { ...headers, "content-encoding": enc, "content-type": Bun.file(path).type },
        });
  return new Response(Bun.file(path), { headers });
}

/** The first folder that exists: next to the bundle in the image, else the workspace build. */
export const firstDir = (...dirs: string[]) => dirs.find((d) => existsSync(join(d, "index.html")));

/** A response for a client page or file, or undefined when the API (or nobody) should answer. */
export function webFiles(dirs: { app?: string; tv?: string }) {
  const file = (dir: string, rel: string) => {
    const path = resolve(dir, `.${rel}`);
    if (path !== dir && !path.startsWith(dir + sep)) return undefined;
    return existsSync(path) && statSync(path).isFile() ? path : undefined;
  };

  return (req: Request): Response | undefined => {
    if (req.method !== "GET" && req.method !== "HEAD") return undefined;
    const { pathname } = new URL(req.url);
    if (pathname === "/tv")
      return dirs.tv ? new Response(null, { status: 301, headers: { location: "/tv/" } }) : undefined;
    if (pathname.startsWith("/tv/")) {
      const hit = dirs.tv && file(dirs.tv, pathname === "/tv/" ? "/index.html" : pathname.slice(3));
      return hit ? send(req, hit) : undefined;
    }
    if (!dirs.app) return undefined;
    if (APP_ROUTES.test(pathname)) return send(req, join(dirs.app, "index.html"));
    const hit = file(dirs.app, pathname);
    return hit ? send(req, hit, HASHED.test(pathname) ? FOREVER : undefined) : undefined;
  };
}

/**
 * A browser opening an address nobody answers gets the app with status 404, so the app's own not-found screen shows
 * instead of the API's JSON problem (ADMIN-25). API paths and every other client keep the JSON 404.
 */
export function appNotFound(dir: string | undefined) {
  return (req: Request, res: Response): Response => {
    const { pathname } = new URL(req.url);
    const page =
      dir &&
      res.status === 404 &&
      (req.method === "GET" || req.method === "HEAD") &&
      req.headers.get("accept")?.includes("text/html") &&
      res.headers.get("content-type")?.includes("problem+json") &&
      !/^\/(api|mcp|tv)(\/|$)/.test(pathname);
    if (!page) return res;
    const html = send(req, join(dir, "index.html"));
    return new Response(html.body, { status: 404, headers: html.headers });
  };
}
