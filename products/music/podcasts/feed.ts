// A small RSS 2.0 reader for podcast feeds (channel, items with an audio enclosure, the iTunes tags podcasts use).
// ponytail: regex over the XML, no parser dependency; Atom podcast feeds are "not_a_feed" until someone has one.

export type FeedEpisode = {
  guid: string;
  title: string;
  description: string | null;
  publishedAt: number | null;
  durationMs: number | null;
  explicit: boolean;
  enclosureUrl: string;
  enclosureType: string | null;
};
export type Feed = {
  title: string;
  author: string | null;
  description: string | null;
  imageUrl: string | null;
  explicit: boolean;
  episodes: FeedEpisode[];
};

/** Most episodes kept from one feed (newest first); some feeds carry thousands. */
export const MAX_EPISODES = 500;
const MAX_TEXT = 4000;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1));
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : "";
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** Text of an element: CDATA kept as is, entities decoded, tags removed (descriptions are HTML), trimmed. */
function text(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  const cdata = /^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/.exec(raw);
  const s = cdata ? (cdata[1] as string) : decode(raw);
  const plain = decode(s.replace(/<[^>]{0,2000}>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
  return plain ? plain.slice(0, MAX_TEXT) : null;
}

const esc = (name: string) => name.replace(":", "\\:");
// Every scan below is linear: a tag is at most MAX_TAG long and a closing tag is searched once from its opening
// tag, so a hostile feed (thousands of unclosed tags) cannot make the parse quadratic and stall the event loop.
const MAX_TAG = 2000;
/** Where the first `<name …>` opening tag is, and where its content starts. */
function open(xml: string, name: string): { at: number; start: number } | null {
  const m = new RegExp(`<${esc(name)}(?:\\s[^>]{0,${MAX_TAG}})?>`, "i").exec(xml);
  return m ? { at: m.index, start: m.index + m[0].length } : null;
}
/** Where `</name>` first appears at or after `from`, or -1. */
const close = (xml: string, name: string, from: number) => {
  const i = xml.slice(from).search(new RegExp(`</${esc(name)}>`, "i"));
  return i < 0 ? -1 : from + i;
};
/** The inner text of the first `<name>` element (not a longer name with the same start). */
function inner(xml: string, name: string): string | undefined {
  const o = open(xml, name);
  const end = o ? close(xml, name, o.start) : -1;
  return o && end >= 0 ? xml.slice(o.start, end) : undefined;
}
/** An attribute of the first `<name …>` tag. */
function attr(xml: string, name: string, key: string): string | null {
  const tag = new RegExp(`<${esc(name)}\\s[^>]{0,${MAX_TAG}}>`, "i").exec(xml)?.[0];
  const m = tag && new RegExp(`\\s${key}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i").exec(tag);
  return m ? decode((m[2] ?? m[3]) as string).trim() : null;
}

/** "1:02:03", "62:03", "3723" → ms. */
export function parseDuration(s: string | null): number | null {
  if (!s) return null;
  const parts = s.trim().split(":").map(Number);
  if (parts.length === 0 || parts.length > 3 || parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  const secs = parts.reduce((acc, n) => acc * 60 + n, 0);
  return secs > 0 ? Math.round(secs * 1000) : null;
}

const yes = (s: string | null) => s !== null && /^(yes|true|explicit)$/i.test(s.trim());

/** null when `xml` is not an RSS feed with a channel. Items without an http(s) enclosure are left out. */
export function parseFeed(xml: string): Feed | null {
  // Doctypes are refused outright: no entity tricks, and a podcast feed never needs one.
  if (/<!DOCTYPE/i.test(xml) || !/<rss[\s>]/i.test(xml)) return null;
  const channel = inner(xml, "channel");
  if (channel === undefined) return null;
  const top = channel.split(/<item[\s>]/i)[0] as string;
  // The channel's <image> has a <title> of its own.
  const img = open(top, "image");
  const imgEnd = img ? close(top, "image", img.start) : -1;
  const head = img && imgEnd >= 0 ? top.slice(0, img.at) + top.slice(imgEnd + "</image>".length) : top;
  const title = text(inner(head, "title"));
  if (!title) return null;
  const episodes: FeedEpisode[] = [];
  for (const piece of channel.split(/<item(?=[\s>])/i).slice(1)) {
    const gt = piece.indexOf(">");
    const end = close(piece, "item", gt + 1);
    if (gt < 0 || gt > MAX_TAG || end < 0) continue;
    const item = piece.slice(gt + 1, end);
    const url = attr(item, "enclosure", "url");
    if (!url || !/^https?:\/\//i.test(url)) continue;
    const date = text(inner(item, "pubDate"));
    const at = date ? Date.parse(date) : Number.NaN;
    episodes.push({
      guid: (text(inner(item, "guid")) ?? url).slice(0, 500),
      title: text(inner(item, "title")) ?? text(inner(item, "itunes:title")) ?? url,
      description: text(inner(item, "itunes:summary")) ?? text(inner(item, "description")),
      publishedAt: Number.isFinite(at) && at > 0 ? at : null,
      durationMs: parseDuration(text(inner(item, "itunes:duration"))),
      explicit: yes(text(inner(item, "itunes:explicit"))),
      enclosureUrl: url,
      enclosureType: attr(item, "enclosure", "type"),
    });
  }
  episodes.sort((a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0));
  return {
    title,
    author: text(inner(head, "itunes:author")) ?? text(inner(head, "managingEditor")),
    description: text(inner(head, "itunes:summary")) ?? text(inner(head, "description")),
    imageUrl: attr(head, "itunes:image", "href") ?? text(inner(inner(top, "image") ?? "", "url")),
    explicit: yes(text(inner(head, "itunes:explicit"))),
    episodes: episodes.slice(0, MAX_EPISODES),
  };
}
