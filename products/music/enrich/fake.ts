// Test-only: a fake MusicBrainz, Wikidata, Wikipedia, Cover Art Archive and AcoustID behind one `fetch`, and a clock
// that only moves when someone sleeps. Never imported by the server. The data matches the fixture library
// (tools/fixtures) plus what the tests add to it.
import { norm, VARIOUS_MBID } from "../scan/names.ts";
import type { Clock } from "./musicbrainz.ts";

export const MB = "https://mb.test";
export const CAA = "https://caa.test";
export const ACOUSTID = "https://acoustid.test";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const IDS = {
  ada: id(1),
  volt: id(2),
  longRoom: id(10),
  hiRes: id(11),
  highCurrent: id(12),
  notOwned: id(13),
  nightDrive: id(14),
  highCurrentRelease: id(20),
  recording: id(30),
  /** A song on "Early Rooms" (wave 6: a chart row the library lacks is requested by its recording). */
  chartRecording: id(31),
};

const credit = (mbid: string, name: string) => [{ name, artist: { id: mbid, name } }];
const groups = [
  {
    id: IDS.longRoom,
    title: "The Long Room",
    "primary-type": "Album",
    "first-release-date": "2022-03-04",
    tracks: 4,
    genres: [
      { name: "drone", count: 1 },
      { name: "ambient", count: 3 },
      { name: "dark ambient", count: 4 },
    ],
    artist: IDS.ada,
    "artist-credit": credit(IDS.ada, "Ada Vale"),
  },
  {
    id: IDS.hiRes,
    title: "Hi-Res Sessions",
    "primary-type": "EP",
    "secondary-types": ["Live"],
    "first-release-date": "2024",
    artist: IDS.ada,
    "artist-credit": credit(IDS.ada, "Ada Vale"),
  },
  {
    id: IDS.notOwned,
    title: "Early Rooms",
    "primary-type": "Album",
    "first-release-date": "2015-01-01",
    artist: IDS.ada,
    "artist-credit": credit(IDS.ada, "Ada Vale"),
  },
  {
    id: IDS.highCurrent,
    title: "High Current",
    "primary-type": "Album",
    "first-release-date": "2019-05-01",
    artist: IDS.volt,
    "artist-credit": credit(IDS.volt, "Volt/Amp"),
  },
  {
    id: IDS.nightDrive,
    title: "Night Drive, Volume 1",
    "primary-type": "Album",
    "secondary-types": ["Compilation"],
    "first-release-date": "2020-06-01",
    tracks: 12,
    artist: VARIOUS_MBID,
    "artist-credit": credit(VARIOUS_MBID, "Various Artists"),
  },
];
const artists = [
  {
    id: IDS.ada,
    name: "Ada Vale",
    type: "Person",
    "life-span": { begin: "1990-02-03", end: null },
    area: { name: "Norway" },
    genres: [{ name: "hip-hop", count: 2 }],
    relations: [
      { type: "wikidata", url: { resource: "https://www.wikidata.org/wiki/Q4242" } },
      { type: "official homepage", url: { resource: "https://adavale.example/" } },
      { type: "official homepage", url: { resource: "javascript:alert(1)" } },
      { type: "social network", ended: true, url: { resource: "https://old.example/ada" } },
    ],
  },
  { id: IDS.volt, name: "Volt/Amp", type: "Group", "life-span": { begin: "2010" }, relations: [] },
];
const releases: Record<string, unknown> = {
  [IDS.highCurrentRelease]: {
    id: IDS.highCurrentRelease,
    title: "High Current",
    date: "2019-05-01",
    disambiguation: "",
    "label-info": [{ label: { name: "Static Records" } }],
    "artist-credit": credit(IDS.volt, "Volt/Amp"),
    "release-group": groups[3],
  },
};

/** The bytes the fake Commons serves as Ada Vale's photo (the test only checks they land on disk). */
export const PHOTO = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);

/** Commons' `imageinfo` answer for Ada Vale's P18 file, in the shape the real API gives (formatversion 2). */
export const COMMONS_ADA = {
  batchcomplete: true,
  query: {
    normalized: [{ fromencoded: false, from: "File:Ada Vale 2023.jpg", to: "File:Ada Vale 2023.jpg" }],
    pages: [
      {
        ns: 6,
        title: "File:Ada Vale 2023.jpg",
        imagerepository: "local",
        imageinfo: [
          {
            thumburl:
              "https://thumb.wikimedia.org/wikipedia/commons/thumb/a/ab/Ada_Vale_2023.jpg/960px-Ada_Vale_2023.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail",
            thumbwidth: 960,
            thumbheight: 1280,
            url: "https://upload.wikimedia.org/wikipedia/commons/a/ab/Ada_Vale_2023.jpg",
            descriptionurl: "https://commons.wikimedia.org/wiki/File:Ada_Vale_2023.jpg",
            descriptionshorturl: "https://commons.wikimedia.org/w/index.php?curid=4242",
            extmetadata: {
              Artist: {
                value:
                  '<a href="//commons.wikimedia.org/wiki/User:Jane_Roe" title="User:Jane Roe">Jane Roe</a> &amp; <span>Ola&#32;Nord</span>',
                source: "commons-desc-page",
              },
              LicenseShortName: { value: "CC BY-SA 4.0", source: "commons-desc-page", hidden: "" },
            },
          },
        ],
      },
    ],
  },
};

export function fakeClock(start = 1_800_000_000_000): Clock & { advance(ms: number): void } {
  let t = start;
  return {
    now: () => t,
    sleep: async (ms) => {
      t += Math.max(0, ms);
    },
    advance: (ms) => {
      t += ms;
    },
  };
}

export type Call = { url: string; at: number; userAgent: string | null; body: string };

/** The fake services. `fail` makes every call of a host answer with that status (0 = the network is unplugged). */
export function fakeServices(clock: Clock & { advance(ms: number): void }) {
  const calls: Call[] = [];
  const fail = new Map<string, number[]>();
  const retryAfter = new Map<string, number>();
  let unplugged = false;
  const json = (data: unknown, status = 200) => Response.json(data, { status });
  const phraseOf = (query: string, field: string) =>
    new RegExp(`${field}:"((?:[^"\\\\]|\\\\.)*)"`).exec(query)?.[1]?.replace(/\\(.)/g, "$1") ?? null;

  const fetchFake = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const headers = new Headers(init?.headers);
    calls.push({
      url: url.href,
      at: clock.now(),
      userAgent: headers.get("user-agent"),
      body: String(init?.body ?? ""),
    });
    clock.advance(40); // a call takes a moment
    const status = unplugged ? 0 : fail.get(url.origin)?.shift();
    if (status === 0) throw new TypeError("fetch failed");
    if (status) {
      const res = json({ error: "x" }, status);
      const after = retryAfter.get(url.origin);
      if (after) res.headers.set("retry-after", String(after));
      return res;
    }
    const q = url.searchParams;
    const [, , , kind, one] = url.pathname.split("/");

    if (url.origin === MB) {
      if (kind === "release" && one) return releases[one] ? json(releases[one]) : json({ error: "Not Found" }, 404);
      if (kind === "release") {
        const want = [...(q.get("query") ?? "").matchAll(/release:"([^"]*)"/g)].map((m) => norm(m[1] ?? ""));
        return json({
          releases: groups
            .filter((g) => want.some((w) => ` ${norm(g.title)} `.includes(` ${w} `)))
            .map((g) => ({
              id: g.id,
              title: g.title,
              date: g["first-release-date"],
              "track-count": g.tracks ?? 10,
              "artist-credit": g["artist-credit"],
              "release-group": g,
            })),
        });
      }
      if (kind === "artist" && one) {
        const a = artists.find((x) => x.id === one);
        return a ? json(a) : json({ error: "Not Found" }, 404);
      }
      if (kind === "artist") {
        const want = norm(phraseOf(q.get("query") ?? "", "artist") ?? "");
        return json({ artists: artists.filter((a) => norm(a.name) === want).map((a) => ({ ...a, score: 100 })) });
      }
      if (kind === "recording" && one === IDS.chartRecording)
        return json({
          id: one,
          title: "First Room",
          "artist-credit": credit(IDS.ada, "Ada Vale"),
          releases: [{ status: "Official", "release-group": groups[2] }],
        });
      if (kind === "release-group" && q.has("artist")) {
        const mine = groups.filter((g) => g.artist === q.get("artist"));
        const offset = Number(q.get("offset") ?? 0);
        return json({ "release-group-count": mine.length, "release-groups": mine.slice(offset, offset + 2) });
      }
      if (kind === "release-group" && one) {
        const g = groups.find((x) => x.id === one);
        return g ? json(g) : json({ error: "Not Found" }, 404);
      }
      if (kind === "release-group") {
        const query = q.get("query") ?? "";
        const phrase = phraseOf(query, "releasegroup");
        // Free text (the request search): every word is in the title or the artist's name.
        const words = query.replace(/\\(.)/g, "$1").split(/\s+/).map(norm).filter(Boolean);
        const hit = (g: (typeof groups)[number]) =>
          phrase !== null
            ? norm(g.title) === norm(phrase)
            : words.length > 0 &&
              words.every((w) => norm(`${g.title} ${g["artist-credit"][0]?.name ?? ""}`).includes(w));
        return json({ "release-groups": groups.filter(hit).map((g) => ({ ...g, score: 100 })) });
      }
    }
    if (url.href === "https://www.wikidata.org/wiki/Special:EntityData/Q4242.json")
      return json({
        entities: {
          Q4242: {
            sitelinks: { enwiki: { title: "Ada Vale" } },
            claims: { P18: [{ mainsnak: { datavalue: { value: "Ada Vale 2023.jpg", type: "string" } } }] },
          },
        },
      });
    if (url.origin === "https://commons.wikimedia.org" && url.searchParams.get("titles") === "File:Ada Vale 2023.jpg")
      return json(COMMONS_ADA);
    if (url.href === COMMONS_ADA.query.pages[0]?.imageinfo[0]?.thumburl)
      return new Response(PHOTO, { headers: { "content-type": "image/jpeg" } });
    if (url.href === "https://en.wikipedia.org/api/rest_v1/page/summary/Ada_Vale")
      return json({ type: "standard", extract: "Ada Vale is a made-up ambient musician." });
    if (url.origin === CAA)
      return url.pathname === `/release-group/${IDS.longRoom}/front-500`
        ? new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), { headers: { "content-type": "image/jpeg" } })
        : json({}, 404);
    if (url.origin === ACOUSTID)
      return json({ status: "ok", results: [{ score: 0.97, recordings: [{ id: IDS.recording }] }, { score: 0.2 }] });
    return json({ error: "Not Found" }, 404);
  };

  return {
    fetch: fetchFake as typeof fetch,
    calls,
    to: (origin: string) => calls.filter((c) => c.url.startsWith(origin)),
    /** Every call fails as with the network cable pulled. */
    unplug: (on = true) => {
      unplugged = on;
    },
    /** The next calls to `origin` answer with these statuses, one each (0 = no network). */
    failNext: (origin: string, ...statuses: number[]) => fail.set(origin, statuses),
    /** Failed answers of `origin` carry `Retry-After: seconds` (0 = none). */
    retryAfter: (origin: string, seconds: number) => retryAfter.set(origin, seconds),
  };
}
