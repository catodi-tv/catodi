// A fake podcast host for the podcast tests: the server must never fetch real feeds in a test. It serves
// one RSS feed, made-up MP3 episodes (silent MPEG frames, no real audio), a cover, and the awkward cases the fetch
// rules are tested against: redirects, a body that is too large, a server that never answers, a page that is no
// feed. Every URL in the feed uses `base`, so tests can point it at a public test address (203.0.113.x) that their
// resolver maps here. Nothing here is a real feed or a real credential.

/** One silent MPEG-1 Layer III frame: 128 kbit/s, 44.1 kHz, 417 bytes (about 26 ms). */
const FRAME = (() => {
  const f = new Uint8Array(417);
  f.set([0xff, 0xfb, 0x90, 0x64]);
  return f;
})();
/** An MP3 of about `seconds` of silence. */
export function silentMp3(seconds: number): Uint8Array {
  const frames = Math.max(1, Math.round((seconds * 44100) / 1152));
  const out = new Uint8Array(frames * FRAME.length);
  for (let i = 0; i < frames; i++) out.set(FRAME, i * FRAME.length);
  return out;
}

/** The smallest bytes that pass as a JPEG (magic number), padded. */
export const COVER = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...new Array(60).fill(0)]);

export type FakeFeedOptions = {
  /** Origin written into the feed's URLs, e.g. "http://feed.test". */
  base: string;
  title?: string;
  /** Episodes 1..n, newest (n) first; episode k is k seconds long. */
  episodes?: number;
  explicit?: number[];
};

export function createFakeFeed(opts: FakeFeedOptions) {
  const state = {
    /** Can be set after start, once the port is known. */
    base: opts.base,
    episodes: opts.episodes ?? 3,
    title: opts.title ?? "The Fake Hour",
    etag: "v1",
    /** `<itunes:explicit>yes` on the channel: the feed as a whole. */
    explicit: false,
    /** Episodes answer after this long (a download still running). */
    enclosureDelayMs: 0,
    calls: [] as string[],
  };
  const item = (k: number) => `
    <item>
      <title><![CDATA[Episode ${k} & friends]]></title>
      <guid isPermaLink="false">ep-${k}</guid>
      <pubDate>${new Date(Date.UTC(2026, 0, k)).toUTCString()}</pubDate>
      <itunes:duration>0:0${k}</itunes:duration>
      <itunes:explicit>${opts.explicit?.includes(k) ? "yes" : "no"}</itunes:explicit>
      <description>&lt;p&gt;Notes for episode ${k}&lt;/p&gt;</description>
      <enclosure url="${state.base}/ep/${k}.mp3" length="0" type="audio/mpeg"/>
    </item>`;
  const feed = () => `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">
  <channel>
    <title>${state.title}</title>
    <itunes:author>Fake Host</itunes:author>${state.explicit ? "\n    <itunes:explicit>yes</itunes:explicit>" : ""}
    <description>A podcast that does not exist.</description>
    <itunes:image href="${state.base}/cover.jpg"/>
    ${Array.from({ length: state.episodes }, (_, i) => item(state.episodes - i)).join("")}
  </channel>
</rss>`;

  function handle(req: Request): Response | Promise<Response> {
    const url = new URL(req.url);
    state.calls.push(url.pathname);
    const p = url.pathname;
    if (p === "/feed.xml") {
      if (req.headers.get("if-none-match") === state.etag) return new Response(null, { status: 304 });
      return new Response(feed(), { headers: { "content-type": "application/rss+xml", etag: state.etag } });
    }
    const ep = /^\/ep\/(\d+)\.mp3$/.exec(p);
    if (ep)
      return Bun.sleep(state.enclosureDelayMs).then(
        () => new Response(silentMp3(Number(ep[1])), { headers: { "content-type": "audio/mpeg" } }),
      );
    if (p === "/cover.jpg") return new Response(COVER, { headers: { "content-type": "image/jpeg" } });
    // ?to=<url>: one redirect there.
    if (p === "/redirect")
      return new Response(null, { status: 302, headers: { location: url.searchParams.get("to") ?? "/" } });
    // Redirects for ever.
    if (p === "/loop") return new Response(null, { status: 302, headers: { location: "/loop" } });
    // No length, just keeps sending 64 kB chunks until the client leaves.
    // ?status= and ?to= as an error page or a redirect with such a body.
    if (p === "/big-stream")
      return new Response(
        new ReadableStream({
          pull(c) {
            c.enqueue(new Uint8Array(64 * 1024));
          },
        }),
        {
          status: Number(url.searchParams.get("status") ?? 200),
          headers: { location: url.searchParams.get("to") ?? "/" },
        },
      );
    if (p === "/slow") return new Promise<Response>(() => {});
    if (p === "/page.html")
      return new Response("<html><body>hello</body></html>", { headers: { "content-type": "text/html" } });
    if (p === "/not-audio.mp3") return new Response("this is not audio at all".repeat(100));
    return new Response("not found", { status: 404 });
  }

  return { state, handle, feed };
}

/** Starts the fake on 127.0.0.1; `stop()` when done. */
export function serveFakeFeed(opts: FakeFeedOptions & { port?: number }) {
  const fake = createFakeFeed(opts);
  const server = Bun.serve({ hostname: "127.0.0.1", port: opts.port ?? 0, fetch: fake.handle });
  return { ...fake, port: server.port as number, stop: () => server.stop(true) };
}
