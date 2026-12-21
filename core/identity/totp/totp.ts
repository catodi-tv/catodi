// TOTP and recovery codes (auth spec §18), written from RFC 4226 (HOTP) and RFC 6238 (TOTP): HMAC-SHA-1, 6 digits,
// 30-second steps, the current step ±1. A step that once worked is spent for that person, so a code works once.
// Recovery codes are sign-in only; the step-up helper takes the authenticator code alone.
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { type Audit, defineActivity } from "@catodi/audit";
import { Problem } from "@catodi/kernel";
import type { Db } from "@catodi/kernel/db";
import type { Tokenbox } from "@catodi/tokenbox";
import { and, eq, gt, isNotNull, sql } from "drizzle-orm";
import { z } from "zod";
import { identityErrors } from "../defs.ts";
import { totp } from "../schema.ts";
import { MINUTE, nameThrottle } from "../throttle.ts";

export const STEP_S = 30;
const DIGITS = 6;
/** How long an enrolment waits for its first code. */
export const ENROL_MS = 10 * MINUTE;
const RECOVERY_CODES = 10;

const none = z.object({});
export const totpActivities = {
  turnedOn: defineActivity("totp.turned-on", none),
  turnedOff: defineActivity("totp.turned-off", none),
  reset: defineActivity("totp.reset", none),
  recoveryUsed: defineActivity("totp.recovery-used", none),
  recoveryRenewed: defineActivity("totp.recovery-renewed", none),
};

/** RFC 4226 §5.3: HMAC-SHA-1 of the 8-byte counter, dynamic truncation, the last `digits` decimal digits. */
export function hotp(key: Uint8Array, counter: number, digits = DIGITS): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac("sha1", key).update(msg).digest();
  const off = (h[19] ?? 0) & 0xf;
  const bin = (h.readUInt32BE(off) & 0x7fffffff) % 10 ** digits;
  return String(bin).padStart(digits, "0");
}

/** RFC 6238: the step of a Unix time in milliseconds. */
export const stepAt = (ms: number) => Math.floor(ms / 1000 / STEP_S);

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** RFC 4648 base32 without padding (what authenticator apps take). */
export function base32(bytes: Uint8Array): string {
  let out = "";
  let bits = 0;
  let acc = 0;
  for (const b of bytes) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(acc >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits) out += B32[(acc << (5 - bits)) & 31];
  return out;
}

export function fromBase32(s: string): Uint8Array {
  const out: number[] = [];
  let bits = 0;
  let acc = 0;
  for (const ch of s) {
    acc = ((acc << 5) | B32.indexOf(ch)) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      out.push((acc >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Uint8Array.from(out);
}

const CROCKFORD = "0123456789abcdefghjkmnpqrstvwxyz";
/** `xxxxx-xxxxx`: 50 random bits in Crockford base32, lowercase. */
export function recoveryCode(): string {
  const r = crypto.getRandomValues(new Uint8Array(10));
  const s = Array.from(r, (b) => CROCKFORD[b & 31]).join("");
  return `${s.slice(0, 5)}-${s.slice(5)}`;
}
/** High-entropy, so a plain SHA-256 (spec §18); input trimmed and lowercased. */
export const recoveryHash = (code: string) => createHash("sha256").update(code.trim().toLowerCase()).digest("hex");

const same = (a: string, b: string) => timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * The step among now-1, now, now+1 whose code is `code` and which is newer than `after`; null when none. Every
 * candidate is compared (constant time, no early exit).
 */
export function matchStep(key: Uint8Array, code: string, nowMs: number, after: number | null): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const t = stepAt(nowMs);
  let found: number | null = null;
  for (const s of [t - 1, t, t + 1]) if (same(hotp(key, s), code) && (after === null || s > after)) found ??= s;
  return found;
}

/** `issuer`: the product's name, what an authenticator app shows (Catodi, Catodi Music). */
export type TotpDeps = { db: Db; audit: Audit; tokenbox: Tokenbox; now: () => number; issuer: string };

/** The Key URI an authenticator reads (Google Authenticator's Key Uri Format): `issuer:name` label, issuer again. */
export const otpauthUrl = (issuer: string, name: string, secret: string) =>
  `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(name)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}`;
export type TotpState = { on: boolean; recoveryCodesLeft: number };
export type Factor = { totpCode?: string; recoveryCode?: string };

export function createTotp({ db, audit, tokenbox, now, issuer }: TotpDeps) {
  const at = () => new Date(now());
  // 5 wrong per person in 15 minutes, then one try a minute (auth spec §12): the name throttle's rule, per person.
  const wrong = nameThrottle(now);
  const bound = (personId: string) => `totp:${personId}`;

  const row = async (personId: string) => (await db.db.select().from(totp).where(eq(totp.personId, personId)))[0];

  async function state(personId: string): Promise<TotpState> {
    const r = await row(personId);
    return r?.enabledAt
      ? { on: true, recoveryCodesLeft: r.recoveryHashes.length }
      : { on: false, recoveryCodesLeft: 0 };
  }

  /** Whether the person has TOTP on. */
  const isOn = async (personId: string) => !!(await row(personId))?.enabledAt;

  /**
   * Checks an authenticator code of a person with TOTP on and spends its step. Throttled per person; a wrong code
   * counts. false for a wrong, reused or out-of-window code.
   */
  async function check(personId: string, code: string): Promise<boolean> {
    wrong.take(personId);
    const r = await row(personId);
    const plain = r?.secret && r.enabledAt ? tokenbox.open(r.secret, bound(personId)) : undefined;
    const step = plain ? matchStep(fromBase32(plain), code, now(), r?.lastStep ?? null) : null;
    // One conditional update: two requests with the same code cannot both spend it.
    const spent =
      step !== null &&
      (
        await db.db
          .update(totp)
          .set({ lastStep: step })
          .where(
            and(
              eq(totp.personId, personId),
              sql`(${totp.lastStep} is null or ${totp.lastStep} < ${step})`,
              isNotNull(totp.enabledAt),
            ),
          )
          .returning({ p: totp.personId })
      ).length > 0;
    if (spent) wrong.clear(personId);
    return spent;
  }

  /** Spends one recovery code; false when it is not one of the person's. Throttled like a code. */
  async function useRecovery(personId: string, code: string): Promise<boolean> {
    wrong.take(personId);
    const h = recoveryHash(code);
    const done = await db.db.transaction(async (tx) => {
      const [r] = await tx
        .update(totp)
        .set({ recoveryHashes: sql`array_remove(${totp.recoveryHashes}, ${h})` })
        .where(and(eq(totp.personId, personId), isNotNull(totp.enabledAt), sql`${h} = any(${totp.recoveryHashes})`))
        .returning({ p: totp.personId });
      if (r) await audit.record(tx, { kind: totpActivities.recoveryUsed, actor: personId, subject: personId });
      return !!r;
    });
    if (done) wrong.clear(personId);
    return done;
  }

  /**
   * The second factor of a password sign-in (or a mailed recovery redeem): nothing when TOTP is off; otherwise a right
   * `totpCode` or `recoveryCode`, else 401 auth.totp-required (none given) or auth.totp-invalid.
   */
  async function signInFactor(personId: string, f: Factor): Promise<void> {
    if (!(await isOn(personId))) return;
    if (!f.totpCode && !f.recoveryCode) throw new Problem(identityErrors.totpRequired);
    const ok = f.totpCode ? await check(personId, f.totpCode) : await useRecovery(personId, f.recoveryCode ?? "");
    if (!ok) throw new Problem(identityErrors.totpInvalid);
  }

  /** A new secret waiting 10 minutes for its first code; 409 auth.totp-on when TOTP is on. */
  async function start(personId: string, name: string) {
    if (await isOn(personId)) throw new Problem(identityErrors.totpOn);
    const secret = base32(crypto.getRandomValues(new Uint8Array(20)));
    const until = new Date(now() + ENROL_MS);
    const pending = { pendingSecret: tokenbox.seal(secret, bound(personId)), pendingUntil: until };
    await db.db
      .insert(totp)
      .values({ personId, ...pending })
      .onConflictDoUpdate({ target: totp.personId, set: pending });
    return {
      secret,
      otpauthUrl: otpauthUrl(issuer, name, secret),
      expiresAt: until.toISOString(),
    };
  }

  const freshCodes = () => {
    const codes = Array.from({ length: RECOVERY_CODES }, recoveryCode);
    return { codes, hashes: codes.map(recoveryHash) };
  };

  /** The first right code turns TOTP on and answers the ten recovery codes once. */
  async function confirm(personId: string, code: string): Promise<{ codes: string[] }> {
    wrong.take(personId);
    const r = await row(personId);
    if (r?.enabledAt) throw new Problem(identityErrors.totpOn);
    if (!r?.pendingSecret || !r.pendingUntil || r.pendingUntil.getTime() <= now())
      throw new Problem(identityErrors.totpNotStarted);
    const plain = tokenbox.open(r.pendingSecret, bound(personId));
    const step = plain ? matchStep(fromBase32(plain), code, now(), null) : null;
    if (step === null) throw new Problem(identityErrors.totpInvalid);
    wrong.clear(personId);
    const { codes, hashes } = freshCodes();
    const on = await db.db.transaction(async (tx) => {
      const [done] = await tx
        .update(totp)
        .set({
          secret: r.pendingSecret,
          pendingSecret: null,
          pendingUntil: null,
          enabledAt: at(),
          lastStep: step,
          recoveryHashes: hashes,
        })
        .where(
          and(eq(totp.personId, personId), eq(totp.pendingSecret, r.pendingSecret ?? ""), gt(totp.pendingUntil, at())),
        )
        .returning({ p: totp.personId });
      if (done) await audit.record(tx, { kind: totpActivities.turnedOn, actor: personId, subject: personId });
      return !!done;
    });
    if (!on) throw new Problem(identityErrors.totpNotStarted);
    return { codes };
  }

  /** Turns TOTP off (own, or an admin's reset); secret and recovery codes go. Signs no device out. */
  async function turnOff(personId: string, by: string) {
    await db.db.transaction(async (tx) => {
      const gone = await tx.delete(totp).where(eq(totp.personId, personId)).returning({ on: totp.enabledAt });
      if (gone[0]?.on)
        await audit.record(tx, {
          kind: by === personId ? totpActivities.turnedOff : totpActivities.reset,
          actor: by,
          subject: personId,
        });
    });
  }

  /** Ten new recovery codes; the old set stops working. 409 auth.totp-not-started when TOTP is off. */
  async function renew(personId: string): Promise<{ codes: string[] }> {
    const { codes, hashes } = freshCodes();
    await db.db.transaction(async (tx) => {
      const [r] = await tx
        .update(totp)
        .set({ recoveryHashes: hashes })
        .where(and(eq(totp.personId, personId), isNotNull(totp.enabledAt)))
        .returning({ p: totp.personId });
      if (!r) throw new Problem(identityErrors.totpNotStarted);
      await audit.record(tx, { kind: totpActivities.recoveryRenewed, actor: personId, subject: personId });
    });
    return { codes };
  }

  return { state, isOn, check, useRecovery, signInFactor, start, confirm, turnOff, renew };
}

export type Totp = ReturnType<typeof createTotp>;
