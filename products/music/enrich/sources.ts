// The other outside services of enrichment (W3.1): Wikipedia for the biography, Wikidata and Wikimedia Commons for the
// artist's photo, AcoustID for files without a MusicBrainz id. Each has its own line and is only called
// from the enrichment job, which checks the admin switch. Addresses that come out of MusicBrainz data are only
// followed to the hosts named here.
import { arr, type ExternalLink, mbidOf, obj, str } from "./match.ts";
import { createLine, fetchJson, type HttpOptions, type Miss, type Outcome, realClock } from "./musicbrainz.ts";

/** `enabled` is the admin switch, asked inside each line's turn: switched off while waiting, nothing leaves. */
type SourceOptions = HttpOptions & { userAgent: () => string; enabled: () => boolean };

// ------------------------------------------------------------------------------------------------ Wikipedia

export type Bio = { text: string; language: string; source: string; url: string };
/** ponytail: one biography per artist, in English; per-language rows if the family asks for German or Italian. */
const BIO_LANGUAGE = "en";
const MAX_BIO_CHARS = 4000;

export function createWikipedia(opts: SourceOptions) {
  const line = createLine(1000, opts.clock ?? realClock);
  const get = (url: string, signal?: AbortSignal) =>
    line(
      async (): Promise<Outcome> =>
        opts.enabled()
          ? fetchJson(
              url,
              { headers: { "User-Agent": opts.userAgent(), Accept: "application/json" } },
              { ...opts, signal },
            )
          : { error: "off" },
    );

  /** The artist's Wikidata item (from its Wikidata link), or null without one. */
  async function wikidata(links: ExternalLink[], signal?: AbortSignal): Promise<Record<string, unknown> | Miss | null> {
    for (const l of links) {
      const u = new URL(l.url);
      const item = /^\/wiki\/(Q\d+)$/.exec(u.pathname)?.[1];
      if (l.kind !== "wikidata" || u.hostname !== "www.wikidata.org" || !item) continue;
      const res = await get(`https://www.wikidata.org/wiki/Special:EntityData/${item}.json`, signal);
      if (res.error) return res.error === "not_found" ? null : res.error;
      return obj(obj(obj(res.data).entities)[item]);
    }
    return null;
  }

  /** The English article's title: from a Wikipedia link, else through the Wikidata item's sitelinks. */
  async function title(links: ExternalLink[], item: Item): Promise<string | Miss | null> {
    for (const l of links) {
      const u = new URL(l.url);
      if (l.kind === "wikipedia" && u.hostname === `${BIO_LANGUAGE}.wikipedia.org` && u.pathname.startsWith("/wiki/"))
        return decodeURIComponent(u.pathname.slice("/wiki/".length));
    }
    const entity = await item();
    if (entity === null || isMiss(entity)) return entity;
    return str(obj(obj(entity.sitelinks)[`${BIO_LANGUAGE}wiki`]).title);
  }

  /** The lead of the artist's article as plain text; null when there is none, a `Miss` when it could not be asked. */
  async function bio(links: ExternalLink[], item: Item, signal?: AbortSignal): Promise<Bio | Miss | null> {
    const page = await title(links, item);
    if (page === null || isMiss(page)) return page;
    const host = `https://${BIO_LANGUAGE}.wikipedia.org`;
    const res = await get(`${host}/api/rest_v1/page/summary/${encodeURIComponent(page.replaceAll(" ", "_"))}`, signal);
    if (res.error) return res.error === "not_found" ? null : res.error;
    const o = obj(res.data);
    const text = str(o.extract);
    if (!text || o.type === "disambiguation") return null;
    return {
      text: text.slice(0, MAX_BIO_CHARS),
      language: BIO_LANGUAGE,
      source: "wikipedia",
      url: `${host}/wiki/${encodeURIComponent(page.replaceAll(" ", "_"))}`,
    };
  }

  /**
   * The artist's photo: Wikidata's image (P18) on Wikimedia Commons, resized by Commons, with its author, licence and
   * description page from `imageinfo`. Null when the item has no image; a `Miss` when it could not be asked.
   */
  async function photo(item: Item, signal?: AbortSignal): Promise<Photo | Miss | null> {
    const entity = await item();
    if (entity === null || isMiss(entity)) return entity;
    const file = str(obj(obj(obj(arr(obj(entity.claims).P18)[0]).mainsnak).datavalue).value);
    if (!file) return null;
    const api = new URL("https://commons.wikimedia.org/w/api.php");
    for (const [k, v] of Object.entries({
      action: "query",
      format: "json",
      formatversion: "2",
      prop: "imageinfo",
      iiprop: "url|extmetadata",
      iiurlwidth: String(PHOTO_WIDTH),
      iiextmetadatafilter: "Artist|LicenseShortName",
      titles: `File:${file}`,
    }))
      api.searchParams.set(k, v);
    const res = await get(api.href, signal);
    if (res.error) return res.error === "not_found" ? null : res.error;
    const info = commonsInfo(res.data);
    if (!info) return null;
    const image = await line(
      async (): Promise<{ data: Uint8Array } | { error: Miss }> =>
        opts.enabled()
          ? fetchBytes(info.imageUrl, { headers: { "User-Agent": opts.userAgent() } }, { ...opts, signal })
          : { error: "off" },
    );
    if ("error" in image) return image.error === "not_found" ? null : image.error;
    return { image: image.data, author: info.author, license: info.license, url: info.url };
  }

  return {
    /** The biography and the photo, asking Wikidata once for both. */
    async artist(links: ExternalLink[], withPhoto: boolean, signal?: AbortSignal) {
      let entity: Promise<Record<string, unknown> | Miss | null> | undefined;
      const item: Item = () => {
        entity ??= wikidata(links, signal);
        return entity;
      };
      return { bio: await bio(links, item, signal), photo: withPhoto ? await photo(item, signal) : ("off" as const) };
    },
  };
}

type Item = () => Promise<Record<string, unknown> | Miss | null>;

/** Commons' thumbnail width: one of its standard sizes, which it keeps ready (others are made, and limited, on demand). */
const PHOTO_WIDTH = 960;
const MAX_PHOTO_BYTES = 5_000_000;
const MAX_CREDIT_CHARS = 200;

export type Photo = { image: Uint8Array; author: string | null; license: string | null; url: string };

/** Markup out, entities decoded, spaces folded: Commons' `Artist` is HTML ("<a href=…>Name</a>"). */
export function plainText(html: string): string {
  const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) =>
      e[0] === "#"
        ? String.fromCodePoint(Number(e[1] === "x" || e[1] === "X" ? `0${e.slice(1)}` : e.slice(1)) || 32)
        : (named[e.toLowerCase()] ?? m),
    )
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_CREDIT_CHARS);
}

/**
 * The thumbnail address and credit of Commons' `imageinfo` answer. Only Commons' own hosts are followed: the image on
 * thumb.wikimedia.org (where Commons hands out thumbnails since 2025) or upload.wikimedia.org (an original smaller than
 * the width), the credit link on commons.wikimedia.org.
 */
export function commonsInfo(data: unknown) {
  const page = obj(arr(obj(obj(data).query).pages)[0]);
  const ii = obj(arr(page.imageinfo)[0]);
  const imageUrl = str(ii.thumburl) ?? str(ii.url);
  const url = str(ii.descriptionurl);
  const on = (u: string | null, ...hosts: string[]) =>
    !!u && URL.canParse(u) && new URL(u).protocol === "https:" && hosts.includes(new URL(u).hostname);
  if (!on(imageUrl, "thumb.wikimedia.org", "upload.wikimedia.org") || !on(url, "commons.wikimedia.org")) return null;
  const meta = obj(ii.extmetadata);
  const text = (k: string) => {
    const v = str(obj(meta[k]).value);
    return v ? plainText(v) || null : null;
  };
  return {
    imageUrl: imageUrl as string,
    url: url as string,
    author: text("Artist"),
    license: text("LicenseShortName"),
  };
}

/** GET a file with a timeout and a size cap, as `fetchJson` does for JSON (same misses). */
export async function fetchBytes(
  url: string,
  init: RequestInit,
  opts: HttpOptions & { signal?: AbortSignal },
): Promise<{ data: Uint8Array } | { error: Miss }> {
  const timeout = AbortSignal.timeout(opts.timeoutMs ?? 10_000);
  try {
    const res = await (opts.fetch ?? fetch)(url, {
      ...init,
      signal: opts.signal ? AbortSignal.any([timeout, opts.signal]) : timeout,
    });
    if (res.status === 404 || res.status === 400) return { error: "not_found" };
    if (res.status === 429 || res.status === 503) return { error: "rate_limited" };
    if (!res.ok || !res.body) return { error: "unreachable" };
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of res.body) {
      size += chunk.length;
      // Far too big for a 960-pixel thumbnail: not an image we want.
      if (size > MAX_PHOTO_BYTES) return { error: "not_found" };
      chunks.push(chunk);
    }
    return size ? { data: new Uint8Array(Buffer.concat(chunks)) } : { error: "not_found" };
  } catch {
    return { error: "unreachable" };
  }
}

const MISSES = new Set<unknown>(["off", "not_found", "unreachable", "rate_limited"]);
export const isMiss = (v: unknown): v is Miss => MISSES.has(v);

// ------------------------------------------------------------------------------------------------ AcoustID

export type Fingerprint = { duration: number; fingerprint: string };
const FPCALC_TIMEOUT_MS = 60_000;
/** AcoustID allows three calls a second; we stay well below. */
const ACOUSTID_INTERVAL_MS = 500;
const MIN_ACOUSTID_SCORE = 0.9;

/** Chromaprint fingerprint of the first two minutes of a file (read-only), or null when `fpcalc` cannot read it. */
export async function fingerprint(path: string, fpcalc: string[], signal?: AbortSignal): Promise<Fingerprint | null> {
  try {
    const proc = Bun.spawn([...fpcalc, "-json", "-length", "120", path], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
    });
    const kill = () => proc.kill();
    signal?.addEventListener("abort", kill);
    const timer = setTimeout(kill, FPCALC_TIMEOUT_MS);
    try {
      const [out] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
      if (proc.exitCode !== 0) return null;
      const o = obj(JSON.parse(out));
      const fp = str(o.fingerprint);
      const duration = Math.round(Number(o.duration));
      return fp && duration > 0 ? { duration, fingerprint: fp } : null;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", kill);
    }
  } catch {
    // No fpcalc on this machine, or an answer that is not JSON.
    return null;
  }
}

export function createAcoustId(opts: HttpOptions & { baseUrl?: string; key: () => string | undefined }) {
  const line = createLine(ACOUSTID_INTERVAL_MS, opts.clock ?? realClock);
  const base = (opts.baseUrl ?? "https://api.acoustid.org").replace(/\/+$/, "");
  return {
    /**
     * The MusicBrainz recording of a fingerprint: `data` is its id, or null when AcoustID does not know the audio.
     * "not_found" means AcoustID refused THIS request (HTTP 400 or status "error": a fingerprint it rejects, or a
     * bad key): the caller fails the item and goes on. Only 429, 5xx and the network say the service is away.
     * `key` gives nothing when AcoustID is switched off; it is asked inside the line's turn.
     * ponytail: the first recording of the best result; one fingerprint can belong to several recordings (album and
     * single version) and nothing here tells them apart.
     */
    async recording(fp: Fingerprint, signal?: AbortSignal): Promise<Outcome> {
      const res = await line(async (): Promise<Outcome> => {
        const key = opts.key();
        if (!key) return { error: "off" };
        // The key goes into the body, never into a URL, so it cannot end up in anyone's log.
        const body = new URLSearchParams({
          client: key,
          meta: "recordingids",
          duration: String(fp.duration),
          fingerprint: fp.fingerprint,
        });
        return fetchJson(`${base}/v2/lookup`, { method: "POST", body }, { ...opts, signal });
      });
      if (res.error) return res;
      if (obj(res.data).status !== "ok") return { error: "not_found" };
      const [best] = arr(obj(res.data).results).sort((a, b) => Number(obj(b).score) - Number(obj(a).score));
      if (!best || !(Number(obj(best).score) >= MIN_ACOUSTID_SCORE)) return { data: null };
      return { data: mbidOf(obj(arr(obj(best).recordings)[0]).id) };
    },
  };
}
