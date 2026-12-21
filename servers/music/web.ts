// The Music app's web export on the server's own origin (principle 1: the household opens Music at its own address,
// and the setup link, invites and the approval page open there too): index.html for the paths the app routes itself
// (nothing else: a missing file or an API path falls through to the API's 404), Expo's hashed files cached for good,
// everything else revalidated, precompressed `.br`/`.gz` when the client takes them (APP-53). A server built without
// the app serves nothing.
// ponytail: a sibling of servers/catodi/web.ts (servers may not import each other); move both into one core helper
// when a third server needs it (INFRA-5 in docs/handoff.md).
import { existsSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";

/** The app's routes (apps/music/app); web.test.ts keeps it in sync with the screens. */
export const APP_ROUTES =
  /^\/(|library|search|playing|queue|rooms|requests|downloads|charts|wrapped|playlists|podcasts|liked|history|sign-in|connect|setup|join|recover|approve-tv|oauth\/consent|approve\/[^/]+|(settings|admin)(\/.*)?|(album|artist|mix|playlist|podcast|credits|genre|g)\/[^/]+)$/;
const HASHED = /^\/(_expo|assets)\//;
const FOREVER = "public, max-age=31536000, immutable";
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

/** The first folder with an index.html: next to the bundle in the image, else the workspace build. */
export const firstDir = (...dirs: string[]) => dirs.find((d) => existsSync(join(d, "index.html")));

/** A response for an app page or file, or undefined when the API (or nobody) should answer. */
export function webFiles(dir: string | undefined) {
  return (req: Request): Response | undefined => {
    if (!dir || (req.method !== "GET" && req.method !== "HEAD")) return undefined;
    const { pathname } = new URL(req.url);
    if (APP_ROUTES.test(pathname)) return send(req, join(dir, "index.html"));
    const path = resolve(dir, `.${pathname}`);
    if (!path.startsWith(dir + sep) || !existsSync(path) || !statSync(path).isFile()) return undefined;
    return send(req, path, HASHED.test(pathname) ? FOREVER : undefined);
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
