// The demo server's TMDB: the real API (real titles, overviews, cast), but only public-domain images. A demo film's
// posters and backdrops become our own files (sources.ts, fetched into <dir>/art), logos and cast photos go, and
// every other TMDB image answers 404, so no screenshot can show TMDB's (often modern, copyrighted) artwork.
import { join } from "node:path";
import { FILMS, SERIES } from "./sources.ts";

const PREFIX = "catodidemo-";
const art = (slug: string, kind: "poster" | "backdrop") => `/${PREFIX}${slug}-${kind}.jpg`;

/** The library's own art by TMDB path: a film or a series. */
const SLUGS = new Map<string, string>([
  ...FILMS.map((f) => [`/3/movie/${f.tmdb}`, f.slug] as const),
  ...SERIES.map((s) => [`/3/tv/${s.tmdb}`, s.slug] as const),
]);

/** Rewrites one TMDB API JSON body (a movie or series with `append_to_response`, or a person): no photos, our art. */
// biome-ignore lint/suspicious/noExplicitAny: TMDB payloads, read only as far as rewritten
export function rewriteMovie(path: string, body: any) {
  const slug = SLUGS.get(path);
  if (!body || typeof body !== "object") return body;
  if ("profile_path" in body) body.profile_path = null; // a person
  for (const c of [
    ...(body.credits?.cast ?? []),
    ...(body.credits?.crew ?? []),
    ...(body.aggregate_credits?.cast ?? []),
  ])
    c.profile_path = null;
  if (!slug) return body;
  const one = (file_path: string, width: number, height: number) => [
    { file_path, width, height, iso_639_1: null, vote_average: 10 },
  ];
  body.poster_path = art(slug, "poster");
  body.backdrop_path = art(slug, "backdrop");
  body.images = {
    posters: one(art(slug, "poster"), 1000, 1500),
    backdrops: one(art(slug, "backdrop"), 1920, 1080),
    logos: [],
  };
  return body;
}

/** A fetch for the server process: TMDB's API rewritten, its images from <dir>/art, everything else unchanged. */
export function demoFetch(dir: string, real: typeof fetch): typeof fetch {
  return Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(String(input), init);
    const url = new URL(req.url);
    if (url.hostname === "image.tmdb.org") {
      const name = url.pathname.split("/").pop() ?? "";
      const file = Bun.file(join(dir, "art", name.slice(PREFIX.length)));
      return name.startsWith(PREFIX) && (await file.exists())
        ? new Response(file, { headers: { "content-type": "image/jpeg" } })
        : new Response("not a demo image", { status: 404 });
    }
    const res = await real(req);
    if (url.hostname !== "api.themoviedb.org" || !res.ok || !/^\/3\/(movie|tv|person)\//.test(url.pathname)) return res;
    return Response.json(rewriteMovie(url.pathname, await res.json()));
  }, real) as typeof fetch;
}
