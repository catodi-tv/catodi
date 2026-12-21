// Invites (auth spec §9): a link with a one-time token in the fragment makes a person and signs that device in.

import { DEFAULT_FLAGS } from "@catodi/access";
import { defineActivity } from "@catodi/audit";
import { identity as contract } from "@catodi/contract";
import { hashSecret, newId } from "@catodi/ids";
import { Problem } from "@catodi/kernel";
import type { Tx } from "@catodi/kernel/events";
import { serverName } from "@catodi/settings";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { and, asc, eq, gt, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { identityErrors } from "../defs.ts";
import { signedIn } from "../routes.ts";
import { invite, person } from "../schema.ts";
import { linkBase, type OnboardingDeps, randomToken } from "../setup/setup.ts";
import { limiter, MINUTE, throttleKey } from "../throttle.ts";

const DAY = 24 * 3600_000;
const none = z.object({});
export const inviteActivities = {
  created: defineActivity("invite.created", z.object({ role: z.enum(["viewer", "manager"]) })),
  accepted: defineActivity("invite.accepted", none),
  revoked: defineActivity("invite.revoked", none),
};

type Row = typeof invite.$inferSelect;
export type Invite = z.infer<typeof contract.Invite>;
export type InviteInput = z.input<(typeof contract.createInvite.request.body.content)["application/json"]["schema"]>;
const InviteInput = contract.createInvite.request.body.content["application/json"].schema;

const out = (r: Row): Invite => ({
  id: r.id,
  role: r.role,
  flags: r.flags as Invite["flags"],
  libraries: r.libraries ?? null,
  usesLeft: r.usesLeft,
  expiresAt: r.expiresAt.toISOString(),
  createdAt: r.createdAt.toISOString(),
  createdBy: r.createdBy,
});

/** One limiter for the three token doors: invite inspect and accept, recovery redeem (auth spec §12). */
export type TokenDoor = (ip: string) => void;
export const tokenDoor = (now: () => number): TokenDoor => {
  const l = limiter(20, MINUTE, now);
  return (ip) => l(throttleKey(ip));
};

export function createInvites(deps: OnboardingDeps, door: TokenDoor) {
  const { id, access, settings } = deps;
  const at = () => new Date(id.now());
  const open = (hash: string) =>
    and(eq(invite.tokenHash, hash), isNull(invite.revokedAt), gt(invite.usesLeft, 0), gt(invite.expiresAt, at()));

  async function list(): Promise<Invite[]> {
    const rows = await id.db.db
      .select()
      .from(invite)
      .where(and(isNull(invite.revokedAt), gt(invite.usesLeft, 0), gt(invite.expiresAt, at())))
      .orderBy(asc(invite.createdAt));
    return rows.map(out);
  }

  /** Makes an invite; the link holds the token and is returned this once. `by` is `us_…` or `system`. */
  async function create(raw: InviteInput, by: string, base: string) {
    const input = InviteInput.parse(raw);
    const token = randomToken();
    const row = await id.db.db.transaction(async (tx) => {
      const [r] = await tx
        .insert(invite)
        .values({
          id: newId("iv", id.now()),
          tokenHash: hashSecret(token),
          createdBy: by.startsWith("us_") ? by : null,
          role: input.role,
          flags: { ...DEFAULT_FLAGS, ...input.flags },
          libraries: input.libraries,
          usesLeft: input.uses,
          createdAt: at(),
          expiresAt: new Date(id.now() + input.expiresInDays * DAY),
        })
        .returning();
      if (!r) throw new Error("invite insert returned nothing");
      await id.audit.record(tx, { kind: inviteActivities.created, actor: by, subject: r.id, params: { role: r.role } });
      return r;
    });
    return { invite: out(row), link: { url: `${base}/join#t=${token}`, expiresAt: row.expiresAt.toISOString() } };
  }

  async function revoke(iv: string, by: string) {
    await id.db.db.transaction(async (tx) => {
      const gone = await tx
        .update(invite)
        .set({ revokedAt: at() })
        .where(and(eq(invite.id, iv), isNull(invite.revokedAt)))
        .returning({ id: invite.id });
      if (!gone.length) throw new Problem(identityErrors.inviteInvalid);
      await id.audit.record(tx, { kind: inviteActivities.revoked, actor: by, subject: iv });
    });
  }

  /** Takes one use in `tx`, atomically; 404 invite.invalid for unknown, used, revoked and expired alike. */
  async function take(tx: Tx, token: string): Promise<Row> {
    const [r] = await tx
      .update(invite)
      .set({ usesLeft: sql`${invite.usesLeft} - 1` })
      .where(open(hashSecret(token)))
      .returning();
    if (!r) throw new Problem(identityErrors.inviteInvalid);
    return r;
  }

  function mount(app: OpenAPIHono, admin: (req: Request) => Promise<string>) {
    app.openapi(contract.listInvites, async (c) => {
      await admin(c.req.raw);
      return c.json({ items: await list() }, 200);
    });
    app.openapi(contract.createInvite, async (c) => {
      const by = await admin(c.req.raw);
      return c.json(await create(c.req.valid("json"), by, linkBase(settings, id.product.port, c.req.raw)), 201);
    });
    app.openapi(contract.revokeInvite, async (c) => {
      await revoke(c.req.valid("param").iv, await admin(c.req.raw));
      return c.body(null, 204);
    });

    app.openapi(contract.inspectInvite, async (c) => {
      door(id.clientAddress(c.req.raw));
      const [r] = await id.db.db
        .select({ i: invite, by: person.name })
        .from(invite)
        .leftJoin(person, eq(person.id, invite.createdBy))
        .where(open(hashSecret(c.req.valid("json").token)));
      if (!r) throw new Problem(identityErrors.inviteInvalid);
      return c.json(
        {
          serverName: serverName(settings.get<string>("server.name"), id.product.name),
          invitedBy: r.by,
          role: r.i.role,
          expiresAt: r.i.expiresAt.toISOString(),
          passwordAllowed: id.passwordAllowed(r.i.role),
        },
        200,
      );
    });

    app.openapi(contract.acceptInvite, async (c) => {
      const ip = id.clientAddress(c.req.raw);
      door(ip);
      const input = c.req.valid("json");
      const made = await id.db.db.transaction(async (tx) => {
        const r = await take(tx, input.token);
        // A problem thrown here rolls the use back too.
        if (input.password !== undefined && !id.passwordAllowed(r.role)) throw new Problem(identityErrors.passwordOff);
        const personId = await id.createPerson(tx, input);
        if (input.password !== undefined) await id.setPassword(tx, personId, input.password);
        const flags = r.flags as typeof DEFAULT_FLAGS;
        await access.set(
          tx,
          personId,
          { role: r.role, flags, libraries: r.libraries ?? null, disabled: false },
          r.createdBy ?? "system",
        );
        await id.audit.record(tx, { kind: inviteActivities.accepted, actor: personId, subject: r.id });
        return id.createSession(tx, personId, input.device, ip, "invite");
      });
      const me = await id.meBySession(made.deviceId);
      if (!me) throw new Problem(identityErrors.signInFailed);
      return c.json(signedIn(c, id, input.device, { token: made.token, me }), 200);
    });
  }

  return { list, create, revoke, mount };
}
