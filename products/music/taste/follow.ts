// Following artists (spec.md): a profile's list of artists.
import { defineError, Problem } from "@catodi/kernel";
import type { Db } from "@catodi/kernel/db";
import { and, desc, eq } from "drizzle-orm";
import { musicFollow } from "./schema.ts";
import type { MusicSources, Viewer } from "./sources.ts";

export const followErrors = {
  notFound: defineError({ code: "follow.not-found", status: 404, title: "No such artist." }),
};

export function createFollow(deps: { db: Db; sources: () => MusicSources; now?: () => number }) {
  const d = deps.db.db;
  const now = deps.now ?? Date.now;
  const ids = async (v: Viewer) =>
    (
      await d
        .select({ id: musicFollow.artistId })
        .from(musicFollow)
        .where(eq(musicFollow.profileId, v.profileId))
        .orderBy(desc(musicFollow.followedAt), musicFollow.artistId)
    ).map((r) => r.id);

  return {
    /** Idempotent: following twice keeps the first time. */
    async follow(v: Viewer, artistId: string) {
      if ((await deps.sources().cards("artist", [artistId], v)).length === 0) throw new Problem(followErrors.notFound);
      await d
        .insert(musicFollow)
        .values({ profileId: v.profileId, artistId, followedAt: new Date(now()) })
        .onConflictDoNothing();
      return { following: true };
    },

    async unfollow(v: Viewer, artistId: string) {
      await d
        .delete(musicFollow)
        .where(and(eq(musicFollow.profileId, v.profileId), eq(musicFollow.artistId, artistId)));
      return { following: false };
    },

    /** Whether the profile follows this artist (the artist screen). */
    async following(v: Viewer, artistId: string) {
      const [row] = await d
        .select({ id: musicFollow.artistId })
        .from(musicFollow)
        .where(and(eq(musicFollow.profileId, v.profileId), eq(musicFollow.artistId, artistId)));
      return !!row;
    },

    /** The followed artists the profile may still see, newest follow first, as a cursor page of cards. */
    async list(v: Viewer, page: { cursor?: string; limit: number }) {
      const cards = await deps.sources().cards("artist", await ids(v), v);
      const from = Number(page.cursor ?? 0) || 0;
      return {
        items: cards.slice(from, from + page.limit),
        nextCursor: from + page.limit < cards.length ? String(from + page.limit) : null,
      };
    },
  };
}
export type Follow = ReturnType<typeof createFollow>;
