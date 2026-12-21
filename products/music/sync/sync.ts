// music.sync (spec.md): the offline outbox. A phone that was offline sends its plays and taste changes, in the order
// they happened. Each is applied exactly once: plays by their own id (music.queue), taste changes by a receipt
// written in the same transaction as the change. Taste belongs to music.taste (W7.3), which hands its rule in with
// `useTaste`; the rule there is that the change made last wins by the time it was made, a tie keeps the server's.
import type { playback } from "@catodi/contract/music";
import type { Me } from "@catodi/identity";
import { defineError, Problem } from "@catodi/kernel";
import type { Db } from "@catodi/kernel/db";
import type { Tx } from "@catodi/kernel/events";
import { and, eq } from "drizzle-orm";
import type { z } from "zod";
import { musicSyncReceipt } from "./schema.ts";

type Item = playback.OutboxItem;
type TasteItem = Extract<Item, { kind: "taste" }>;
type Result = playback.OutboxResult["results"][number];
type Status = "applied" | "stale" | "rejected";
type Batch = z.infer<(typeof playback.syncOutbox.request.body.content)["application/json"]["schema"]>;

/** music.taste's rule for one offline change: it reads what it needs first, and answers what to run inside the
 * receipt's transaction (on `tx` alone: another connection from there could wait forever). */
export type TasteApplier = (
  me: Me,
  item: TasteItem,
) => Promise<(tx: Tx) => Promise<{ status: Status; code: string | null }>>;

export const syncErrors = {
  unavailable: defineError({
    code: "music.sync-unavailable",
    status: 503,
    title: "Offline changes cannot be taken right now; the app keeps them and tries again.",
  }),
};

export type SyncDeps = {
  db: Db;
  /** music.queue's listen writer. */
  play: (
    me: Me,
    id: string,
    play: Extract<Item, { kind: "play" }>["play"],
  ) => Promise<"applied" | "duplicate" | "rejected">;
  now?: () => number;
};

export type Sync = ReturnType<typeof createSync>;

export function createSync(deps: SyncDeps) {
  const d = deps.db.db;
  const now = deps.now ?? Date.now;
  let taste: TasteApplier | undefined;

  async function tasteItem(me: Me, item: TasteItem, apply: TasteApplier): Promise<Result> {
    // A phone's clock may run ahead; a change is never in the future.
    const at = new Date(Math.min(Date.parse(item.at), now()));
    const write = await apply(me, { ...item, at: at.toISOString() });
    return d.transaction(async (tx) => {
      const [seen] = await tx
        .select({ status: musicSyncReceipt.status })
        .from(musicSyncReceipt)
        .where(and(eq(musicSyncReceipt.personId, me.person.id), eq(musicSyncReceipt.opId, item.opId)));
      if (seen) return { opId: item.opId, status: "duplicate", code: null };
      const r = await write(tx);
      await tx.insert(musicSyncReceipt).values({
        personId: me.person.id,
        opId: item.opId,
        kind: item.kind,
        status: r.status,
        at,
        receivedAt: new Date(now()),
      });
      return { opId: item.opId, ...r };
    });
  }

  return {
    useTaste(fn: TasteApplier) {
      taste = fn;
    },
    /** Applies the batch in order, one result per item. Nothing is applied when taste cannot be taken yet. */
    async apply(me: Me, batch: Batch): Promise<playback.OutboxResult> {
      const apply = taste;
      if (!apply && batch.items.some((i) => i.kind === "taste")) throw new Problem(syncErrors.unavailable);
      const results: Result[] = [];
      for (const item of batch.items) {
        if (item.kind === "play") {
          const s = await deps.play(me, item.id, item.play);
          results.push({ opId: item.opId, status: s, code: s === "rejected" ? "music.track-not-found" : null });
        } else results.push(await tasteItem(me, item, apply as TasteApplier));
      }
      return { results };
    },
  };
}
