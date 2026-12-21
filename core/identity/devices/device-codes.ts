// TV device codes (auth spec §10, after RFC 8628 with an 8-digit user code): the TV shows a code and polls; a
// signed-in phone or the /link page approves it, which decides whose account the TV gets.
import { requireGrownUp } from "@catodi/access";
import { defineActivity } from "@catodi/audit";
import { identity as contract } from "@catodi/contract";
import { hashSecret, newSecret, parseSecret } from "@catodi/ids";
import { Problem } from "@catodi/kernel";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { and, asc, count, eq, gt, inArray, lte } from "drizzle-orm";
import { z } from "zod";
import { identityErrors } from "../defs.ts";
import { signedIn } from "../routes.ts";
import { deviceCode } from "../schema.ts";
import { linkBase, type OnboardingDeps } from "../setup/setup.ts";
import { limiter, MINUTE, throttleKey } from "../throttle.ts";

export const CODE_MS = 10 * MINUTE;
export const INTERVAL_S = 5;
/** Waiting codes at most; a new one pushes out the oldest unanswered one. */
export const MAX_WAITING = 200;

export const deviceCodeActivities = {
  approved: defineActivity("device-code.approved", z.object({})),
  denied: defineActivity("device-code.denied", z.object({})),
};

/** 8 random digits from a CSPRNG, without modulo bias. */
export function newCode(): string {
  const n = new Uint32Array(1);
  do crypto.getRandomValues(n);
  while ((n[0] ?? 0) >= 4_200_000_000);
  return String((n[0] ?? 0) % 100_000_000).padStart(8, "0");
}

export function createDeviceCodes(deps: OnboardingDeps) {
  const { id, settings } = deps;
  const at = () => new Date(id.now());
  const limits = {
    startIp: limiter(10, MINUTE, id.now),
    startServer: limiter(60, MINUTE, id.now),
    pollIp: limiter(120, MINUTE, id.now),
    person: limiter(20, MINUTE, id.now),
  };
  const pending = (code: string) =>
    and(eq(deviceCode.code, code), eq(deviceCode.state, "pending"), gt(deviceCode.expiresAt, at()));

  async function start(device: { name: string; platform: string; appVersion: string }, ip: string, base: string) {
    limits.startIp(throttleKey(ip));
    limits.startServer("server");
    const pollToken = newSecret("d");
    const expiresAt = new Date(id.now() + CODE_MS);
    const code = await id.db.db.transaction(async (tx) => {
      await tx.delete(deviceCode).where(lte(deviceCode.expiresAt, at()));
      const [waiting] = await tx.select({ n: count() }).from(deviceCode).where(eq(deviceCode.state, "pending"));
      const over = (waiting?.n ?? 0) - MAX_WAITING + 1;
      if (over > 0) {
        const oldest = tx
          .select({ code: deviceCode.code })
          .from(deviceCode)
          .where(eq(deviceCode.state, "pending"))
          .orderBy(asc(deviceCode.createdAt))
          .limit(over);
        await tx.delete(deviceCode).where(inArray(deviceCode.code, oldest));
      }
      // A clash with a waiting code is one in 500 000 at the cap; draw again.
      for (;;) {
        const code = newCode();
        const made = await tx
          .insert(deviceCode)
          .values({
            code,
            pollHash: hashSecret(pollToken),
            deviceName: device.name,
            platform: device.platform as typeof deviceCode.$inferInsert.platform,
            appVersion: device.appVersion.slice(0, 40),
            createdAt: at(),
            expiresAt,
          })
          .onConflictDoNothing()
          .returning({ code: deviceCode.code });
        if (made.length) return code;
      }
    });
    return {
      code,
      pollToken,
      // The app's approval page (board ApprovePhone); /link stays the no-JavaScript fallback a person can type.
      verificationUrl: `${base}/approve-tv?code=${code}`,
      expiresAt: expiresAt.toISOString(),
      intervalS: INTERVAL_S,
    };
  }

  /** The device waiting behind a code; 404 device-code.invalid for unknown, decided and expired alike. */
  async function lookup(code: string) {
    const [r] = await id.db.db.select().from(deviceCode).where(pending(code));
    if (!r) throw new Problem(identityErrors.deviceCodeInvalid);
    return { code: r.code, name: r.deviceName, platform: r.platform, expiresAt: r.expiresAt.toISOString() };
  }

  /** Decides a waiting code once (one conditional update). The caller has done the step-up for an approval. */
  async function decide(code: string, personId: string, approve: boolean) {
    await id.db.db.transaction(async (tx) => {
      const done = await tx
        .update(deviceCode)
        .set(approve ? { state: "approved", approvedBy: personId } : { state: "denied" })
        .where(pending(code))
        .returning({ code: deviceCode.code });
      if (!done.length) throw new Problem(identityErrors.deviceCodeInvalid);
      await id.audit.record(tx, {
        kind: approve ? deviceCodeActivities.approved : deviceCodeActivities.denied,
        actor: personId,
      });
    });
  }

  /** Per person: lookups, approvals and denials together, 20 a minute. */
  const perPerson = (personId: string) => limits.person(personId);

  function mount(app: OpenAPIHono) {
    app.openapi(contract.startDeviceCode, async (c) => {
      const ip = id.clientAddress(c.req.raw);
      return c.json(await start(c.req.valid("json").device, ip, linkBase(settings, id.product.port, c.req.raw)), 201);
    });

    app.openapi(contract.pollDeviceCode, async (c) => {
      const ip = id.clientAddress(c.req.raw);
      limits.pollIp(throttleKey(ip));
      const token = c.req.valid("json").pollToken;
      const expired = { state: "expired" as const };
      if (parseSecret(token) !== "d") return c.json(expired, 200);
      const hash = hashSecret(token);
      const [r] = await id.db.db.select().from(deviceCode).where(eq(deviceCode.pollHash, hash));
      if (!r || (r.state !== "approved" && r.expiresAt <= at())) return c.json(expired, 200);
      if (r.state === "pending") return c.json({ state: "pending" as const }, 200);
      if (r.state === "denied") {
        await id.db.db.delete(deviceCode).where(eq(deviceCode.pollHash, hash));
        return c.json({ state: "denied" as const }, 200);
      }
      // Approved: the session comes once; the poll that deletes the row gets it.
      const device = { name: r.deviceName, platform: r.platform, appVersion: r.appVersion };
      const made = await id.db.db.transaction(async (tx) => {
        const [taken] = await tx
          .delete(deviceCode)
          .where(and(eq(deviceCode.pollHash, hash), eq(deviceCode.state, "approved")))
          .returning();
        if (!taken?.approvedBy) return null;
        return id.createSession(tx, taken.approvedBy, device, ip, "device-code");
      });
      const me = made && (await id.meBySession(made.deviceId));
      if (!made || !me) return c.json(expired, 200);
      return c.json({ state: "approved" as const, signedIn: signedIn(c, id, device, { token: made.token, me }) }, 200);
    });

    app.openapi(contract.getDeviceCode, async (c) => {
      const me = await id.requireMe(c.req.raw);
      perPerson(me.person.id);
      return c.json(await lookup(c.req.valid("param").code), 200);
    });

    app.openapi(contract.approveDeviceCode, async (c) => {
      const me = await id.requireMe(c.req.raw);
      // A kids profile approving a TV would hand it a session without a profile, past the PIN (W1.10 review).
      requireGrownUp(me);
      perPerson(me.person.id);
      await id.stepUp(me, c.req.valid("json"));
      await decide(c.req.valid("param").code, me.person.id, true);
      return c.body(null, 204);
    });

    app.openapi(contract.denyDeviceCode, async (c) => {
      const me = await id.requireMe(c.req.raw);
      perPerson(me.person.id);
      await decide(c.req.valid("param").code, me.person.id, false);
      return c.body(null, 204);
    });
  }

  return { start, lookup, decide, perPerson, mount };
}

export type DeviceCodes = ReturnType<typeof createDeviceCodes>;
