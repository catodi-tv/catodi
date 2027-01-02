// music.requests' catalogue against a fake MusicBrainz (an in-process fetch) and the fake library: search, the
// library's album by release-group ID or by name. The CRP round trip with the request service is
// servers/music/requests.test.ts.
import { describe, expect, test } from "bun:test";
import { createLogger } from "@catodi/kernel";
import {
  createLine,
  createMusicBrainzClient,
  createMusicBrainzGate,
  musicBrainzUserAgent,
} from "../enrich/musicbrainz.ts";
import { fakeSources, track } from "../taste/testkit.ts";
import { albumFor, artistMbid, missingTracks, musicCatalog } from "./catalog.ts";
import {
  createMusicBrainz,
  luceneEscape,
  parseEntity,
  parseRecordingGroups,
  parseReleaseGroup,
  parseReleaseTracks,
  rankReleaseGroups,
} from "./musicbrainz.ts";

const RG = "a1a1a1a1-0000-4000-8000-000000000001";
const RG2 = "a1a1a1a1-0000-4000-8000-000000000002";
const calls: string[] = [];
const down = false;
const group = (id: string, title: string, artist: string, score = 100) => ({
  id,
  title,
  score,
  "primary-type": "Album",
  "first-release-date": "2021-03-05",
  "artist-credit": [
    { name: artist, joinphrase: "", artist: { id: "b2b2b2b2-0000-4000-8000-000000000001", name: artist } },
  ],
});
const mbFetch = (async (input: string | URL | Request) => {
  const url = new URL(String(input));
  calls.push(url.pathname + url.search);
  if (down) throw new TypeError("fetch failed");
  if (url.pathname === "/ws/2/release-group")
    return Response.json({
      "release-groups": [group(RG, "Northern Lights", "Ada Vale"), group(RG2, "Noise", "Nobody", 20)],
    });
  if (url.pathname === `/ws/2/release-group/${RG}`) return Response.json(group(RG, "Northern Lights", "Ada Vale"));
  if (url.pathname === `/ws/2/release-group/${RG2}`) return Response.json(group(RG2, "Paper Boats", "Cleo Marsh"));
  return new Response(null, { status: 404 });
}) as typeof fetch;
let now = 0;
const clock = {
  now: () => now,
  sleep: async (ms: number) => {
    now += ms;
  },
};
const mb = createMusicBrainz({
  log: createLogger("error", () => {}),
  fetch: mbFetch,
  baseUrl: "http://mb.test/ws/2",
  clock,
});
const lib = [
  track("a1", { albumId: "al-ada", album: "Northern Lights", main: ["ar-ada"], releaseGroupMbid: RG }),
  track("c1", { albumId: "al-cleo", album: "Paper Boats (feat. Ada Vale)", main: ["ar-cleo"] }),
];
const catalog = musicCatalog(mb, () => fakeSources(lib).sources);

describe("catalogue", () => {
  test("search: release groups above the score, as album subjects, with the album the library has", async () => {
    const hits = await catalog.search("northern AND lights", undefined, "en");
    expect(hits).toEqual([
      {
        subject: `mbid:release-group:${RG}`,
        kind: "album",
        name: "Northern Lights · Ada Vale",
        called: { name: "Northern Lights", artist: "Ada Vale" },
        year: 2021,
        posterUrl: `https://coverartarchive.org/release-group/${RG}/front-250`,
        titleId: "al-ada",
      },
    ]);
    expect(new URL(`http://x${calls.at(-1)}`).searchParams.get("query")).toBe(luceneEscape("northern AND lights"));
    expect(luceneEscape("a:b AND (c)")).toBe("a\\:b and \\(c\\)");
    expect(await catalog.search("x", "movie", "en")).toEqual([]);
  });

  test("describe and have: by release-group ID, else the same artist and title; one MusicBrainz call a day", async () => {
    expect(await catalog.describe(`mbid:release-group:${RG}`, "en")).toMatchObject({
      name: "Northern Lights",
      year: 2021,
      seasons: [],
    });
    expect((await catalog.have(`mbid:release-group:${RG}`, null)).titleId).toBe("al-ada");
    // No ID on the downloaded files: the name says it, accents, case and "feat." aside.
    expect(await catalog.have(`mbid:release-group:${RG2}`, null)).toEqual({
      titleId: "al-cleo",
      languages: [{ lang: "und", items: 1, of: 1, seasons: [] }],
    });
    expect(await catalog.have("mbid:release-group:a1a1a1a1-0000-4000-8000-000000000099", null)).toEqual({
      titleId: null,
      languages: [],
    });
    // Asked again: only a fresh download of it counts (the module's `fresh` reads the files' times).
    const since = new Date();
    expect((await catalog.have(`mbid:release-group:${RG}`, null, since)).titleId).toBeNull();
    const seen: [string, Date][] = [];
    const fresh = musicCatalog(
      mb,
      () => fakeSources(lib).sources,
      async (id, at) => !!seen.push([id, at]),
    );
    expect((await fresh.have(`mbid:release-group:${RG}`, null, since)).titleId).toBe("al-ada");
    expect(seen).toEqual([["al-ada", since]]);
    const before = calls.length;
    await catalog.describe(`mbid:release-group:${RG}`, "en");
    expect(calls.length).toBe(before);
    expect(await catalog.describe("tmdb:movie:603", "en")).toBeNull();
  });

  test("an artist's studio albums, oldest first (browse by artist), live and compilations left out", async () => {
    const live = { ...group(RG2, "Live!", "Ada Vale"), "secondary-types": ["Live"] };
    const browse = createMusicBrainz({
      log: createLogger("error", () => {}),
      baseUrl: "http://mb.test/ws/2",
      clock,
      fetch: (async (input: string | URL | Request) => {
        const url = new URL(String(input));
        calls.push(url.pathname + url.search);
        return Response.json({
          "release-groups": [
            { ...group(RG, "Northern Lights", "Ada Vale"), "first-release-date": "2021-03-05" },
            {
              ...group("a1a1a1a1-0000-4000-8000-000000000003", "Early Days", "Ada Vale"),
              "first-release-date": "2015",
            },
            live,
          ],
        });
      }) as typeof fetch,
    });
    const got = await browse.artistAlbums("b2b2b2b2-0000-4000-8000-000000000001");
    expect(got?.map((g) => g.title)).toEqual(["Early Days", "Northern Lights"]);
    expect(calls.at(-1)).toContain("artist=b2b2b2b2-0000-4000-8000-000000000001");
    // The library has one of the two: one is missing.
    const src = fakeSources(lib).sources;
    const tracks = await src.tracks();
    const have = await Promise.all((got ?? []).map((g) => albumFor(src, g, tracks)));
    expect(have).toEqual([null, "al-ada"]);
  });

  test("another artist's album of the same title is not ours", async () => {
    expect(
      await albumFor(fakeSources(lib).sources, { releaseGroupMbid: "x", title: "Paper Boats", artist: "Someone Else" }),
    ).toBeNull();
  });

  test("one MusicBrainz call a second", async () => {
    const start = now;
    await mb.search("a", 5);
    await mb.search("b", 5);
    expect(now - start).toBeGreaterThanOrEqual(1000);
  });
});

describe("parsers", () => {
  test("a release group needs an ID and a title; credits keep their join phrases", () => {
    expect(parseReleaseGroup({ title: "x" })).toBeNull();
    const g = parseReleaseGroup({
      id: RG.toUpperCase(),
      title: "Duets",
      "primary-type": "Album",
      "secondary-types": ["Live"],
      "first-release-date": "2020",
      "artist-credit": [
        { name: "Ada Vale", joinphrase: " & " },
        { name: "Bo Lind", joinphrase: "" },
      ],
    });
    expect(g).toEqual({
      releaseGroupMbid: RG,
      title: "Duets",
      artist: "Ada Vale & Bo Lind",
      artistMbid: null,
      type: "live",
      date: "2020",
    });
  });

  test("a recording's groups: official only, albums first, earliest first, each once", () => {
    const rel = (id: string, type: string, date: string, status = "Official") => ({
      status,
      "release-group": { id, title: id, "primary-type": type, "first-release-date": date },
    });
    const groups = parseRecordingGroups({
      "artist-credit": [{ name: "Ada Vale" }],
      releases: [
        rel("a1a1a1a1-0000-4000-8000-00000000000a", "Single", "2020"),
        rel("a1a1a1a1-0000-4000-8000-00000000000b", "Album", "2021"),
        rel("a1a1a1a1-0000-4000-8000-00000000000b", "Album", "2021"),
        rel("a1a1a1a1-0000-4000-8000-00000000000c", "Album", "2019", "Bootleg"),
      ],
    });
    expect(groups.map((g) => [g.releaseGroupMbid.slice(-1), g.type, g.artist])).toEqual([
      ["b", "album", "Ada Vale"],
      ["a", "single", "Ada Vale"],
    ]);
  });
});

describe("tracks and artists", () => {
  const REC = "b2b2b2b2-0000-4000-8000-000000000001";
  const ART = "c3c3c3c3-0000-4000-8000-000000000001";
  const rels = (kind: string, id: string) => [
    { type: "free streaming", url: { resource: "https://open.spotify.com/x/1" } },
    { type: "streaming", url: { resource: `https://tidal.com/browse/${kind}/${id}` } },
  ];
  const recording = {
    id: REC,
    title: "Song a1",
    "first-release-date": "2021-03-05",
    "artist-credit": [{ name: "Ada Vale", joinphrase: "" }],
    relations: rels("track", "200001"),
  };
  const artist = { id: ART, name: "Ada Vale", relations: rels("artist", "300001") };
  const fetch2 = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.pathname === "/ws/2/recording") return Response.json({ recordings: [{ ...recording, score: 90 }] });
    if (url.pathname === "/ws/2/artist") return Response.json({ artists: [{ ...artist, score: 30 }] });
    if (url.pathname === `/ws/2/recording/${REC}`) return Response.json(recording);
    if (url.pathname === `/ws/2/artist/${ART}`) return Response.json(artist);
    return new Response(null, { status: 404 });
  }) as typeof fetch;
  const mb2 = createMusicBrainz({
    log: createLogger("error", () => {}),
    fetch: fetch2,
    baseUrl: "http://mb.test/ws/2",
    clock,
  });
  const cat = musicCatalog(mb2, () => fakeSources(lib).sources);

  test("search, describe and have: a track by its title and artist, an artist by name", async () => {
    expect(await cat.search("song", "track", "en")).toEqual([
      {
        subject: `mbid:recording:${REC}`,
        kind: "track",
        name: "Song a1 · Ada Vale",
        called: { name: "Song a1", artist: "Ada Vale" },
        year: 2021,
        posterUrl: null,
        titleId: "a1",
      },
    ]);
    expect(await cat.search("ada", "artist", "en")).toEqual([]); // below the score
    expect(await cat.describe(`mbid:artist:${ART}`, "en")).toMatchObject({ name: "Ada Vale", seasons: [] });
    expect((await cat.have(`mbid:recording:${REC}`, null)).titleId).toBe("a1");
    expect((await cat.have(`mbid:artist:${ART}`, null)).titleId).toBe("ar-ada");
    expect((await cat.have("mbid:artist:c3c3c3c3-0000-4000-8000-00000000000f", null)).titleId).toBeNull();
  });

  test("a target's own items go by name; what came since may have the shorter one", async () => {
    const own = (subject: string, name: string, artist: string | null = "Ada Vale") => ({
      subject,
      name,
      artist,
      year: null,
    });
    const have = async (f: ReturnType<typeof own>, since?: Date, c = cat) =>
      (await c.have(f.subject, null, since, f)).titleId;
    expect(await have(own("tidal:album:1", "Northern Lights"))).toBe("al-ada");
    expect(await have(own("tidal:track:1", "Song a1"))).toBe("a1");
    expect(await have(own("tidal:track:1", "Song a1", "Cleo Marsh"))).toBeNull();
    expect(await have(own("tidal:artist:1", "ada vale", null))).toBe("ar-ada");
    expect(await have(own("tidal:artist:1", "Nobody", null))).toBeNull();
    // The deluxe version is not the plain one, unless a file of it came after it was asked for.
    const deluxe = own("tidal:album:2", "Northern Lights (Deluxe)");
    expect(await have(deluxe)).toBeNull();
    expect(await have(deluxe, new Date())).toBeNull();
    const came = musicCatalog(
      mb2,
      () => fakeSources(lib).sources,
      async () => true,
    );
    expect(await have(deluxe, new Date(), came)).toBe("al-ada");
  });

  test("same: one thing under MusicBrainz' and the target's ID, by name and artist", () => {
    const x = (subject: string, name: string, artist: string | null) => ({ subject, name, artist });
    const mbAlbum = x(`mbid:release-group:${RG}`, "Northern Lights", "Ada Vale & Bo Lind");
    const same = (a: typeof mbAlbum, b: typeof mbAlbum) => cat.same?.(a, b);
    expect(same(mbAlbum, x("tidal:album:1", "northern lights", "Ada Vale"))).toBe(true);
    expect(same(x("tidal:album:1", "Northern Lights", "Ada Vale"), mbAlbum)).toBe(true);
    expect(same(mbAlbum, x("tidal:album:1", "Northern Lights (Deluxe)", "Ada Vale"))).toBe(false);
    expect(same(mbAlbum, x("tidal:album:1", "Northern Lights", "Cleo Marsh"))).toBe(false);
    expect(same(mbAlbum, x("tidal:album:1", "Northern Lights", null))).toBe(false);
    const ada = x("tidal:artist:1", "Ada Vale", null);
    expect(same(x(`mbid:artist:${ART}`, "Ada Vale", null), ada)).toBe(true);
    // Within one catalogue its IDs tell: a single and its album, two artists of one name.
    expect(same(mbAlbum, { ...mbAlbum, subject: `mbid:release-group:${RG2}` })).toBe(false);
    const own = x("tidal:album:1", "Northern Lights", "Ada Vale");
    expect(same(own, { ...own, subject: "tidal:album:2" })).toBe(false);
    expect(same(ada, { ...ada, subject: "tidal:artist:2" })).toBe(false);
  });

  test("a library artist's MusicBrainz ID: from the tags, else the artist of exactly this name", async () => {
    const at = (artists: unknown[]) =>
      createMusicBrainz({
        log: createLogger("error", () => {}),
        fetch: (async () => Response.json({ artists })) as unknown as typeof fetch,
        baseUrl: "http://mb.test/ws/2",
        clock,
      });
    const src = fakeSources(lib).sources;
    const other = { ...artist, id: REC, name: "Ada Vale Trio", score: 100 };
    expect(await artistMbid(at([other, { ...artist, score: 90 }]), src, "ar-ada")).toBe(ART);
    expect(await artistMbid(at([other]), src, "ar-ada")).toBeNull();
    expect(await artistMbid(at([]), src, "ar-unknown")).toBeNull();
    const tagged = fakeSources([track("a1", { main: ["ar-ada"], artistMbids: [REC] })]).sources;
    expect(await artistMbid(at([]), tagged, "ar-ada")).toBe(REC);
  });
});

describe("the tracks an album lacks", () => {
  const R1 = "d4d4d4d4-0000-4000-8000-000000000001";
  const rec = (n: number) => `e5e5e5e5-0000-4000-8000-00000000000${n}`;
  const release = {
    media: [
      {
        position: 1,
        tracks: [
          { position: 1, title: "Song one", length: 200000, recording: { id: rec(1) } },
          { position: 2, title: "Hidden", length: null, recording: { id: rec(2), length: 180000 } },
          { position: 3, title: "No id", recording: {} },
        ],
      },
      { position: 2, tracks: [{ position: 1, title: "Bonus", length: 1000, recording: { id: rec(3) } }] },
    ],
  };
  test("parse: disc, number, title, recording ID and length; unusable entries are dropped", () => {
    expect(parseReleaseTracks(release)).toEqual([
      { disc: 1, number: 1, title: "Song one", recordingMbid: rec(1), durationMs: 200000 },
      { disc: 1, number: 2, title: "Hidden", recordingMbid: rec(2), durationMs: 180000 },
      { disc: 2, number: 1, title: "Bonus", recordingMbid: rec(3), durationMs: 1000 },
    ]);
    expect(parseReleaseTracks("nonsense")).toEqual([]);
  });
  test("missing: a listed track is present by recording ID or by title, else requestable as a recording", () => {
    const have = [
      track("t1", { title: "Song One", recordingMbid: null }),
      track("t2", { title: "Other name", recordingMbid: rec(3) }),
    ];
    expect(missingTracks(parseReleaseTracks(release), have)).toEqual([
      { subject: `mbid:recording:${rec(2)}`, disc: 1, number: 2, name: "Hidden", durationMs: 180000 },
    ]);
  });
  test("albumTracks: the tagged release, else the first official release of the group; kept for a day", async () => {
    const seen: string[] = [];
    const f = (async (input: string | URL | Request) => {
      const url = new URL(String(input));
      seen.push(url.pathname);
      if (url.pathname === `/ws/2/release-group/${RG}`)
        return Response.json({
          releases: [
            { id: "f6f6f6f6-0000-4000-8000-0000000000aa", status: "Bootleg" },
            { id: R1, status: "Official" },
          ],
        });
      if (url.pathname === `/ws/2/release/${R1}`) return Response.json(release);
      return new Response(null, { status: 404 });
    }) as typeof fetch;
    const m = createMusicBrainz({
      log: createLogger("error", () => {}),
      fetch: f,
      baseUrl: "http://mb.test/ws/2",
      clock,
    });
    expect((await m.albumTracks({ releaseMbid: null, releaseGroupMbid: RG }))?.length).toBe(3);
    expect((await m.albumTracks({ releaseMbid: R1, releaseGroupMbid: null }))?.length).toBe(3);
    expect(seen).toEqual([`/ws/2/release-group/${RG}`, `/ws/2/release/${R1}`]);
    expect(await m.albumTracks({ releaseMbid: null, releaseGroupMbid: null })).toEqual([]);
  });
});

describe("search speed and etiquette (a fake MusicBrainz: slow, failing, busy)", () => {
  const hits = { "release-groups": [group(RG, "Northern Lights", "Ada Vale")] };
  /** A fake whose answer each test sets; it notes the time (fake clock) of every call. */
  function fake(answer: (signal: AbortSignal) => Response | Promise<Response>) {
    const at: number[] = [];
    const f = (async (_: unknown, init: RequestInit) => {
      at.push(now);
      return answer(init.signal as AbortSignal);
    }) as unknown as typeof fetch;
    return { at, f };
  }
  const make = (f: typeof fetch, extra: Partial<Parameters<typeof createMusicBrainz>[0]> = {}) =>
    createMusicBrainz({
      log: createLogger("error", () => {}),
      fetch: f,
      baseUrl: "http://mb.test/ws/2",
      clock,
      ...extra,
    });

  test("the same search (case and spaces aside) is asked once an hour; a new one is asked", async () => {
    const { at, f } = fake(() => Response.json(hits));
    const m = make(f);
    expect((await m.search("Northern", 20))?.length).toBe(1);
    expect((await m.search("  northern ", 20))?.length).toBe(1);
    expect(at.length).toBe(1);
    await m.search("Northern Lights", 20);
    expect((await m.search(" northern \t lights", 20))?.length).toBe(1);
    expect(at.length).toBe(2);
    await m.search("other", 20);
    expect(at.length).toBe(3);
    now += 3_600_001;
    await m.search("northern", 20);
    expect(at.length).toBe(4);
  });

  test.skipIf(!process.env.CATODI_LOCAL_CHECK)(
    "a slow MusicBrainz: the search answers within its budget; once it knew, the old answer comes back [local]",
    async () => {
      let slow = false;
      // Like a real fetch, a slow answer stops when the call gives up.
      const { f } = fake(async (signal) => {
        if (slow)
          await new Promise((_, reject) => {
            const t = setTimeout(reject, 2000);
            signal.addEventListener("abort", () => {
              clearTimeout(t);
              reject(signal.reason);
            });
          });
        return Response.json(hits);
      });
      const m = make(f, { searchBudgetMs: 150 });
      const cat = musicCatalog(m, () => fakeSources(lib).sources);
      slow = true;
      let t = performance.now();
      expect(await cat.search("nothing cached", undefined, "en")).toBeNull();
      expect(performance.now() - t).toBeLessThan(1000);
      slow = false;
      expect((await cat.search("northern", undefined, "en"))?.length).toBe(1);
      now += 3_600_001; // stale, and MusicBrainz is slow again: the day-old answer, at once
      slow = true;
      t = performance.now();
      expect((await cat.search("northern", undefined, "en"))?.map((h) => h.titleId)).toEqual(["al-ada"]);
      expect(performance.now() - t).toBeLessThan(1000);
    },
  );

  test("a slow MusicBrainz answers after the wait: asking again finds it, without a second call", async () => {
    const slow = Promise.withResolvers<Response>();
    const { at, f } = fake(() => slow.promise);
    const m = make(f, { searchBudgetMs: 100 });
    expect(await m.search("northern", 20)).toBeUndefined();
    // Asked again while the first call is still on its way: it joins that one.
    const again = m.search("Northern", 20);
    slow.resolve(Response.json(hits));
    expect((await again)?.length).toBe(1);
    expect((await m.search("northern", 20))?.length).toBe(1);
    expect(at.length).toBe(1);
  });

  test("a search nobody waits for any more gives its place in the line to the next one", async () => {
    let calls = 0;
    let stopped = false;
    const { f } = fake((signal) =>
      calls++
        ? Response.json(hits)
        : new Promise<Response>((_, reject) =>
            signal.addEventListener("abort", () => {
              stopped = true;
              reject(signal.reason);
            }),
          ),
    );
    const m = make(f, { searchBudgetMs: 100, gate: createMusicBrainzGate(clock) });
    expect(await m.search("nor", 20)).toBeUndefined();
    expect((await m.search("northern", 20))?.length).toBe(1);
    expect(stopped).toBe(true);
  });

  test("a failing MusicBrainz: no error, an empty list (or the cached one)", async () => {
    let fail = false;
    const { f } = fake(() => (fail ? Promise.reject(new TypeError("fetch failed")) : Response.json(hits)));
    const m = make(f);
    await m.search("northern", 20);
    fail = true;
    now += 3_600_001;
    expect((await m.search("northern", 20))?.length).toBe(1);
    expect(await m.search("never asked", 20)).toBeUndefined();
  });

  test("unreachable is not nothing found: null for every kind, never cached, so asking again works", async () => {
    let off = true;
    const { at, f } = fake(() =>
      off
        ? Promise.reject(new TypeError("fetch failed"))
        : Response.json({
            ...hits,
            recordings: [],
            artists: [{ id: "b2b2b2b2-0000-4000-8000-000000000001", name: "Ada Vale", score: 100 }],
          }),
    );
    const cat = musicCatalog(make(f), () => fakeSources(lib).sources);
    for (const kind of [undefined, "album", "track", "artist"] as const)
      expect(await cat.search("northern", kind, "en")).toBeNull();
    const asked = at.length;
    off = false;
    now += 1_000;
    expect((await cat.search("northern", undefined, "en"))?.map((h) => h.name)).toEqual(["Northern Lights · Ada Vale"]);
    expect(at.length).toBe(asked + 1);
    // An empty answer is a real "nothing found": [], not null.
    expect(await cat.search("northern", "track", "en")).toEqual([]);
  });

  test("a busy MusicBrainz (503, Retry-After): the server waits as told and asks nothing meanwhile", async () => {
    let busy = 1;
    const { at, f } = fake(() =>
      busy-- > 0 ? new Response(null, { status: 503, headers: { "retry-after": "3" } }) : Response.json(hits),
    );
    const m = make(f);
    const start = now;
    // The first answer is busy; the one retry waits the 3 s MusicBrainz asked for and gets the answer.
    expect((await m.search("northern", 20))?.length).toBe(1);
    expect(at.length).toBe(2);
    expect((at[1] as number) - start).toBeGreaterThanOrEqual(3000);
    // Busy twice in a row: a person waiting sits out the short backoff (asking nothing meanwhile) and gets the
    // answer on the third try, not "Couldn't reach the catalogue" (the staging tour's first lookups).
    busy = 2;
    expect((await m.search("again", 20))?.length).toBe(1);
    expect(at.length).toBe(5);
    for (let i = 3; i < 5; i++) expect((at[i] as number) - (at[i - 1] as number)).toBeGreaterThanOrEqual(3000);
    // A long Retry-After: given up at once, and another search within it sends nothing.
    busy = 1;
    const { at: at2, f: f2 } = fake(() =>
      busy-- > 0 ? new Response(null, { status: 503, headers: { "retry-after": "60" } }) : Response.json(hits),
    );
    const m2 = make(f2, { gate: createMusicBrainzGate(clock) });
    expect(await m2.search("long", 20)).toBeUndefined();
    expect(await m2.search("within", 20)).toBeUndefined();
    expect(at2.length).toBe(1);
  });

  test("the background (enrich) gives up after two tries and never waits out a backoff", async () => {
    const gate = createMusicBrainzGate(clock);
    const { at, f } = fake(() => new Response(null, { status: 503 }));
    const enrich = createMusicBrainzClient({
      fetch: f,
      clock,
      baseUrl: "http://mb.test",
      userAgent: () => "t",
      enabled: () => true,
      gate,
    });
    expect((await enrich.request("artist", { query: "b" })).error).toBe("rate_limited");
    expect(at.length).toBe(2);
    expect((await enrich.request("artist", { query: "c" })).error).toBe("rate_limited");
    expect(at.length).toBe(2);
  });

  test("an overloaded MusicBrainz (every second call 503, Retry-After: 1) costs the background a second, not minutes", async () => {
    let n = 0;
    let down = false;
    const { at, f } = fake(() =>
      down || n++ % 4 < 2 ? new Response(null, { status: 503, headers: { "retry-after": "1" } }) : Response.json(hits),
    );
    const enrich = createMusicBrainzClient({
      fetch: f,
      clock,
      baseUrl: "http://mb.test",
      userAgent: () => "t",
      enabled: () => true,
      gate: createMusicBrainzGate(clock),
    });
    const start = now;
    for (let i = 0; i < 10; i++) expect((await enrich.request("artist", { query: `${i}` })).error).toBeUndefined();
    expect(at.length).toBe(20);
    expect(now - start).toBeLessThan(25_000);
    for (let i = 1; i < at.length; i++) expect((at[i] as number) - (at[i - 1] as number)).toBeGreaterThanOrEqual(1000);
    // Turned away for good: the pauses grow although Retry-After stays at a second.
    down = true;
    for (let i = 0; i < 6; i++) {
      await enrich.request("artist", { query: "x" });
      now = Math.max(now, enrich.backoffState().until);
    }
    expect((at.at(-1) as number) - (at.at(-2) as number)).toBeGreaterThan(5000);
  });

  test("music.requests and music.enrich share one line: their calls are a second apart", async () => {
    const gate = createMusicBrainzGate(clock);
    const { at, f } = fake(() => Response.json(hits));
    const requests = make(f, { gate });
    const enrich = createMusicBrainzClient({
      fetch: f,
      clock,
      baseUrl: "http://mb.test",
      userAgent: () => "t",
      enabled: () => true,
      gate,
    });
    await Promise.all([requests.search("a", 5), enrich.get("artist", { query: "b" }), requests.search("c", 5)]);
    expect(at.length).toBe(3);
    for (let i = 1; i < at.length; i++) expect((at[i] as number) - (at[i - 1] as number)).toBeGreaterThanOrEqual(1000);
  });

  test("a search goes ahead of a long enrich backlog: only the call in flight is before it", async () => {
    const gate = createMusicBrainzGate(clock);
    const asked: string[] = [];
    const f = (async (input: string | URL | Request) => {
      asked.push(new URL(String(input)).pathname);
      return Response.json(hits);
    }) as unknown as typeof fetch;
    const enrich = createMusicBrainzClient({
      fetch: f,
      clock,
      baseUrl: "http://mb.test",
      userAgent: () => "t",
      enabled: () => true,
      gate,
    });
    const backlog = Array.from({ length: 5 }, () => enrich.get("artist", { query: "b" }));
    const found = await make(f, { gate }).search("northern", 5);
    expect(found?.length).toBe(1);
    await Promise.all(backlog);
    expect(asked).toEqual(["/ws/2/artist", "/ws/2/release-group", ...Array(4).fill("/ws/2/artist")]);
  });

  test("the User-Agent names the public URL as it is now (setup sets it after start)", async () => {
    const agents: (string | null)[] = [];
    const f = (async (_: unknown, init: RequestInit) => {
      agents.push(new Headers(init.headers).get("user-agent"));
      return Response.json(hits);
    }) as unknown as typeof fetch;
    let publicUrl = "";
    const m = make(f, { userAgent: () => musicBrainzUserAgent("1", publicUrl) });
    await m.search("first", 5);
    publicUrl = "https://music.example";
    await m.search("second", 5);
    expect(agents).toEqual(["CatodiMusic/1", "CatodiMusic/1 ( https://music.example )"]);
  });

  test("a call that sends nothing in its turn (given up, backing off) makes nobody wait the interval", async () => {
    const line = createLine(1000, clock);
    const starts: number[] = [];
    const task = async () => void starts.push(now);
    const start = now;
    await Promise.all([line(task), line(task, { idle: () => true }), line(task)]);
    expect(starts.map((t) => t - start)).toEqual([0, 0, 1000]);
  });
});

test("catalogue search: an exact title of an album pressed many times leads; a loose match stays behind (tour M38)", () => {
  const hit = (id: string, title: string, artist: string, type: string, count: number, score = 100) => ({
    id: `a1a1a1a1-0000-4000-8000-00000000000${id}`,
    title,
    score,
    count,
    "primary-type": type,
    "artist-credit": [{ name: artist, artist: { id: `b1b1b1b1-0000-4000-8000-00000000000${id}` } }],
  });
  const ranked = rankReleaseGroups("ok computer", [
    hit("1", "Ok Computer", "Lemaitre & RebMoe", "Single", 1),
    hit("2", "OK Computer OKNOTOK 1997 2017", "Radiohead", "Album", 12, 96),
    hit("3", "OK Computer", "Radiohead", "Album", 60),
    hit("4", "Ok Computer", "Someone", "Album", 1, 40),
  ]);
  expect(ranked.map((g) => `${g.title} · ${g.artist}`)).toEqual([
    "OK Computer · Radiohead",
    "Ok Computer · Lemaitre & RebMoe",
    "OK Computer OKNOTOK 1997 2017 · Radiohead",
  ]);
});
