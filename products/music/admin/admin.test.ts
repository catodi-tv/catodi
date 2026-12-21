import { expect, test } from "bun:test";
import { languages } from "@catodi/i18n";
import { defineSetting } from "@catodi/kernel";
import { z } from "zod";
import { scrub } from "./diagnostics.ts";
import {
  type Entry,
  type Extra,
  ExtraError,
  extraReportLines,
  matcher,
  norm,
  planExtra,
  type Ref,
  readExtra,
} from "./extra.ts";
import { createLogBuffer } from "./logs.ts";
import { adminPages } from "./pages.ts";
import { privacyResponse } from "./privacy.ts";
import { texts } from "./privacy-texts.ts";

const line = (level: string, msg: string, fields = {}, time = "2026-11-25T10:00:00.000Z") =>
  JSON.stringify({ ...fields, time, level, msg });
const q = { level: "debug", limit: 100 } as const;

test("the log ring keeps the newest lines, newest first, and filters by level, source and text", () => {
  const b = createLogBuffer(3, () => 0);
  for (const n of [1, 2, 3, 4]) b.push(line("info", `line ${n}`, { n }));
  expect(b.query(q).items.map((l) => l.msg)).toEqual(["line 4", "line 3", "line 2"]);
  b.push(line("error", "client diagnostics", { message: "Boom" }));
  b.push("not json at all");
  expect(b.query({ ...q, level: "error" }).items.map((l) => l.msg)).toEqual(["client diagnostics"]);
  expect(b.query({ ...q, source: "client" }).items).toHaveLength(1);
  expect(b.query({ ...q, q: "BOOM" }).items[0]?.source).toBe("client");
  // A line that is not JSON still shows, as info with the client's clock.
  expect(b.query({ ...q, limit: 1 }).items).toEqual([
    { at: "1970-01-01T00:00:00.000Z", level: "info", source: "server", msg: "not json at all", fields: {} },
  ]);
});

test("scrub masks signed paths, encoded ones and query strings, and keeps a plain question mark", () => {
  expect(scrub("GET /s/abc.def failed")).toBe("GET /s/[redacted] failed");
  expect(scrub("u=%2Fs%2Ftoken123&x")).toBe("u=%2Fs%2F[redacted]&x");
  expect(scrub("open /album?code=12 now")).toBe("open /album?[redacted] now");
  expect(scrub("why? because")).toBe("why? because");
});

const settings = [
  defineSetting({
    key: "backup.folder",
    schema: z.string(),
    default: "/b",
    reason: "Disks.",
    effect: "Where backups go.",
  }),
  defineSetting({ key: "mail.host", schema: z.string(), default: "", reason: "Invites.", effect: "The SMTP server." }),
  defineSetting({ key: "mail.port", schema: z.number(), default: 587, reason: "Invites.", effect: "Its port." }),
];

test("admin pages: every group without q; with q only matching pages and settings", () => {
  expect(adminPages(settings).groups.map((g) => g.id)).toEqual(["people", "library", "requests", "system"]);
  const system = adminPages(settings).groups.find((g) => g.id === "system");
  expect(system?.pages.find((p) => p.id === "mail")?.settings).toEqual(["mail.host", "mail.port"]);
  expect(adminPages(settings, "smtp").groups).toEqual([
    { id: "system", pages: [{ id: "mail", settings: ["mail.host"], tools: ["mail_test"] }] },
  ]);
  // A page name or a tool name finds the page with all its settings.
  expect(adminPages(settings, "mail_test").groups[0]?.pages[0]?.settings).toEqual(["mail.host", "mail.port"]);
  expect(adminPages(settings, "   ").groups.length).toBe(4);
});

test("privacy: ?lang= wins, then Accept-Language, then English; every language has every section", () => {
  const lang = (url: string, accept = "") =>
    privacyResponse(new Request(`http://x${url}`, { headers: { "accept-language": accept } })).headers.get(
      "content-language",
    );
  expect(lang("/privacy?lang=it", "de")).toBe("it");
  expect(lang("/privacy", "fr-CH,de;q=0.8")).toBe("fr");
  expect(lang("/privacy?lang=<b>", "")).toBe("en");
  for (const l of languages) {
    expect(texts[l].sections.length).toBe(texts.en.sections.length);
    for (const s of [texts[l].title, texts[l].intro, ...texts[l].sections.flat()]) expect(s.trim()).not.toBe("");
  }
});

const ref = (
  kind: "track" | "album" | "artist",
  name: string,
  more: Partial<Extra["people"][0]["played"][0]> = {},
) => ({
  kind,
  name,
  ...more,
});
const play = (
  kind: "track" | "album",
  name: string,
  more: { playCount: number; lastPlayedAt?: string } & Partial<Ref>,
) => ({
  kind,
  name,
  ...more,
});
const library: Entry[] = [
  {
    id: "tr_1",
    kind: "track",
    name: "First Song",
    artist: "Test Artist",
    album: "Test Album",
    path: "/m/1.flac",
    mbids: ["rec-1"],
  },
  {
    id: "tr_2",
    kind: "track",
    name: "Second Song",
    artist: "Test Artist",
    album: "Test Album",
    path: "/m/2.flac",
    mbids: [],
  },
  { id: "tr_3", kind: "track", name: "Beyoncé – Halo", artist: "B", album: "I Am", path: null, mbids: [] },
  { id: "tr_4", kind: "track", name: "Intro", artist: "X", album: "Y", mbids: [] },
  { id: "tr_5", kind: "track", name: "Intro", artist: "X", album: "Y", mbids: [] },
  { id: "al_1", kind: "album", name: "Test Album", artist: "Test Artist", mbids: ["rg-1", "rel-1"] },
  { id: "ar_1", kind: "artist", name: "Test Artist", mbids: ["art-1"] },
];

test("matcher: MusicBrainz ID first, then path, then a name that fits exactly one entry", () => {
  const find = matcher(library);
  expect(find(ref("track", "renamed", { musicbrainz: { recording: "rec-1" } }))).toEqual({
    id: "tr_1",
    via: "musicbrainz",
  });
  expect(find(ref("track", "renamed", { path: "/m/2.flac" }))).toEqual({ id: "tr_2", via: "path" });
  expect(find(ref("track", "beyonce halo", { artist: "b", album: "i am" }))).toEqual({ id: "tr_3", via: "name" });
  // Two library tracks with one name: no guess.
  expect(find(ref("track", "Intro", { artist: "X", album: "Y" }))).toBeNull();
  expect(find(ref("album", "?", { musicbrainz: { release: "rel-1" } }))?.id).toBe("al_1");
  expect(find(ref("artist", "?", { musicbrainz: { albumArtist: "art-1" } }))?.id).toBe("ar_1");
  // An album's ID never matches a track.
  expect(find(ref("track", "?", { musicbrainz: { recording: "rg-1" } }))).toBeNull();
  expect(norm("  Ça  va!? ")).toBe("ca va");
});

const extra: Extra = {
  format: "catodi-music-extra",
  version: 1,
  exportedAt: "2026-11-25T03:32:11.114Z",
  people: [
    {
      person: "us_old",
      name: "Max",
      favourites: {
        tracks: [
          ref("track", "First Song", { musicbrainz: { recording: "rec-1" } }),
          ref("track", "First Song", { path: "/m/1.flac" }),
        ],
        albums: [ref("album", "Test Album", { artist: "Test Artist" })],
        artists: [ref("artist", "Nobody")],
      },
      played: [
        play("track", "x", { path: "/m/2.flac", playCount: 4, lastPlayedAt: "2026-03-01T00:00:00.000Z" }),
        play("track", "Second Song", {
          artist: "Test Artist",
          album: "Test Album",
          playCount: 1,
          lastPlayedAt: "2026-04-01T00:00:00.000Z",
        }),
        play("album", "Test Album", { playCount: 9 }),
      ],
      playlists: [{ name: "Morning", entries: [ref("track", "gone"), ref("track", "y", { path: "/m/1.flac" })] }],
    },
    {
      person: "us_ghost",
      name: "Ghost",
      favourites: { tracks: [ref("track", "First Song")], albums: [], artists: [] },
      played: [],
      playlists: [],
    },
  ],
};

test("planExtra: people by name when the ID is new, one favourite per thing, plays summed, playlists in order", () => {
  const plan = planExtra(extra, library, [{ id: "us_new", name: "max" }]);
  expect(plan.people).toEqual([
    { name: "Max", person: "us_new" },
    { name: "Ghost", person: null },
  ]);
  expect(plan.favourites).toEqual([
    { person: "us_new", kind: "track", id: "tr_1" },
    { person: "us_new", kind: "album", id: "al_1" },
  ]);
  expect(plan.plays).toEqual([
    { person: "us_new", trackId: "tr_2", playCount: 5, lastPlayedAt: "2026-04-01T00:00:00.000Z" },
  ]);
  expect(plan.playlists).toEqual([{ person: "us_new", name: "Morning", trackIds: ["tr_1"] }]);
  expect(plan.unmatched.map((u) => `${u.what}:${u.ref}`)).toEqual([
    "favourite:Nobody",
    "played:Test Album",
    "playlist:gone",
  ]);
  expect(plan.matchedBy).toEqual({ musicbrainz: 1, path: 3, name: 2 });
  const lines = extraReportLines(plan);
  expect(lines).toContain("  not on this server, skipped: Ghost");
  expect(lines.some((l) => l.startsWith("Matched 6 of 9 (67%)"))).toBe(true);
  // The household bundle keeps the person's ID: then it is found by ID.
  expect(planExtra(extra, library, [{ id: "us_old", name: "Other" }]).people[0]?.person).toBe("us_old");
});

test("readExtra refuses other files, other versions and damaged ones", () => {
  expect(readExtra(JSON.parse(JSON.stringify(extra))).people).toHaveLength(2);
  expect(() => readExtra({ format: "catodi-household" })).toThrow(ExtraError);
  expect(() => readExtra({ ...extra, version: 2 })).toThrow("version 2");
  expect(() => readExtra({ ...extra, people: [{ person: "us_x" }] })).toThrow("damaged at people.0");
  expect(() => readExtra(null)).toThrow(ExtraError);
});
