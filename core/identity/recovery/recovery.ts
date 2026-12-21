// Account recovery (auth spec §11): a forgot-password mail when mail is set up, and an admin's one-time link. Both
// sign one device in; redeeming may set a new password.
import { defineActivity } from "@catodi/audit";
import { identity as contract } from "@catodi/contract";
import { hashSecret } from "@catodi/ids";
import { Problem } from "@catodi/kernel";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { identityErrors } from "../defs.ts";
import { activities } from "../identity.ts";
import type { TokenDoor } from "../invites/invites.ts";
import { signedIn } from "../routes.ts";
import { person, recoveryToken } from "../schema.ts";
import { linkBase, type OnboardingDeps, randomToken } from "../setup/setup.ts";
import { limiter, MINUTE, throttleKey } from "../throttle.ts";

const HOUR = 60 * MINUTE;
export const MAIL_MS = HOUR;
export const LINK_MS = 24 * HOUR;

const none = z.object({});
export const recoveryActivities = {
  mailed: defineActivity("recovery.mailed", none),
  linkCreated: defineActivity("recovery.link-created", none),
  redeemed: defineActivity("recovery.redeemed", none),
};

export function createRecovery(deps: OnboardingDeps, door: TokenDoor) {
  const { id, access, settings, mail, log } = deps;
  const at = () => new Date(id.now());
  const perIp = limiter(5, HOUR, id.now);
  const perPerson = limiter(3, HOUR, id.now);

  /** A token row in `tx`-less form; the URL holds the token once. */
  async function make(personId: string, madeBy: string, ms: number, base: string) {
    const token = randomToken();
    const expiresAt = new Date(id.now() + ms);
    await id.db.db.transaction(async (tx) => {
      await tx
        .insert(recoveryToken)
        .values({ tokenHash: hashSecret(token), personId, madeBy, createdAt: at(), expiresAt });
      await id.audit.record(tx, {
        kind: madeBy === "mail" ? recoveryActivities.mailed : recoveryActivities.linkCreated,
        actor: madeBy === "mail" ? personId : madeBy,
        subject: personId,
      });
    });
    return { url: `${base}/recover#t=${token}`, expiresAt: expiresAt.toISOString() };
  }

  // The forgot-password work runs after the answer: a known name must not take longer than an unknown one.
  let inflight: Promise<unknown> = Promise.resolve();

  /**
   * Forgot password. Always quiet: the caller answers 202 before any lookup. Mails only when mail is set up, the
   * mode is not blocked, and the named person has an e-mail, may use a password and is under 3 mails an hour.
   * The link always starts at the public URL, never at the request's Host header (reset-link poisoning).
   */
  function request(name: string, ip: string) {
    perIp(throttleKey(ip));
    const work = (async () => {
      if (!mail.configured() || settings.get<string>("auth.passwordMode") === "blocked") return;
      const [p] = await id.db.db
        .select()
        .from(person)
        .where(eq(sql`lower(${person.name})`, name.trim().toLowerCase()));
      if (!p?.email || p.locked) return;
      const a = await access.get(p.id);
      if (a.disabled || !id.passwordAllowed(a.role)) return;
      try {
        perPerson(p.id);
      } catch {
        return;
      }
      const link = await make(p.id, "mail", MAIL_MS, linkBase(settings, id.product.port));
      await mail.send({ to: p.email, kind: "recovery", params: { link: link.url }, language: p.language });
    })().catch(() => log("warn", "recovery mail not sent"));
    inflight = Promise.all([inflight, work]);
  }

  /** Admin: a 24-hour link for `personId`. Works in every password mode. */
  async function adminLink(personId: string, by: string, base: string) {
    if (!(await id.person(personId))) throw new Problem(identityErrors.personNotFound);
    return make(personId, by, LINK_MS, base);
  }

  function mount(app: OpenAPIHono, admin: (req: Request) => Promise<string>) {
    app.openapi(contract.requestRecovery, async (c) => {
      request(c.req.valid("json").name, id.clientAddress(c.req.raw));
      return c.body(null, 202);
    });

    app.openapi(contract.createRecoveryLink, async (c) => {
      const by = await admin(c.req.raw);
      return c.json(await adminLink(c.req.valid("param").us, by, linkBase(settings, id.product.port, c.req.raw)), 201);
    });

    app.openapi(contract.redeemRecovery, async (c) => {
      const ip = id.clientAddress(c.req.raw);
      door(ip);
      const input = c.req.valid("json");
      const made = await id.db.db.transaction(async (tx) => {
        const [r] = await tx
          .update(recoveryToken)
          .set({ usedAt: at() })
          .where(
            and(
              eq(recoveryToken.tokenHash, hashSecret(input.token)),
              isNull(recoveryToken.usedAt),
              gt(recoveryToken.expiresAt, at()),
            ),
          )
          .returning();
        if (!r) throw new Problem(identityErrors.recoveryInvalid);
        const a = await access.get(r.personId);
        if (a.disabled) throw new Problem(identityErrors.recoveryInvalid);
        // A problem thrown here rolls the redemption back, so the link still works without the password. Before the
        // second factor: a code or recovery code is spent in its own transaction, so a refused redeem must not reach it.
        if (input.password !== undefined) {
          if (!id.passwordAllowed(a.role)) throw new Problem(identityErrors.passwordOff);
          const [p] = await tx.select({ locked: person.locked }).from(person).where(eq(person.id, r.personId));
          if (p?.locked) throw new Problem(identityErrors.accountLocked);
        }
        // Mail alone is one factor (auth spec §11): a mailed link of a person with TOTP needs a code too. A refusal
        // rolls the redemption back, so the link keeps working until it expires. An admin's link needs none.
        if (r.madeBy === "mail")
          await id.passwordFactor(r.personId, { totpCode: input.totpCode, recoveryCode: input.recoveryCode });
        if (input.password !== undefined) {
          await id.setPassword(tx, r.personId, input.password);
          await id.audit.record(tx, { kind: activities.passwordChanged, actor: r.personId, subject: r.personId });
        }
        await id.audit.record(tx, { kind: recoveryActivities.redeemed, actor: r.personId, subject: r.personId });
        return { personId: r.personId, ...(await id.createSession(tx, r.personId, input.device, ip, "recovery")) };
      });
      // A new password ends every other session, as a password change does.
      if (input.password !== undefined) await id.revokeSessions(made.personId, { except: made.deviceId });
      const me = await id.meBySession(made.deviceId);
      if (!me) throw new Problem(identityErrors.signInFailed);
      return c.json(signedIn(c, id, input.device, { token: made.token, me }), 200);
    });
  }

  /** Resolves once every forgot-password request so far has finished its background work (tests). */
  const settled = () => inflight.then(() => {});

  return { request, adminLink, mount, settled };
}
