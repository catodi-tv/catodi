// Guest links (spec.md "Guest links"): a person shares one copy (Catodi) or their queue (Catodi Music) with someone
// who has no account. The link is `<publicUrl>/g/<sh_ id>.<mac>`; every guest call checks it here (mac, row, expiry,
// sharer, what it shares, single use).
import { createHmac } from "node:crypto";
import type { AccessRow } from "@catodi/access";
import { type Audit, defineActivity } from "@catodi/audit";
import type { share as contract } from "@catodi/contract";
import { type Me, person, requireUnlocked } from "@catodi/identity";
import { newId } from "@catodi/ids";
import { defineError, Problem } from "@catodi/kernel";
import type { Db } from "@catodi/kernel/db";
import type { Events } from "@catodi/kernel/events";
import { and, count, desc, eq, gt, isNull, lt } from "drizzle-orm";
import { z } from "zod";
import { shareLink } from "./schema.ts";

type Link = z.infer<typeof contract.ShareLink>;
export type LinkInput = z.input<typeof contract.ShareLinkInput>;
export type LinkRow = typeof shareLink.$inferSelect;

const DAY_MS = 24 * 3600_000;
/** Active links per person. */
export const MAX_LINKS = 20;
const TOKEN = /^(sh_[0-9a-hjkmnp-tv-z]{26})\.([A-Za-z0-9_-]{22})$/;

export const shareErrors = {
  notFound: defineError({ code: "share.not-found", status: 404, title: "This link does not work (any more)." }),
  expired: defineError({ code: "share.expired", status: 410, title: "This link has run out." }),
  used: defineError({ code: "share.used", status: 410, title: "This link could be played once and was." }),
  tooMany: defineError({
    code: "share.too-many",
    status: 409,
    title: "You have 20 active share links: revoke one first.",
    next: "share_links",
  }),
  notAllowed: defineError({ code: "share.not-allowed", status: 403, title: "Not on a kids profile." }),
  slowDown: defineError({ code: "share.slow-down", status: 429, title: "Too many calls on this link; wait a minute." }),
};

export const shareActivity = {
  created: defineActivity("share-link.created", z.object({})),
  revoked: defineActivity("share-link.revoked", z.object({})),
};

/** What a link shares, as kept for the lists: a copy's title, name and audio language; a queue's `Queue`. */
export type ShareInfo = { titleId: string | null; name: string; lang: string | null };
/**
 * What core.share needs of the product, set at its start: video.guest shares one copy, music.guest the sharer's queue.
 * A server without one shares nothing (share.not-found).
 */
export type ShareHook = {
  /** What `input` shares as `who` may share it: a Me (libraries and the profile's kids limit) or a person ID (their
   *  libraries, grown-up). Throws (any error) or returns undefined when it may not. */
  describe(who: Me | string, input: LinkInput): Promise<ShareInfo | undefined>;
  /** On every guest call: the sharer (a person ID, grown-up) may still play what `link` shares. */
  playable(personId: string, link: LinkRow): Promise<boolean>;
};

/** The MAC of a link: HMAC-SHA256(key, `guest\n<id>`) cut to 16 bytes, base64url. */
export const linkMac = (key: Buffer, id: string) =>
  createHmac("sha256", key).update(`guest\n${id}`).digest().subarray(0, 16).toString("base64url");

/** The link's ID when the token is one we made (canonical spelling only), else null. */
export function linkId(key: Buffer, token: string): string | null {
  const m = TOKEN.exec(token);
  if (!m?.[1]) return null;
  // String compare of a public value's MAC: timing tells nothing a guess could use (the ID is in the token).
  return linkMac(key, m[1]) === m[2] ? m[1] : null;
}

export type LinksDeps = {
  db: Db;
  events: Pick<Events, "emit">;
  audit: Pick<Audit, "record">;
  access: { get(personId: string): Promise<AccessRow> };
  key: Buffer;
  publicUrl: () => string;
  now?: () => number;
};

export function createLinks(deps: LinksDeps) {
  const d = deps.db.db;
  const now = deps.now ?? Date.now;
  let hook: ShareHook | undefined;
  const url = (id: string) => `${deps.publicUrl().replace(/\/$/, "")}/g/${id}.${linkMac(deps.key, id)}`;
  const out = (r: LinkRow, by: { id: string; name: string }): Link => ({
    id: r.id,
    url: url(r.id),
    copyId: r.copyId,
    itemId: r.itemId,
    titleId: r.titleId,
    name: r.name,
    lang: r.lang,
    singleUse: r.singleUse,
    expiresAt: r.expiresAt.toISOString(),
    usedAt: r.usedAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
    createdBy: by,
    profileId: r.profileId,
  });
  const changed = (tx: Parameters<Events["emit"]>[0], r: LinkRow) =>
    deps.events.emit(tx, { type: "share-link.changed", subject: r.id, audience: r.personId });

  return {
    /** The link ID of a token we made, else null (no database read). */
    id: (token: string) => linkId(deps.key, token),

    useTarget(h: ShareHook) {
      hook = h;
    },

    /** `by` is the caller (a Me) or, for an agent, the token owner's person ID (no profile: grown-up). */
    async create(by: Me | string, input: LinkInput, actor: string): Promise<Link> {
      const personId = typeof by === "string" ? by : by.person.id;
      // A locked (shared demo) account hands out no links: a visitor would open the library to anyone. Revoking stays.
      if (typeof by !== "string") requireUnlocked(by);
      if (typeof by !== "string" && by.profile?.kidsMaxAge != null) throw new Problem(shareErrors.notAllowed);
      const days = input.days ?? 7;
      const info = await hook?.describe(by, input).catch(() => undefined);
      if (!info) throw new Problem(shareErrors.notFound);
      const t = now();
      return d.transaction(async (tx) => {
        // ponytail: count then insert; two creates in the same instant may make a 21st link. Harmless.
        const [n] = await tx
          .select({ n: count() })
          .from(shareLink)
          .where(and(eq(shareLink.personId, personId), gt(shareLink.expiresAt, new Date(t))));
        if ((n?.n ?? 0) >= MAX_LINKS) throw new Problem(shareErrors.tooMany);
        const [r] = await tx
          .insert(shareLink)
          .values({
            id: newId("sh", t),
            copyId: input.copyId ?? null,
            itemId: input.itemId ?? null,
            titleId: info.titleId,
            name: info.name,
            lang: info.lang,
            personId,
            profileId: typeof by === "string" ? null : (by.profile?.id ?? null),
            singleUse: input.singleUse ?? false,
            expiresAt: new Date(t + days * DAY_MS),
            createdAt: new Date(t),
          })
          .returning();
        const row = r as LinkRow;
        await deps.audit.record(tx, { kind: shareActivity.created, actor, subject: row.id });
        await changed(tx, row);
        const [p] = await tx.select({ name: person.name }).from(person).where(eq(person.id, personId));
        return out(row, { id: personId, name: p?.name ?? "" });
      });
    },

    /** Active links, newest first: one person's, or everyone's (null). */
    async list(personId: string | null, q: { cursor?: string; limit?: number } = {}) {
      const limit = q.limit ?? 50;
      const offset = Math.max(0, Number(q.cursor) || 0);
      const rows = await d
        .select({ link: shareLink, name: person.name })
        .from(shareLink)
        .innerJoin(person, eq(person.id, shareLink.personId))
        .where(and(gt(shareLink.expiresAt, new Date(now())), personId ? eq(shareLink.personId, personId) : undefined))
        .orderBy(desc(shareLink.createdAt), desc(shareLink.id))
        .limit(limit + 1)
        .offset(offset);
      return {
        items: rows.slice(0, limit).map((r) => out(r.link, { id: r.link.personId, name: r.name })),
        nextCursor: rows.length > limit ? String(offset + limit) : null,
      };
    },

    /** The owner, or an admin (`admin`), deletes a link. Someone else's is not found. */
    async revoke(personId: string, admin: boolean, id: string, actor: string) {
      await d.transaction(async (tx) => {
        const [r] = await tx
          .delete(shareLink)
          .where(and(eq(shareLink.id, id), admin ? undefined : eq(shareLink.personId, personId)))
          .returning();
        if (!r) throw new Problem(shareErrors.notFound);
        await deps.audit.record(tx, { kind: shareActivity.revoked, actor, subject: id });
        await changed(tx, r);
      });
    },

    /**
     * Checks a guest token on every guest call. Throws share.not-found (wrong mac, revoked, sharer disabled or no
     * longer able to play what it shares), share.expired, or share.used (single use, already played) unless `used` is
     * allowed (the session that used it goes on).
     */
    async check(token: string, opts: { allowUsed?: boolean } = {}) {
      const id = linkId(deps.key, token);
      const [r] = id
        ? await d
            .select({ link: shareLink, name: person.name })
            .from(shareLink)
            .innerJoin(person, eq(person.id, shareLink.personId))
            .where(eq(shareLink.id, id))
        : [];
      if (!r) throw new Problem(shareErrors.notFound);
      const link = r.link;
      if (link.expiresAt.getTime() <= now()) throw new Problem(shareErrors.expired);
      if (link.singleUse && link.usedAt && !opts.allowUsed) throw new Problem(shareErrors.used);
      if ((await deps.access.get(link.personId)).disabled) throw new Problem(shareErrors.notFound);
      if (!(await hook?.playable(link.personId, link).catch(() => false))) throw new Problem(shareErrors.notFound);
      return { link, sharedBy: r.name };
    },

    /** The first start of a guest session: sets used_at once. false: a single-use link was already used. */
    async use(link: LinkRow): Promise<boolean> {
      const r = await d
        .update(shareLink)
        .set({ usedAt: new Date(now()) })
        .where(and(eq(shareLink.id, link.id), isNull(shareLink.usedAt)))
        .returning({ id: shareLink.id });
      return r.length > 0 || !link.singleUse;
    },

    /** Daily: deletes links a day after they ran out. */
    async prune(): Promise<number> {
      const r = await d
        .delete(shareLink)
        .where(lt(shareLink.expiresAt, new Date(now() - DAY_MS)))
        .returning({ id: shareLink.id });
      return r.length;
    },
  };
}

export type Links = ReturnType<typeof createLinks>;
