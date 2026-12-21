// Neither server belongs in a search index (owner, 5 Dec 2026): both main.ts answer /robots.txt with "keep out" and
// mark every response (API, web app, share pages, media) noindex. The public sites (sites/*) stay indexable.

/** `/robots.txt` shutting every crawler out, or undefined for any other path. */
export function robotsTxt(req: Request): Response | undefined {
  if (new URL(req.url).pathname !== "/robots.txt") return undefined;
  return new Response("User-agent: *\nDisallow: /\n", { headers: { "content-type": "text/plain; charset=utf-8" } });
}

/** The response with `X-Robots-Tag: noindex, nofollow`; a copy when its headers are immutable (a fetched response). */
export function noIndex(res: Response): Response {
  try {
    res.headers.set("x-robots-tag", "noindex, nofollow");
    return res;
  } catch {
    const copy = new Response(res.body, res);
    copy.headers.set("x-robots-tag", "noindex, nofollow");
    return copy;
  }
}
