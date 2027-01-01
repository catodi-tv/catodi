// A person's levelling, gapless, crossfade and keep-playing choice (spec.md). One row per person, made on the first change; defaults until then.
import type { playback } from "@catodi/contract/music";
import type { Db } from "@catodi/kernel/db";
import { eq } from "drizzle-orm";
import type { z } from "zod";
import type { Levelling } from "./level.ts";
import { musicPlaybackPref } from "./schema.ts";

export type PlaybackPrefs = z.infer<typeof playback.PlaybackPrefs>;
export const DEFAULT_PREFS: PlaybackPrefs = { levelling: "album", gapless: true, crossfade: 0, keepPlaying: true };

export function createPrefs(db: Db) {
  const get = async (personId: string): Promise<PlaybackPrefs> => {
    const [r] = await db.db.select().from(musicPlaybackPref).where(eq(musicPlaybackPref.personId, personId));
    if (!r) return DEFAULT_PREFS;
    const { personId: _, ...prefs } = r;
    return { ...prefs, levelling: prefs.levelling as Levelling };
  };
  return {
    get,
    levelling: async (personId: string) => (await get(personId)).levelling,
    async update(personId: string, patch: Partial<PlaybackPrefs>): Promise<PlaybackPrefs> {
      const next = { ...(await get(personId)), ...patch };
      await db.db
        .insert(musicPlaybackPref)
        .values({ personId, ...next })
        .onConflictDoUpdate({ target: musicPlaybackPref.personId, set: next });
      return next;
    },
  };
}
