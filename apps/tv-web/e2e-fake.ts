// The fake server the Chromium runs drive tv-web against (e2e-screens.ts, tools/tv-tour): the screen routes with
// generated cards, a 30 s HLS stream, My list, collections, search, a person, the device-code sign-in and one item
// whose playback fails. `seen` records what the app sent. Importing this starts the server on a free port.
import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { S } from "./src/api.ts";

const dir = import.meta.dir;

// --- the fake library: 12 rows of 20, 150 movies over three browse pages, a series with twenty seasons -----------
// Card 4 carries a long German name (three lines at 72 px) and overview: the TV stage wraps it above the rows.
export const LONG = 4;
export const id = (n: number) => `ti_${String(n).padStart(26, "0")}`;
const poster = (n: number): S["Image"] => ({ url: `/s/t/img/${n}.svg`, w: 240, h: 360 });
// Title 21 is the series (with new episodes on its band); browse card 1002 has no artwork (the quiet frame).
export const card = (n: number, kind: S["TitleKind"] = n === 21 ? "series" : "movie"): S["Card"] => ({
  id: id(n),
  kind,
  name: n === LONG ? "Der Herr der Ringe: Die Rückkehr des Königs – Extended Edition" : `Title ${n}`,
  year: 1990 + (n % 30),
  poster: n === 1002 ? null : poster(n),
  ...(kind === "series" ? { eps: { total: 1504, watched: 1293, new: 2 } } : {}),
  langs: ["de", "it"],
  moreLangs: n % 3,
  availability: n % 17 === 0 ? "missing" : "available",
  imdbRating: n % 5 === 0 ? null : 5 + (n % 50) / 10,
  // Series carry the episode band (W9.1): new episodes, all watched, not started, started.
  ...(kind === "series" ? { eps: EPS[n] || { total: 18, watched: 12, new: 0 } } : {}),
});
const EPS: Record<number, S["Episodes"]> = {
  3: { total: 16, watched: 14, new: 2 },
  5: { total: 32, watched: 32, new: 0 },
  7: { total: 1504, watched: 0, new: 0 },
};
const chips: S["Chips"] = { langs: ["de", "it", "en"], selected: ["de", "it", "en"] };
export const home: S["HomeScreen"] = {
  chips,
  rows: ["arrivals", "recent", "because", "collections", "genres", "top"],
  because: null,
  hero: [1, 2, 3, LONG].map((n) => ({
    ...card(n),
    backdrop: { url: `/s/t/img/b${n}.svg`, w: 1280, h: 720 },
    logo: null,
    overview:
      n === LONG
        ? "Frodo und Sam erreichen den Schicksalsberg, während Aragorn die letzten Heere der Menschen gegen Saurons Streitmacht vor die Tore Mordors führt, um den Feind abzulenken."
        : `The story of title ${n}.`,
    reason: "new" as const,
    resume: null,
  })),
  continue: [],
  landing: null,
  tonight: null,
  arrivals: [card(71), card(72)],
  recent: Array.from({ length: 20 }, (_, c) => ({
    ...card(c + 1, EPS[c + 1] ? "series" : "movie"),
    addedAt: "2026-11-24T10:00:00Z",
  })),
  genres: [
    { id: "18", name: "Drama", titles: 120, unwatched: 40, poster: poster(5) },
    { id: "28", name: "Action", titles: 60, unwatched: 12, poster: poster(6) },
    { id: "10765", name: "Sci-Fi & Fantasy", titles: 9, unwatched: 9, poster: null },
  ],
  top: [61, 62, 63, 64, 65].map((n) => card(n)),
  topMode: { mode: "all" as const, year: null },
  genrePanels: [1, 2].map((r) => ({
    id: String(r),
    name: `Genre ${r}`,
    titles: 20,
    unwatched: 20,
    cards: Array.from({ length: 20 }, (_, c) => card(r * 20 + c + 1, c === 0 && r === 1 ? "series" : "movie")),
  })),
  collections: [
    {
      id: "co_0000000000000001",
      name: "Box 1",
      titles: 3,
      watched: 1,
      yearFrom: 2001,
      yearTo: 2005,
      posters: [31, 32, 33].map(poster),
    },
  ],
};
const browse = (cursor: string | null, genre: string | null, kind: string | null): S["BrowseScreen"] => {
  const start = cursor ? Number(cursor) : 0;
  const total = genre ? 5 : kind === "series" ? 1 : 150;
  // Series browse holds the one series (id 21), so its title page is the series one.
  const items =
    kind === "series"
      ? [card(21, "series")]
      : Array.from({ length: Math.min(60, total - start) }, (_, i) => card(1000 + start + i));
  return {
    chips,
    genres: [
      { id: "18", name: "Drama", titles: 5 },
      { id: "35", name: "Comedy", titles: 5 },
    ],
    total,
    matches: total,
    items,
    nextCursor: start + 60 < total ? String(start + 60) : null,
  };
};
const titleScreen = (ti: string, season: number | null): S["TitleScreen"] => {
  const series = ti === id(21);
  const n = season === null ? 1 : season;
  return {
    title: {
      id: ti,
      kind: series ? "series" : "movie",
      name: series ? "A Series" : "A Movie",
      originalName: null,
      textLanguage: "en",
      originalLanguage: "en",
      year: 2001,
      overview: STORY,
      tagline: null,
      genres: ["Drama"],
      certification: "12",
      runtimeMs: 6_000_000,
      poster: poster(1),
      backdrop: { url: "/s/t/img/b1.svg", w: 1280, h: 720 },
      logo: null,
      langs: ["de", "it"],
      externalIds: {} as S["TitleScreen"]["title"]["externalIds"],
      matched: true,
      // One-line and two-line names side by side: the page must not move between them.
      cast: ["Someone", "Annamaria Longname-Lighthouse", "Bo Short", "Maximiliane von der Langen Strasse"]
        .concat(["Cy", "Dora Middleton", "Evaristo Verylongsurname", "Fay"])
        .map((name, i) => ({
          id: `pe_${i + 1}`,
          name,
          character: i % 3 ? `The ${i % 2 ? "assistant lighthouse keeper's cousin" : "pilot"}` : null,
          photo: null,
        })),
      crew: [],
      imdbRating: { value: 7.8, votes: 12345 },
      addedAt: "2026-11-24T00:00:00.000Z",
    },
    languages: [
      { lang: "de", items: series ? 8 : 1, of: series ? 10 : 1 },
      { lang: "it", items: series ? 10 : 1, of: series ? 10 : 1 },
    ],
    copies: series
      ? []
      : [{ id: "cp_m1", itemId: "it_m1", edition: null, audioLanguage: "de", subtitleLanguages: ["en"], versions: [] }],
    collection: null,
    seasons: series
      ? Array.from({ length: 20 }, (_, i) => i + 1).map((s) => ({
          id: `se_${s}`,
          number: s,
          name: `Season ${s}`,
          poster: null,
          episodes: 10,
          totalEpisodes: 10,
          airDate: null,
          watched: s === 1 ? 10 : 3, // the season tabs: "Staffel 1 ✓", "Staffel 2 · 3/10"
          langs: ["de"],
        }))
      : [],
    season: series
      ? {
          number: n,
          total: 10,
          items: episodes(ti, n, STORY.slice(0, 199) + "…"), // shortened, as the server's
          played: playedIn(n),
        }
      : null,
    defaults: series ? { copyId: null, lang: "de", versionId: null } : { copyId: "cp_m1", lang: "de", versionId: null },
    playState: seen.watched[ti] ? watchedState : null,
    nextUp: (series && upNext.filter((u) => u.item.titleId === ti)[0]) || null,
    onList: seen.watchlist.has(ti),
  };
};

const svg = (label: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="360"><rect width="100%" height="100%" fill="#262019"/><text x="20" y="60" fill="#f6ecdd" font-size="32">${label}</text></svg>`;

export const seen = {
  screens: 0,
  notModified: 0,
  paths: [] as string[],
  starts: [] as { itemId: string; startMs: number; deviceProfile: { hls: { native: boolean } } }[],
  beats: [] as { positionMs: number; events: { kind: string }[] }[],
  tracks: [] as unknown[],
  reports: 0,
  ends: 0,
  /** The next heartbeat answers 404 `playback.session-not-found` once: the server forgot the session (W10b.1). */
  forget: false,
  /** The device-code sign-in: the next poll says approved once this is set (tools/tv-tour plays the phone). */
  approved: false,
  /** A second profile with a PIN (1234): "Wer schaut?" and the PIN pad (tools/tv-tour turns it on). */
  twoProfiles: false,
  /** hello answers 300 ms late; `launch` notes when it answered and when /me and /profiles arrived (TV-6). */
  slowHello: false,
  /** Set: a playback start waits for it (the player stays on its start screen meanwhile). */
  startGate: null as Promise<void> | null,
  launch: [] as string[],
  signOuts: 0,
  /** The account's playback settings (W14.2), read and changed through /api/v1/me/playback-settings. */
  prefs: {
    intro: "button",
    recap: "button",
    credits: "button",
    autoplayNextSeconds: 10,
    stillWatchingAfter: 3,
  } as S["PlaybackSettings"],
  watchlist: new Set<string>([id(1), id(2), id(21)]),
  /** What the app marked as watched or not (POST …/watched), by item or title ID. */
  watched: {} as Record<string, boolean>,
};

const watchedState: S["PlayState"] = {
  itemId: "it_m1",
  audioLang: null,
  durationMs: 30_000,
  edition: null,
  finishedAt: "2026-11-24T20:15:00Z",
  playCount: 1,
  positionMs: 0,
  subtitle: null as unknown as S["SubtitleChoice"],
  updatedAt: "2026-11-24T20:15:00Z",
  versionId: null,
  watched: true,
};
/** Long texts for the options panel: the title page shows three lines, an episode's card none. */
const STORY = Array.from(
  { length: 9 },
  (_, i) => `Part ${i + 1} of the story: the keeper climbs the tower once more and the lamp goes out before the storm.`,
).join(" ");
/** A season's episodes; the fourth has no name of its own, the last is missing from disk. */
const episodes = (ti: string, n: number, overview: string): S["Item"][] =>
  Array.from({ length: 10 }, (_, e) => ({
    id: `it_s${n}e${e + 1}`,
    kind: "episode" as const,
    titleId: ti,
    season: n,
    number: e + 1,
    name: e === 3 ? "4" : `Episode ${e + 1} of season ${n}`,
    overview,
    airDate: null,
    runtimeMs: 2_400_000,
    still: null,
    langs: ["de"],
    joinedTo: null,
    available: e !== 9,
  }));
/** Episodes 1 and 2 watched, 3 half way (the cards' "Gesehen" and progress bar), until the app marks them. */
const playedIn = (n: number) =>
  Array.from({ length: 10 }, (_, e) => {
    const itemId = `it_s${n}e${e + 1}`;
    const marked = seen.watched[itemId];
    const watched = marked === undefined ? e < 2 : marked;
    return { itemId, watched, positionMs: e === 2 && !watched ? 1_200_000 : 0, durationMs: 2_400_000 };
  }).filter((p) => p.watched || p.positionMs);

// --- My list and collections (W4.9) ---------------------------------------------------------------------------
const listsBody = {
  items: [{ id: "ls_w", kind: "watchlist", name: null, filter: {}, entries: 3, updatedAt: "2026-11-24T00:00:00Z" }],
};
const entriesBody = () => ({
  items: [
    ...[...seen.watchlist].map((ti) => ({
      ref: ti,
      addedAt: "2026-11-24T00:00:00Z",
      card: card(Number(ti.slice(3))),
      item: null,
      wanted: null,
    })),
    {
      ref: "tmdb:movie:42",
      addedAt: "2026-11-24T00:00:00Z",
      card: null,
      item: null,
      wanted: { subject: "tmdb:movie:42", name: "A Wanted Film", year: 2024 },
    },
  ],
  nextCursor: null,
});
const collection = (n: number): S["Collection"] => ({
  id: `co_${String(n).padStart(16, "0")}`,
  name: `Collection ${n}`,
  source: n === 1 ? "tmdb" : "manual",
  overview: n === 1 ? "Films that belong together." : null,
  poster: n === 1 ? poster(1) : (null as unknown as S["Image"]),
  // Up to three, like the server's; the second collection has one poster, the third two, the rest none yet.
  posters: n === 1 ? [poster(1), poster(2), poster(3)] : n === 2 ? [poster(4)] : n === 3 ? [poster(4), poster(5)] : [],
  titles: 3,
  yearFrom: 2021,
  yearTo: 2023,
  watched: n === 1 ? 1 : 0,
});
/** The collection page's answer: the backdrop comes with it, never from a title screen (W14.9). */
const collectionDetail = (n: number): S["CollectionDetail"] => ({
  ...collection(n),
  backdrop: { url: "/s/t/img/b31.svg", w: 1280, h: 720 },
  watchedIds: n === 1 ? [id(31)] : [],
  missing: [],
  start: { titleId: id(31), itemId: "it_m1" },
  next: n === 1 ? { titleId: id(32), itemId: "it_m1", part: 2 } : null,
});

// --- the player: a 30 s HLS stream (fMP4, 6 s segments, muxed A/V, as the origin serves) and one WebVTT track -----
export const media = mkdtempSync(join(tmpdir(), "catodi-tv-player-"));
export function makeStream() {
  const r = Bun.spawnSync(
    [
      "ffmpeg",
      ...["-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=25"],
      ...["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000", "-t", "30"],
      ...["-c:v", "libx264", "-preset", "veryfast", "-g", "50", "-pix_fmt", "yuv420p", "-c:a", "aac"],
      ...["-f", "hls", "-hls_time", "6", "-hls_playlist_type", "vod", "-hls_segment_type", "fmp4"],
      ...["-hls_fmp4_init_filename", "init.mp4", "-master_pl_name", "master.m3u8", join(media, "media.m3u8")],
    ],
    { stdout: "inherit", stderr: "inherit" },
  );
  if (r.exitCode !== 0) throw new Error("ffmpeg could not make the test stream (is it on PATH?)");
  // The trickplay sheet (W3.5): 16 tiles of 160 × 90, one per 2 s of the 30 s film.
  const sheet = Bun.spawnSync(
    [
      "ffmpeg",
      ...["-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=size=160x90:rate=1", "-t", "16", "-vf", "tile=4x4"],
      ...["-frames:v", "1", "-y", join(media, "sprite_0.jpg")],
    ],
    { stdout: "inherit", stderr: "inherit" },
  );
  if (sheet.exitCode !== 0) throw new Error("ffmpeg could not make the trickplay sheet");
  writeFileSync(
    join(media, "sub_0.vtt"),
    "WEBVTT\n\n00:00.000 --> 00:30.000\nA long subtitle line that runs across the picture from one side nearly to the other\n",
  );
}
const movieItem: S["Item"] = {
  id: "it_m1",
  kind: "movie",
  titleId: id(1),
  season: null,
  number: null,
  name: "A Movie",
  overview: null,
  airDate: null,
  runtimeMs: 30_000,
  still: null,
  langs: ["de"],
  joinedTo: null,
  available: true,
};
const playerScreen: S["PlayerScreen"] = {
  item: movieItem,
  titleName: "A Movie",
  copies: [{ id: "cp_m1", audioLanguage: "de", edition: null, subtitles: [] }],
  defaults: { copyId: "cp_m1", subtitle: null },
  resume: { positionMs: 12_000, startOver: false, durationMs: null },
  markers: [],
  next: null as unknown as S["PlayerScreen"]["next"], // the generated type drops `nullable` on a $ref
};
/** Episode `n` of a series that plays, with the next one after it (the end of the 30 s stream starts the next card). */
const episodeItem = (n: number): S["Item"] => ({
  ...movieItem,
  id: `it_s2e${n}`,
  titleId: id(21),
  kind: "episode",
  season: 2,
  number: n,
  name:
    n === 4
      ? "4"
      : (["Nordwind", "Die Rückkehr", "Das Leuchtfeuer", "Nebel", "Schwarzes Eis", "Heimweg", "Kaltfront"][
          n % 7
        ] as string),
  runtimeMs: 52 * 60_000,
});
const episodeScreen = (n: number): S["PlayerScreen"] => ({
  ...playerScreen,
  item: episodeItem(n),
  titleName: "Northern Fields",
  resume: null,
  next: episodeItem(n + 1) as unknown as S["PlayerScreen"]["next"],
});
/** The quality cap in force (tracks `maxHeight`, or the new session's profile); the stream URL carries it. */
let capNow: number | null = null;
/** Season 2's episode 7 has closing credits: "Skip credits" goes straight on to episode 8. */
const CREDITS: S["Marker"] = { kind: "credits", source: "chapter", startMs: 16_000, endMs: 27_000 };
let itemNow = "it_m1";
const session = (subtitleOn = false, cap: number | null = capNow): S["PlaybackSession"] => ({
  id: "ps_1",
  itemId: "it_m1",
  copyId: "cp_m1",
  versionId: "mf_1",
  mode: "transcode",
  reasons: [
    { code: "video-codec", params: { codec: "vc1" } },
    { code: "audio-codec", params: { codec: "truehd" } },
  ],
  url: cap ? `/s/t/hls/jb_1/master.m3u8?cap=${cap}` : "/s/t/hls/jb_1/master.m3u8",
  startMs: 0,
  durationMs: 30_000,
  audio: [
    { index: 1, language: "de", codec: "truehd", channels: 8, title: null, selected: true },
    { index: 2, language: "en", codec: "ac3", channels: 6, title: "Commentary", selected: false },
  ],
  subtitles: [
    {
      index: 0,
      language: "en",
      title: null,
      forced: false,
      hearingImpaired: false,
      image: false,
      url: "/s/t/sub/mf_1/sub_0.vtt",
      selected: subtitleOn,
    },
  ],
  markers: itemNow === "it_s2e7" ? [CREDITS] : [],
  chapters: [
    { startMs: 0, endMs: 10_000, title: "Opening" },
    { startMs: 10_000, endMs: 20_000, title: "The heist" },
    { startMs: 20_000, endMs: 30_000, title: "Ending" },
  ],
  trickplay: {
    url: "/s/t/trick/mf_1/sprite_{n}.jpg",
    intervalMs: 2000,
    width: 160,
    height: 90,
    cols: 4,
    rows: 4,
    frames: 15,
  },
  audioOffsetMs: 0,
  // A letterboxed 4K film converted (its video cannot play as it is): no Original, its own class 4K a step (owner,
  // 7 Dec), as the server's `qualitySteps` answers for a TV that decodes 4K.
  quality: {
    width: 1920,
    height: 804,
    bitrateKbps: 8000,
    cap,
    sourceWidth: 3840,
    sourceHeight: 1606,
    original: false,
    steps: [
      { height: 2160, bitrateKbps: 20000 },
      { height: 1080, bitrateKbps: 8000 },
      { height: 720, bitrateKbps: 4000 },
      { height: 480, bitrateKbps: 2000 },
    ],
  },
  heartbeatS: 1,
});
function screen(req: Request, body: unknown): Response {
  const text = JSON.stringify(body);
  const tag = `"${createHash("sha1").update(text).digest("hex")}"`;
  seen.screens++;
  seen.paths.push(new URL(req.url).pathname + new URL(req.url).search);
  if (req.headers.get("if-none-match") === tag) {
    seen.notModified++;
    return new Response(null, { status: 304, headers: { etag: tag } });
  }
  return new Response(text, { headers: { "content-type": "application/json", etag: tag } });
}

// Continue watching (W6.1): a started movie that is also a hero, and the series' episode 4 of season 2, started (the
// title screen's one play button continues it, W6.2).
const upItem = (n: number, kind: "movie" | "episode"): S["NextUp"]["item"] => ({
  id: `it_up${n}`,
  kind,
  titleId: id(n),
  season: kind === "episode" ? 2 : null,
  number: kind === "episode" ? 4 : null,
  name: kind === "episode" ? "The Lighthouse" : `Title ${n}`,
  overview: null,
  airDate: null,
  runtimeMs: null,
  still: null,
  langs: ["de"],
  joinedTo: null,
  available: true,
});
const upNext: S["NextUp"][] = [
  {
    item: upItem(2, "movie"),
    titleName: "Title 2",
    poster: null,
    reason: "resume",
    positionMs: 40 * 60000,
    durationMs: 100 * 60000,
    at: "2026-11-25T10:00:00Z",
  },
  {
    item: upItem(21, "episode"),
    titleName: "A Series",
    poster: null,
    reason: "resume",
    positionMs: 600_000,
    durationMs: 2_400_000,
    at: "2026-11-25T09:00:00Z",
  },
];
// Home's Continue watching (W8.5): the film with its backdrop, the series without one (the poster inside the frame).
home.continue = upNext.map((n, i) => ({
  ...n,
  art: i ? poster(21) : { url: "/s/t/img/b2.svg", w: 1280, h: 720 },
  nobd: !!i,
}));

const me: S["Person"] = { id: "us_1", name: "Anna", language: "en", email: null };
const profile = (id: string, name: string, hasPin: boolean): S["Profile"] => ({
  id,
  name,
  hasPin,
  kidsMaxAge: null,
  audioLanguages: ["de", "it"],
  chips: [],
  subtitleLanguages: [],
  subtitleMode: "foreign",
  subtitleSize: "m",
  subtitleBox: true,
  createdAt: "2026-11-24T00:00:00Z",
});
const profiles = () =>
  seen.twoProfiles ? [profile("pr_1", "Anna", false), profile("pr_2", "Bea", true)] : [profile("pr_1", "Anna", false)];
const otherLanguages = { count: 0, langs: [] as string[] };
const person: S["PersonPage"] = {
  id: "pe_1",
  name: "Someone",
  photo: null as unknown as S["Image"],
  bio: "An actor from Turin who plays in films and series.",
  bioLanguage: "en",
  birthday: "1970-05-01",
  birthplace: "Turin",
  deathday: null,
  department: "acting",
  credits: 12,
  tmdb: null,
  inLibrary: [1, 21].map((n) => ({
    title: card(n, n === 21 ? "series" : "movie"),
    character: "Someone else",
    episodes: null,
    jobs: [],
  })),
  notInLibrary: [],
};

export const server = Bun.serve({
  port: 0,
  async fetch(req) {
    const u = new URL(req.url);
    const p = u.pathname;
    const q = (k: string) => u.searchParams.get(k);
    if (p === "/api/v1/hello") {
      if (seen.slowHello) await Bun.sleep(300);
      seen.launch.push("hello");
      return Response.json({ name: "Fake", id: "sv_fake", product: "catodi" });
    }
    if (p === "/api/v1/me" || p === "/api/v1/profiles") seen.launch.push(p.slice(8));
    if (p === "/api/v1/device-codes")
      return Response.json(
        {
          code: "12345678",
          expiresAt: "2099-01-01T00:00:00Z",
          intervalS: 1,
          pollToken: "ctk_d_fake",
          verificationUrl: `${page}link?code=12345678`,
        },
        { status: 201 },
      );
    if (p === "/api/v1/device-codes/poll")
      return Response.json(
        seen.approved ? { state: "approved", signedIn: { me: { person: me }, token: "t" } } : { state: "pending" },
      );
    if (p.startsWith("/api/") && req.headers.get("authorization") !== "Bearer t")
      return new Response("", { status: 401 });
    if (p === "/api/v1/me") return Response.json({ person: me });
    if (p === "/api/v1/profiles") return Response.json({ items: profiles() });
    if (p === "/api/v1/profiles/device-defaults") return Response.json({ items: [] });
    if (p.startsWith("/api/v1/profiles/device-defaults/")) return new Response(null, { status: 204 });
    if (p.startsWith("/api/v1/profiles/") && p.endsWith("/select")) {
      const pr = profiles().find((x) => x.id === p.split("/")[4]);
      const body = (await req.json()) as { pin?: string };
      if (!pr) return Response.json({ code: "profiles.not-found" }, { status: 404 });
      if (pr.hasPin && body.pin !== "1234") return Response.json({ code: "profiles.pin-wrong" }, { status: 403 });
      return Response.json(pr);
    }
    if (p.startsWith("/api/v1/profiles/") && req.method === "PATCH") {
      const pr = profiles().find((x) => x.id === p.split("/")[4]);
      return pr ? Response.json({ ...pr, ...(await req.json()) }) : new Response("", { status: 404 });
    }
    if (p === "/api/v1/auth/sign-out") {
      seen.signOuts++;
      return new Response(null, { status: 204 });
    }
    if (p === "/api/v1/screens/home") {
      if (!q("lang")) return screen(req, home);
      const selected = (q("lang") as string).split(",");
      return screen(req, { ...home, chips: { ...chips, selected }, genrePanels: [] });
    }
    if (p === "/api/v1/screens/browse") return screen(req, browse(q("cursor"), q("genre"), q("kind")));
    if (p.startsWith("/api/v1/screens/title/"))
      return screen(req, titleScreen(p.slice(22), q("season") === null ? null : Number(q("season"))));
    if (p.startsWith("/api/v1/screens/player/")) {
      const it = p.slice(23);
      // Season 2's episodes 2 to 8 play (the 30 s stream) and have a next one, for the still-watching run (W14.3).
      if (/^it_s2e[2-8]$/.test(it)) return screen(req, episodeScreen(Number(it.slice(6))));
      // Back from the player goes to this item's title page (`playerBack`): the series on season 2.
      if (it === "it_up21") return screen(req, { ...playerScreen, item: upItem(21, "episode"), resume: null });
      // Any other item (the series' episodes) is one whose start fails: the error screen.
      return screen(
        req,
        it === "it_m1"
          ? playerScreen
          : { ...playerScreen, item: { ...movieItem, id: it, kind: "episode" }, resume: null },
      );
    }
    if (p === "/api/v1/playback-sessions" && req.method === "POST") {
      const body = await req.json();
      if (body.itemId !== "it_m1" && !/^it_s2e[2-8]$/.test(body.itemId))
        return Response.json({ code: "playback.no-worker" }, { status: 503 });
      seen.starts.push(body);
      capNow = body.deviceProfile?.maxHeight ?? null;
      itemNow = body.itemId;
      if (seen.startGate) await seen.startGate;
      return Response.json({ ...session(), startMs: body.startMs ?? 0 }, { status: 201 });
    }
    if (p === "/api/v1/playback-sessions/ps_1/tracks") {
      const b = (await req.json()) as { subtitle?: number | null; maxHeight?: number | null };
      seen.tracks.push(b);
      if (b.maxHeight !== undefined) capNow = b.maxHeight;
      return Response.json(session(b.subtitle === 0));
    }
    if (p === "/api/v1/playback-sessions/ps_1/report") {
      seen.reports++;
      return Response.json({ reportId: "rp_1", sentTo: ["Max"] }, { status: 201 });
    }
    if (p === "/api/v1/playback-sessions/ps_1" && req.method === "PATCH") {
      if (seen.forget) {
        seen.forget = false;
        return Response.json({ code: "playback.session-not-found" }, { status: 404 });
      }
      seen.beats.push(await req.json());
      return Response.json({ stop: null });
    }
    if (p === "/api/v1/playback-sessions/ps_1" && req.method === "DELETE") {
      seen.ends++;
      return new Response(null, { status: 204 });
    }
    if (p === "/api/v1/me/playback-settings") {
      if (req.method === "PUT") Object.assign(seen.prefs, await req.json());
      return Response.json(seen.prefs);
    }
    if (p === "/api/v1/search") {
      // People in the same answer: one with a photo, one with initials; a query starting with "x" finds a full row
      // of people (the server's limit is 10, the TV shows 6) and no titles.
      const only = (q("q") || "").indexOf("x") === 0;
      const people: S["PersonSummary"][] = [
        { id: person.id, name: person.name, photo: poster(9), titles: 3 },
        { id: "pe_2", name: "Ana Nobody", photo: null, titles: 1 },
        ...(only
          ? Array.from({ length: 8 }, (_, i) => ({
              id: `pe_x${i}`,
              name: `Xavier Longname-Person ${i}`,
              photo: null,
              titles: i + 2,
            }))
          : []),
      ];
      const items = only ? [] : [1, 2, 3, 5, 6, 21].map((n) => card(n));
      return Response.json({ items, otherLanguages, people });
    }
    if (p.startsWith("/api/v1/people/")) return Response.json(person);
    if (p.startsWith("/api/v1/titles/") && p.endsWith("/related"))
      return Response.json({
        items: [41, 42, 43].map((n) => ({ title: card(n), why: { kind: "genre", name: "Drama" } })),
      });
    const season = p.match(/^\/api\/v1\/titles\/(ti_\d+)\/seasons\/(\d+)\/items$/);
    if (season)
      return screen(req, {
        items: episodes(season[1] as string, Number(season[2]), STORY),
        played: playedIn(Number(season[2])),
      });
    // "Mark as watched", "Mark as not watched" and "Mark the season up to here" (the options panel).
    const mark = p.match(/^\/api\/v1\/me\/(?:play-states|titles)\/(\w+)\/watched$/);
    if (mark) {
      const b = (await req.json()) as { watched: boolean; season?: number; upTo?: number };
      if (b.upTo) for (let e = 1; e <= b.upTo; e++) seen.watched[`it_s${b.season}e${e}`] = b.watched;
      else seen.watched[mark[1] as string] = b.watched;
      return new Response(null, { status: 204 });
    }
    if (p === "/api/v1/me/next-up") return screen(req, { items: upNext });
    if (p === "/api/v1/me/lists") return screen(req, listsBody);
    if (p === "/api/v1/me/lists/ls_w/entries") return screen(req, entriesBody());
    if (p === "/api/v1/collections") return screen(req, { items: [1, 2].map(collection), nextCursor: null });
    if (p.startsWith("/api/v1/collections/co_"))
      return screen(req, {
        collection: collectionDetail(Number(p.slice(-16))),
        cards: [31, 32, 33].map((n) => card(n)),
      });
    if (p.startsWith("/api/v1/me/watchlist/")) {
      const ti = p.slice(21);
      if (req.method === "PUT") seen.watchlist.add(ti);
      if (req.method === "DELETE") seen.watchlist.delete(ti);
      return Response.json({ on: seen.watchlist.has(ti) });
    }
    if (p.startsWith("/s/t/hls/jb_1/") || p.startsWith("/s/t/sub/") || p.startsWith("/s/t/trick/")) {
      const f = Bun.file(join(media, p.slice(p.lastIndexOf("/") + 1)));
      return (await f.exists()) ? new Response(f) : new Response("", { status: 404 });
    }
    if (p.startsWith("/s/t/img/"))
      return new Response(svg(p.slice(9, -4)), { headers: { "content-type": "image/svg+xml" } });
    const file = Bun.file(join(dir, "dist/web", p === "/" ? "index.html" : p));
    return (await file.exists()) ? new Response(file) : new Response("", { status: 404 });
  },
});
export const page: string = `http://127.0.0.1:${server.port}/`;
