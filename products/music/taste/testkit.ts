// Test helpers for the personal modules: a test schema with persons and profiles, and an in-memory `MusicSources`
// over a small made-up library (no real media). Not imported by the server.
import { person } from "@catodi/identity";
import { profile, subtitleMode } from "@catodi/profiles";
import { testDb } from "@catodi/testdb";
import { norm } from "../scan/names.ts";
import {
  type Card,
  EMPTY_SOURCES,
  isScrobble,
  type MusicSources,
  type Play,
  type SortKey,
  type TrackFact,
  type Viewer,
} from "./sources.ts";

export const ADULT: Viewer = {
  personId: "us_01kav9ft00a000000000000000",
  profileId: "pr_01kav9ft00a000000000000000",
  kids: false,
};
export const OTHER: Viewer = {
  personId: "us_01kav9ft00b000000000000000",
  profileId: "pr_01kav9ft00b000000000000000",
  kids: false,
};
export const KID: Viewer = { personId: ADULT.personId, profileId: "pr_01kav9ft00k000000000000000", kids: true };

/** A test schema with the given tables plus persons and the three profiles above. */
export async function musicDb(tables: Record<string, unknown>) {
  const db = await testDb({ person, profile, subtitleMode, ...tables });
  await seedPeople(db);
  return db;
}

/** The tables `seedPeople` writes, for a test schema made elsewhere (scan/testkit's `musicKit`). */
export const PEOPLE_TABLES = { person, profile, subtitleMode };

/** Persons Anna and Ben and the three profiles above. */
export async function seedPeople(db: Awaited<ReturnType<typeof testDb>>) {
  const at = new Date(0);
  await db.db.insert(person).values([
    { id: ADULT.personId, name: "Anna", language: "en", createdAt: at },
    { id: OTHER.personId, name: "Ben", language: "en", createdAt: at },
  ]);
  for (const [v, name] of [
    [ADULT, "Anna"],
    [OTHER, "Ben"],
    [KID, "Kid"],
  ] as const)
    await db.db.insert(profile).values({
      id: v.profileId,
      personId: v.personId,
      name,
      kidsMaxAge: v.kids ? 12 : null,
      audioLanguages: [],
      subtitleLanguages: [],
      subtitleMode: "foreign",
      chips: [],
      createdAt: at,
    });
}

const DAY = 86_400_000;

/** A track with sensible defaults; `main` names the artist ID, `artists` its name. */
export function track(id: string, over: Partial<TrackFact> = {}): TrackFact {
  const main = over.main ?? ["ar-ada"];
  return {
    id,
    title: `Song ${id}`,
    albumId: "al-1",
    album: "Album One",
    main,
    featured: [],
    artists: main.map((a) => NAMES[a] ?? a),
    featuredNames: (over.featured ?? []).map((a) => NAMES[a] ?? a),
    genres: ["ge-pop"],
    year: 2010,
    addedAt: 0,
    durationMs: 200_000,
    explicit: false,
    trackNumber: 1,
    recordingMbid: null,
    releaseMbid: null,
    releaseGroupMbid: null,
    artistMbids: [],
    ...over,
  };
}

export const NAMES: Record<string, string> = {
  "ar-ada": "Ada Vale",
  "ar-bram": "Bram Okafor",
  "ar-cleo": "Cleo Marsh",
  "ar-dex": "Dex Rowe",
  "ge-pop": "Pop",
  "ge-rock": "Rock",
  "ge-jazz": "Jazz",
};

/** The default library: three artists in pop, rock and jazz across three decades; t-x is explicit. */
export function library(now = Date.parse("2026-11-20T12:00:00Z")): TrackFact[] {
  const out: TrackFact[] = [];
  const add = (prefix: string, n: number, over: Partial<TrackFact>) => {
    for (let i = 1; i <= n; i++) out.push(track(`${prefix}${i}`, { trackNumber: i, ...over }));
  };
  add("ada-", 8, { main: ["ar-ada"], albumId: "al-ada", album: "Northern Lights", genres: ["ge-pop"], year: 2021 });
  add("bram-", 8, { main: ["ar-bram"], albumId: "al-bram", album: "Loud Rooms", genres: ["ge-rock"], year: 1994 });
  add("cleo-", 8, { main: ["ar-cleo"], albumId: "al-cleo", album: "Paper Boats", genres: ["ge-jazz"], year: 1968 });
  add("dex-", 4, {
    main: ["ar-dex"],
    albumId: "al-dex",
    album: "New Arrivals",
    genres: ["ge-pop"],
    year: 2026,
    addedAt: now - 5 * DAY,
  });
  out.push(
    track("t-x", { main: ["ar-bram"], albumId: "al-bram", album: "Loud Rooms", explicit: true, genres: ["ge-rock"] }),
  );
  return out;
}

/** An in-memory `MusicSources`; `plays` can be pushed to while a test runs. */
export function fakeSources(tracks: TrackFact[] = library(), plays: Omit<Play, "seq">[] = []) {
  const all: Play[] = plays.map((p, i) => ({ ...p, seq: i + 1 }));
  const byId = new Map(tracks.map((t) => [t.id, t]));
  const listeners = new Map<string, number>();
  const card = (kind: string, id: string): Card | null => {
    if (kind === "track") {
      const t = byId.get(id);
      return t ? { id, title: t.title, explicit: t.explicit } : null;
    }
    if (kind === "album") {
      const t = tracks.find((x) => x.albumId === id);
      return t ? { id, title: t.album } : null;
    }
    return tracks.some((x) => x.main.includes(id) || x.featured.includes(id)) ? { id, name: NAMES[id] ?? id } : null;
  };
  const sources: MusicSources = {
    ...EMPTY_SOURCES,
    mbids: async () =>
      new Map(
        tracks.flatMap((t) => t.main.flatMap((a, i) => (t.artistMbids[i] ? [[a, t.artistMbids[i]] as const] : []))),
      ),
    named: async (names) => {
      const want = new Set(names.map(norm));
      const own = new Map(tracks.flatMap((t) => t.main.map((a, i) => [a, norm(t.artists[i] ?? a)] as const)));
      return Map.groupBy(
        [...own.keys()].filter((a) => want.has(own.get(a) as string)),
        (a) => own.get(a) as string,
      );
    },
    tracks: async (ids) => (ids ? ids.flatMap((id) => byId.get(id) ?? []) : [...tracks]),
    // Every track is a superset of what a query can match; callers apply the exact rule.
    find: async () => [...tracks],
    names: async (_kind, ids) =>
      new Map(ids.map((id) => [id, NAMES[id] ?? tracks.find((t) => t.albumId === id)?.album ?? id])),
    cards: async (kind, ids, v) =>
      ids.flatMap((id) => {
        const c = card(kind, id);
        return c && !(v.kids && c.explicit) ? [c] : [];
      }),
    visible: async (ids, v) =>
      new Set(
        ids.filter((id) => {
          const t = byId.get(id);
          return t && !(v.kids && t.explicit);
        }),
      ),
    plays: async (q) =>
      all.filter(
        (p) =>
          (!q.profileId || p.profileId === q.profileId) &&
          (q.from === undefined || p.startedAt >= q.from) &&
          (q.to === undefined || p.startedAt < q.to),
      ),
    listens: async (profileId) =>
      all.filter((p) => p.profileId === profileId && isScrobble(p.playedMs, byId.get(p.trackId)?.durationMs ?? 0))
        .length,
    playsAfter: async (seq, limit) => all.filter((p) => p.seq > seq).slice(0, limit),
    topPlayed: async (of, limit) => {
      const n = new Map<string, number>();
      const mine = (t: TrackFact) =>
        "artist" in of ? t.main.includes(of.artist) || t.featured.includes(of.artist) : t.genres.includes(of.genre);
      for (const p of all) {
        const t = byId.get(p.trackId);
        if (p.completed && t && mine(t)) n.set(p.trackId, (n.get(p.trackId) ?? 0) + 1);
      }
      return [...n]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, limit)
        .map(([id]) => id);
    },
    newAlbums: async (artistIds, since) => {
      const albums = new Map<string, number>();
      for (const t of tracks)
        if (t.addedAt >= since && t.main.some((a) => artistIds.includes(a))) albums.set(t.albumId, t.addedAt);
      return [...albums].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([id]) => id);
    },
    sortKeys: async (kind, ids, profileId) => {
      const of = (t: TrackFact, id: string) =>
        kind === "track" ? t.id === id : kind === "album" ? t.albumId === id : t.main.includes(id);
      const out = new Map<string, SortKey>();
      for (const id of ids) {
        const t = tracks.find((x) => of(x, id));
        if (!t) continue;
        const title = kind === "track" ? t.title : kind === "album" ? t.album : (NAMES[id] ?? id);
        const plays = all.filter((p) => {
          const pt = byId.get(p.trackId);
          return p.profileId === profileId && pt !== undefined && of(pt, id);
        }).length;
        out.set(id, {
          title: title.toLowerCase(),
          year: kind === "artist" ? null : t.year,
          plays,
          listeners: listeners.get(id) ?? null,
        });
      }
      return out;
    },
  };
  return {
    sources,
    plays: all,
    /** How many people listen to a thing (music_popularity). */
    listeners,
    play(p: Omit<Play, "seq" | "id" | "completed"> & { id?: string; completed?: boolean }) {
      all.push({ completed: true, id: `pl${all.length + 1}`, ...p, seq: all.length + 1 });
    },
  };
}
