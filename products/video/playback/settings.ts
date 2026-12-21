// The person's playback settings (W14.2, spec.md "Playback settings"): saved on the account, read by every app.
import type { playback } from "@catodi/contract";
import type { Db } from "@catodi/kernel/db";
import { eq } from "drizzle-orm";
import type { z } from "zod";
import { playbackSetting } from "./schema.ts";

export type PlaybackSettings = z.infer<typeof playback.PlaybackSettings>;

export const DEFAULT_SETTINGS: PlaybackSettings = {
  intro: "button",
  recap: "button",
  credits: "button",
  autoplayNextSeconds: 10,
  stillWatchingAfter: 3,
};

export function createPlaybackSettings(db: Db) {
  const get = async (personId: string): Promise<PlaybackSettings> => {
    const [r] = await db.db.select().from(playbackSetting).where(eq(playbackSetting.personId, personId));
    // The column types are the contract's enums; the routes and the tool validate every write.
    if (!r) return DEFAULT_SETTINGS;
    const { personId: _, ...settings } = r;
    return settings as PlaybackSettings;
  };
  /** Fields left out stay as they were. */
  const put = async (personId: string, patch: Partial<PlaybackSettings>): Promise<PlaybackSettings> => {
    const next = { ...(await get(personId)), ...patch };
    await db.db
      .insert(playbackSetting)
      .values({ personId, ...next })
      .onConflictDoUpdate({ target: playbackSetting.personId, set: next });
    return next;
  };
  return { get, put };
}

/** What a player does at a marker: `skip` at once, show the `button`, or `none`. Episode 1 is the first of its series. */
export function skipAction(mode: PlaybackSettings["intro"], episodeNumber: number | null): "skip" | "button" | "none" {
  if (mode === "off") return "none";
  if (mode === "auto" || (mode === "auto-not-first" && episodeNumber !== 1)) return "skip";
  return "button";
}
