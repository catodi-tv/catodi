// Playlists (spec.md): plain and smart, per profile, shared with the household or collaborative; imported ones
// (m3u.ts) belong to a playlist file and are read-only.
import type { personal } from "@catodi/contract/music";
import { newId } from "@catodi/ids";
import { defineError, Problem } from "@catodi/kernel";
import type { Db } from "@catodi/kernel/db";
import type { Tx } from "@catodi/kernel/events";
import { profile } from "@catodi/profiles";
import { and, desc, eq, inArray, isNotNull, ne, or, type SQL } from "drizzle-orm";
import type { z } from "zod";
import type { TrackFact, Viewer } from "../taste/sources.ts";
import type { TasteCore } from "../taste/taste.ts";
import { applyEdit, type Edit, type Item } from "./edit.ts";
import { countPlays, matchRules, type Own, type SmartRules, seededShuffle } from "./rules.ts";
import { musicPlaylist, musicPlaylistItem } from "./schema.ts";

/** ponytail: the whole list is rewritten on every edit; fine below this, sparse positions if lists grow past it. */
export const MAX_ITEMS = 5000;

export type Playlist = z.infer<typeof personal.Playlist>;
export type PlaylistCreate = z.infer<typeof personal.PlaylistCreate>;
export type PlaylistUpdate = z.infer<typeof personal.PlaylistUpdate>;

export const playlistErrors = {
  notFound: defineError({
    code: "playlist.not-found",
    status: 404,
    title: "No such playlist.",
    next: "music_playlists",
  }),
  notOwner: defineError({ code: "playlist.not-owner", status: 403, title: "Only the owner may do this." }),
  notEditable: defineError({
    code: "playlist.not-editable",
    status: 403,
    title: "Only the owner changes the tracks of a playlist that is not collaborative; a smart one has none.",
  }),
  invalid: defineError({
    code: "playlist.invalid",
    status: 400,
    title: "Rules belong to smart playlists only; tracks and collaboration to plain ones.",
  }),
  full: defineError({ code: "playlist.full", status: 409, title: "A playlist holds at most 5000 tracks." }),
  readOnly: defineError({
    code: "playlist.read-only",
    status: 403,
    title: "An imported playlist follows its file in the library: change the file, or duplicate it (create with from).",
    next: "music_playlists",
  }),
};

type Row = typeof musicPlaylist.$inferSelect & { ownerName: string | null };

export function createPlaylists(deps: {
  db: Db;
  taste: TasteCore;
  /** core.access' library restriction of a person (null: every library); imported playlists follow it. */
  librariesOf?: (personId: string) => Promise<string[] | null>;
  now?: () => number;
}) {
  const d = deps.db.db;
  const now = deps.now ?? Date.now;
  const src = () => deps.taste.sources();
  const librariesOf = deps.librariesOf ?? (async () => null);

  const select = async (v: Viewer, id?: string) => {
    const libs = await librariesOf(v.personId);
    // An imported playlist: whoever may see its library sees it.
    const imported: SQL | undefined = libs
      ? libs.length
        ? inArray(musicPlaylist.libraryId, libs)
        : undefined
      : isNotNull(musicPlaylist.libraryId);
    const rows = await d
      .select({ p: musicPlaylist, ownerName: profile.name })
      .from(musicPlaylist)
      .leftJoin(profile, eq(profile.id, musicPlaylist.ownerId))
      .where(
        and(
          or(eq(musicPlaylist.ownerId, v.profileId), eq(musicPlaylist.shared, true), imported),
          id ? eq(musicPlaylist.id, id) : undefined,
        ),
      )
      .orderBy(desc(musicPlaylist.updatedAt), musicPlaylist.id);
    return rows.map((r): Row => ({ ...r.p, ownerName: r.ownerName }));
  };

  async function find(v: Viewer, id: string): Promise<Row> {
    const [row] = await select(v, id);
    if (!row) throw new Problem(playlistErrors.notFound);
    return row;
  }

  async function opinions(v: Viewer): Promise<Omit<Own, "plays">> {
    const tracks = (await deps.taste.liked(v.profileId)).filter((l) => l.kind === "track");
    return {
      rating: new Map(tracks.flatMap((l) => (l.rating === null ? [] : [[l.refId, l.rating] as const]))),
      favourite: new Set(tracks.filter((l) => l.favourite).map((l) => l.refId)),
    };
  }

  /** The library and the profile's likes and plays, each loaded once on first use: one list call shares them. */
  const poolOf = (v: Viewer) => {
    const read = async () => {
      const [tracks, mine] = await Promise.all([src().tracks(undefined, v), opinions(v)]);
      return { facts: new Map(tracks.map((t) => [t.id, t])), mine };
    };
    let p: ReturnType<typeof read> | undefined;
    let plays: Promise<Own["plays"]> | undefined;
    return {
      library: () => (p ??= read()),
      plays: (facts: Map<string, TrackFact>) =>
        (plays ??= src()
          .plays({ profileId: v.profileId })
          .then((list) => countPlays(list, facts))),
    };
  };
  type Pool = ReturnType<typeof poolOf>;

  /** The IDs a smart playlist holds for this profile now: rules, autoplay rule (dislikes, kids), sort, limit. */
  async function evaluate(v: Viewer, rules: SmartRules, seed: string, pool: Pool = poolOf(v)): Promise<string[]> {
    const { facts, mine } = await pool.library();
    // Every listen of a profile is a long read: only for the lists that ask for it.
    const counts = rules.sort === "plays" || rules.rules.some((r) => r.field === "plays");
    const plays = counts ? await pool.plays(facts) : new Map();
    const ids = matchRules([...facts.values()], rules, { ...mine, plays }, now());
    const allowed = await deps.taste.autoplay(v, ids, facts);
    return (rules.sort === "random" ? seededShuffle(allowed, seed) : allowed).slice(0, rules.limit);
  }

  async function itemsOf(id: string, q: Pick<typeof d, "select"> = d): Promise<Item[]> {
    return q
      .select({
        id: musicPlaylistItem.id,
        trackId: musicPlaylistItem.trackId,
        addedBy: musicPlaylistItem.addedBy,
        addedAt: musicPlaylistItem.addedAt,
      })
      .from(musicPlaylistItem)
      .where(eq(musicPlaylistItem.playlistId, id))
      .orderBy(musicPlaylistItem.position);
  }

  /** What this profile gets from a playlist, in order: the visible items of a plain one, the matches of a smart one. */
  async function trackIds(v: Viewer, row: Row, pool?: Pool): Promise<string[]> {
    if (row.rules) return evaluate(v, row.rules as SmartRules, `${row.id}:${row.updatedAt.getTime()}`, pool);
    return (await shownItems(v, row.id)).map((i) => i.trackId);
  }
  /** A plain playlist's items the profile may see. */
  async function shownItems(v: Viewer, id: string): Promise<Item[]> {
    const items = await itemsOf(id);
    const seen = await src().visible(
      items.map((i) => i.trackId),
      v,
    );
    return items.filter((i) => seen.has(i.trackId));
  }

  async function toPlaylist(v: Viewer, row: Row, pool?: Pool): Promise<Playlist> {
    const ids = await trackIds(v, row, pool);
    const facts = new Map((await src().tracks(ids)).map((t) => [t.id, t]));
    const albumIds: string[] = [];
    let durationMs = 0;
    for (const id of ids) {
      const t = facts.get(id);
      if (!t) continue;
      durationMs += t.durationMs;
      if (albumIds.length < 4 && !albumIds.includes(t.albumId)) albumIds.push(t.albumId);
    }
    const isOwner = row.ownerId === v.profileId;
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      kind: row.kind,
      rules: (row.rules as SmartRules | null) ?? null,
      owner: row.ownerId ? { id: row.ownerId, name: row.ownerName ?? "" } : null,
      shared: row.shared,
      collaborative: row.collaborative,
      canEdit: row.kind === "plain" && (isOwner || row.collaborative),
      isOwner,
      trackCount: ids.length,
      durationMs,
      albumIds,
      covers: (await src().cards("album", albumIds, v)).flatMap((a) =>
        a.art ? [a.art as Playlist["covers"][number]] : [],
      ),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  /**
   * One edit in one transaction; refused when the list would grow past `MAX_ITEMS`. Says how many added items name a
   * track the list already had (still added: a playlist may hold a track twice; the client says so).
   */
  async function edit(v: Viewer, id: string, op: Edit): Promise<number> {
    let added: Item[] = [];
    if (op.type === "add") {
      // Only tracks the editor may see, and item IDs no other playlist uses.
      const seen = await src().visible(
        op.items.map((i) => i.trackId),
        v,
      );
      const taken = new Set(
        (
          await d
            .select({ id: musicPlaylistItem.id })
            .from(musicPlaylistItem)
            .where(
              and(
                inArray(
                  musicPlaylistItem.id,
                  op.items.map((i) => i.id),
                ),
                ne(musicPlaylistItem.playlistId, id),
              ),
            )
        ).map((r) => r.id),
      );
      const at = new Date(now());
      // An ID repeated inside one request keeps its first entry.
      added = op.items
        .filter((i) => {
          if (!seen.has(i.trackId) || taken.has(i.id)) return false;
          taken.add(i.id);
          return true;
        })
        .map((i) => ({ id: i.id, trackId: i.trackId, addedBy: v.profileId, addedAt: at }));
    }
    return d.transaction(async (tx) => {
      // The row lock keeps two edits of one list in line.
      await tx.select({ id: musicPlaylist.id }).from(musicPlaylist).where(eq(musicPlaylist.id, id)).for("update");
      const items = await itemsOf(id, tx);
      const next = applyEdit(items, op, added);
      if (next.length > MAX_ITEMS && next.length > items.length) throw new Problem(playlistErrors.full);
      await tx.delete(musicPlaylistItem).where(eq(musicPlaylistItem.playlistId, id));
      if (next.length)
        await tx.insert(musicPlaylistItem).values(next.map((x, position) => ({ ...x, playlistId: id, position })));
      await tx
        .update(musicPlaylist)
        .set({ updatedAt: new Date(now()) })
        .where(eq(musicPlaylist.id, id));
      // An add sent twice is no repeat: its items are already there under their own IDs.
      const had = new Set(items.map((x) => x.trackId));
      const ids = new Set(items.map((x) => x.id));
      return added.filter((x) => had.has(x.trackId) && !ids.has(x.id)).length;
    });
  }

  return {
    evaluate,
    async list(v: Viewer) {
      const pool = poolOf(v);
      return Promise.all((await select(v)).map((r) => toPlaylist(v, r, pool)));
    },
    async get(v: Viewer, id: string) {
      return toPlaylist(v, await find(v, id));
    },
    async trackIds(v: Viewer, id: string) {
      return trackIds(v, await find(v, id));
    },

    async create(v: Viewer, b: PlaylistCreate): Promise<Playlist> {
      const smart = b.kind === "smart";
      if (smart !== !!b.rules || (smart && (b.collaborative || b.items?.length || b.from)))
        throw new Problem(playlistErrors.invalid);
      // A duplicate: what the profile gets from that playlist now, as new items.
      const copied = b.from
        ? (await trackIds(v, await find(v, b.from))).map((trackId) => ({ id: crypto.randomUUID(), trackId }))
        : [];
      const items = [...copied, ...(b.items ?? [])];
      const id = newId("ls", now());
      const at = new Date(now());
      await d.insert(musicPlaylist).values({
        id,
        ownerId: v.profileId,
        name: b.name,
        description: b.description ?? null,
        kind: b.kind,
        rules: b.rules ?? null,
        shared: b.shared || b.collaborative,
        collaborative: b.collaborative,
        createdAt: at,
        updatedAt: at,
      });
      if (items.length)
        await edit(v, id, { type: "add", items }).catch(async (err) => {
          await d.delete(musicPlaylist).where(eq(musicPlaylist.id, id));
          throw err;
        });
      return toPlaylist(v, await find(v, id));
    },

    async update(v: Viewer, id: string, b: PlaylistUpdate): Promise<Playlist> {
      const row = await find(v, id);
      if (row.kind === "imported") throw new Problem(playlistErrors.readOnly);
      if (row.ownerId !== v.profileId) throw new Problem(playlistErrors.notOwner);
      if ((row.kind === "plain" && b.rules) || (row.kind === "smart" && b.collaborative))
        throw new Problem(playlistErrors.invalid);
      // Collaborative implies shared: switching collaboration on shares it, unsharing ends collaboration.
      let shared = b.shared ?? row.shared;
      let collaborative = b.collaborative ?? row.collaborative;
      if (b.collaborative) shared = true;
      else if (!shared) collaborative = false;
      await d
        .update(musicPlaylist)
        .set({
          ...(b.name === undefined ? {} : { name: b.name }),
          ...(b.description === undefined ? {} : { description: b.description }),
          ...(b.rules === undefined ? {} : { rules: b.rules }),
          shared,
          collaborative,
          updatedAt: new Date(now()),
        })
        .where(eq(musicPlaylist.id, id));
      return toPlaylist(v, await find(v, id));
    },

    async remove(v: Viewer, id: string) {
      const row = await find(v, id);
      if (row.kind === "imported") throw new Problem(playlistErrors.readOnly);
      if (row.ownerId !== v.profileId) throw new Problem(playlistErrors.notOwner);
      await d.delete(musicPlaylist).where(eq(musicPlaylist.id, id));
    },

    async items(v: Viewer, id: string, page: { cursor?: string; limit: number }) {
      const row = await find(v, id);
      const from = Number(page.cursor ?? 0) || 0;
      const next = (total: number) => (from + page.limit < total ? String(from + page.limit) : null);
      if (row.rules) {
        const ids = await trackIds(v, row);
        const cards = await src().cards("track", ids.slice(from, from + page.limit), v);
        const at = row.updatedAt.toISOString();
        return {
          items: cards.map((track) => ({ id: `smart-${track.id}`, track, addedBy: null, addedAt: at })),
          nextCursor: next(ids.length),
        };
      }
      const all = await shownItems(v, row.id);
      const shown = all.slice(from, from + page.limit);
      const cards = new Map(
        (await src().cards("track", [...new Set(shown.map((i) => i.trackId))], v)).map((c) => [c.id, c]),
      );
      const by = [...new Set(shown.flatMap((i) => i.addedBy ?? []))];
      const names = new Map(
        by.length
          ? (await d.select({ id: profile.id, name: profile.name }).from(profile).where(inArray(profile.id, by))).map(
              (p) => [p.id, p.name],
            )
          : [],
      );
      return {
        items: shown.flatMap((i) => {
          const track = cards.get(i.trackId);
          const addedBy = i.addedBy ? { id: i.addedBy, name: names.get(i.addedBy) ?? "" } : null;
          return track ? [{ id: i.id, track, addedBy, addedAt: i.addedAt.toISOString() }] : [];
        }),
        nextCursor: next(all.length),
      };
    },

    async edit(v: Viewer, id: string, op: Edit): Promise<Playlist & { repeats: number }> {
      const row = await find(v, id);
      if (row.kind === "imported") throw new Problem(playlistErrors.readOnly);
      if (row.kind !== "plain" || !(row.ownerId === v.profileId || row.collaborative))
        throw new Problem(playlistErrors.notEditable);
      const repeats = await edit(v, id, op);
      return { ...(await toPlaylist(v, await find(v, id))), repeats };
    },

    async preview(v: Viewer, rules: SmartRules) {
      const ids = await evaluate(v, rules, "preview");
      return { total: ids.length, tracks: await src().cards("track", ids.slice(0, 50), v) };
    },

    /** Track `to` takes the places of `from` (a duplicate that went to the trash) in every list; none gets shorter. */
    async replaceTrack(tx: Tx, from: string, to: string) {
      await tx.update(musicPlaylistItem).set({ trackId: to }).where(eq(musicPlaylistItem.trackId, from));
    },
  };
}

export type Playlists = ReturnType<typeof createPlaylists>;
