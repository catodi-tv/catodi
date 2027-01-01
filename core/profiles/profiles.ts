// The profiles core (spec.md): a person's profiles, kids mode, PIN with its throttle, language priorities. The active
// profile is a session attribute that core/identity keeps; this file decides it and tells identity.
import { requireGrownUp } from "@catodi/access";
import { type Audit, defineActivity } from "@catodi/audit";
import type { profiles as contract } from "@catodi/contract";
import { type IdentityCore, type Me, requireUnlocked } from "@catodi/identity";
import { newId } from "@catodi/ids";
import { kernelErrors, Problem } from "@catodi/kernel";
import type { Db } from "@catodi/kernel/db";
import { and, asc, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { profilesErrors } from "./errors.ts";
import { profile, profileDevice } from "./schema.ts";

export type Profile = z.infer<typeof contract.Profile>;
export type ProfileInput = z.infer<typeof contract.ProfileInput>;
export type DeviceDefault = z.infer<typeof contract.DeviceDefault>;
type Row = typeof profile.$inferSelect;

const none = z.object({});
export const activities = {
  created: defineActivity("profile.created", none),
  updated: defineActivity("profile.updated", none),
  deleted: defineActivity("profile.deleted", none),
};

const MAX = 8;
const PIN_TRIES = 5;
const PIN_WINDOW_MS = 15 * 60_000;

export type ProfilesDeps = {
  db: Db;
  identity: Pick<IdentityCore, "person" | "setProfile" | "refreshProfile">;
  audit: Audit;
  now?: () => number;
};

const out = (r: Row): Profile => ({
  id: r.id,
  name: r.name,
  kidsMaxAge: r.kidsMaxAge as Profile["kidsMaxAge"],
  hasPin: r.pinHash !== null,
  audioLanguages: r.audioLanguages,
  subtitleLanguages: r.subtitleLanguages,
  subtitleMode: r.subtitleMode,
  subtitleSize: r.subtitleSize,
  subtitleBox: r.subtitleBox,
  chips: r.chips,
  createdAt: r.createdAt.toISOString(),
});

/** Postgres unique violation on the per-person name index. Drizzle wraps the driver's error in `cause`. */
const nameClash = (err: unknown) => {
  const e = ((err as { cause?: unknown }).cause ?? err) as { code?: string; constraint_name?: string };
  return e.code === "23505" && e.constraint_name === "profile_name";
};

const invalid = (path: string, message: string) =>
  new Problem(kernelErrors.invalidInput, { issues: [{ path, message }] });

export function createProfiles(deps: ProfilesDeps) {
  const { db, identity, audit } = deps;
  const now = deps.now ?? Date.now;
  // ponytail: in memory, so a restart resets it; it only slows guesses, like identity's throttles.
  const wrongPins = new Map<string, { n: number; until: number }>();

  const rows = (personId: string) =>
    db.db.select().from(profile).where(eq(profile.personId, personId)).orderBy(asc(profile.createdAt), asc(profile.id));

  /** The person's profiles, oldest first; makes the first one when there is none. */
  async function listRows(personId: string): Promise<Row[]> {
    const found = await rows(personId);
    if (found.length) return found;
    const p = await identity.person(personId);
    if (!p) throw new Problem(profilesErrors.notFound);
    await db.db
      .insert(profile)
      .values({
        id: newId("pr", now()),
        personId,
        name: p.name.slice(0, 30).trim(),
        kidsMaxAge: null,
        pinHash: null,
        audioLanguages: [p.language],
        subtitleLanguages: [],
        subtitleMode: "foreign",
        chips: [],
        createdAt: new Date(now()),
      })
      .onConflictDoNothing(); // a parallel first call made it already
    return rows(personId);
  }

  async function own(me: Me, id: string): Promise<Row> {
    const [r] = await db.db
      .select()
      .from(profile)
      .where(and(eq(profile.id, id), eq(profile.personId, me.person.id)));
    if (!r) throw new Problem(profilesErrors.notFound);
    return r;
  }

  /** Kids profiles hold no PIN; the person's first profile stays grown-up, as sessions with none selected use it. */
  async function pinHashFor(me: Me, input: ProfileInput, kids: number | null, current: string | null) {
    if (kids !== null) {
      if (input.pin) throw invalid("pin", "a kids profile has no PIN");
      return null;
    }
    if (input.pin === undefined) return current;
    return input.pin === null ? null : Bun.password.hash(input.pin, "argon2id");
  }

  async function create(me: Me, input: ProfileInput & { name: string }): Promise<Profile> {
    // A locked (shared demo) account changes no profile: one visitor would rename, PIN-lock or delete the others'.
    requireUnlocked(me);
    requireGrownUp(me);
    const before = await listRows(me.person.id);
    // Strictly after the newest, so "oldest first" holds even within one millisecond.
    const createdAt = new Date(Math.max(now(), (before.at(-1)?.createdAt.getTime() ?? 0) + 1));
    const kids = input.kidsMaxAge ?? null;
    const pinHash = await pinHashFor(me, input, kids, null);
    const person = await identity.person(me.person.id);
    try {
      return await db.db.transaction(async (tx) => {
        const existing = await tx
          .select({ id: profile.id })
          .from(profile)
          .where(eq(profile.personId, me.person.id))
          .for("update");
        if (existing.length >= MAX) throw new Problem(profilesErrors.tooMany);
        const audio = input.audioLanguages ?? [person?.language ?? me.person.language];
        const [r] = await tx
          .insert(profile)
          .values({
            id: newId("pr", now()),
            personId: me.person.id,
            name: input.name,
            kidsMaxAge: kids,
            pinHash,
            audioLanguages: audio,
            subtitleLanguages: input.subtitleLanguages ?? [],
            subtitleMode: input.subtitleMode ?? "foreign",
            subtitleSize: input.subtitleSize,
            subtitleBox: input.subtitleBox,
            chips: input.chips ?? [],
            createdAt: createdAt,
          })
          .returning();
        if (!r) throw new Error("profile insert returned nothing");
        await audit.record(tx, { kind: activities.created, actor: me.person.id, subject: r.id });
        return out(r);
      });
    } catch (err) {
      throw nameClash(err) ? new Problem(profilesErrors.nameTaken) : err;
    }
  }

  async function update(me: Me, id: string, input: ProfileInput): Promise<Profile> {
    requireUnlocked(me);
    // The subtitle look is a display choice: a kids profile may change it on itself (from the player's menu).
    const look = Object.keys(input).every((k) => k === "subtitleSize" || k === "subtitleBox");
    if (!look || me.profile?.id !== id) requireGrownUp(me);
    const r = await own(me, id);
    const kids = input.kidsMaxAge === undefined ? r.kidsMaxAge : input.kidsMaxAge;
    if (kids !== null) {
      const [first] = await rows(me.person.id);
      if (first?.id === id) throw new Problem(profilesErrors.firstGrownUp);
    }
    const pinHash = await pinHashFor(me, input, kids, r.pinHash);
    const { pin: _, ...plain } = input;
    let next: Row | undefined;
    try {
      next = await db.db.transaction(async (tx) => {
        const [u] = await tx
          .update(profile)
          .set({ ...plain, kidsMaxAge: kids, pinHash })
          .where(eq(profile.id, id))
          .returning();
        await audit.record(tx, { kind: activities.updated, actor: me.person.id, subject: id });
        return u;
      });
    } catch (err) {
      throw nameClash(err) ? new Problem(profilesErrors.nameTaken) : err;
    }
    if (!next) throw new Problem(profilesErrors.notFound);
    if (kids !== r.kidsMaxAge) await identity.refreshProfile(id, kids);
    return out(next);
  }

  async function remove(me: Me, id: string): Promise<void> {
    requireUnlocked(me);
    requireGrownUp(me);
    await own(me, id);
    await db.db.transaction(async (tx) => {
      const all = await tx
        .select({ id: profile.id, kidsMaxAge: profile.kidsMaxAge })
        .from(profile)
        .where(eq(profile.personId, me.person.id))
        .orderBy(asc(profile.createdAt), asc(profile.id))
        .for("update");
      if (all.length <= 1) throw new Problem(profilesErrors.last);
      const rest = all.filter((p) => p.id !== id);
      if (rest[0]?.kidsMaxAge != null) throw new Problem(profilesErrors.firstGrownUp);
      await tx.delete(profile).where(eq(profile.id, id));
      await audit.record(tx, { kind: activities.deleted, actor: me.person.id, subject: id });
    });
    await identity.refreshProfile(id, "deleted");
  }

  /** At most PIN_TRIES wrong PINs per profile per window, then 429 until it ends; a right PIN is refused too. */
  async function checkPin(r: Row, pin: string | undefined) {
    if (!r.pinHash) return;
    if (!pin) throw new Problem(profilesErrors.pinRequired);
    const t = now();
    let w = wrongPins.get(r.id);
    if (!w || w.until <= t) {
      w = { n: 0, until: t + PIN_WINDOW_MS };
      wrongPins.set(r.id, w);
    }
    if (w.n >= PIN_TRIES) throw new Problem(profilesErrors.pinThrottled);
    // Count before the slow verify so a parallel burst cannot all pass the check; a right PIN gives its slot back.
    w.n++;
    if (await Bun.password.verify(pin, r.pinHash)) {
      w.n--;
      return;
    }
    throw new Problem(profilesErrors.pinWrong);
  }

  async function select(me: Me, id: string, pin: string | undefined): Promise<Profile> {
    const r = await own(me, id);
    await checkPin(r, pin);
    await identity.setProfile(me.deviceId, r.id, r.kidsMaxAge);
    return out(r);
  }

  const outDevice = (r: typeof profileDevice.$inferSelect): DeviceDefault => ({
    device: r.device,
    deviceName: r.deviceName,
    profileId: r.profileId,
    updatedAt: r.updatedAt.toISOString(),
  });

  /** The person's devices with a default profile, newest change first. */
  async function deviceDefaults(personId: string): Promise<DeviceDefault[]> {
    const found = await db.db
      .select()
      .from(profileDevice)
      .where(eq(profileDevice.personId, personId))
      .orderBy(desc(profileDevice.updatedAt));
    return found.map(outDevice);
  }

  /**
   * Makes `profileId` the profile `device` opens at sign-in (D20). Only the person's own profiles; the picker is
   * skipped, a PIN still asked (the clients select it as usual). Deleting the profile clears it (foreign key).
   */
  async function setDeviceDefault(personId: string, device: string, profileId: string, deviceName: string) {
    const [p] = await db.db
      .select({ id: profile.id })
      .from(profile)
      .where(and(eq(profile.id, profileId), eq(profile.personId, personId)));
    if (!p) throw new Problem(profilesErrors.notFound);
    const values = { personId, device, deviceName, profileId, updatedAt: new Date(now()) };
    const [r] = await db.db
      .insert(profileDevice)
      .values(values)
      .onConflictDoUpdate({ target: [profileDevice.personId, profileDevice.device], set: values })
      .returning();
    if (!r) throw new Error("profile_device upsert returned nothing");
    return outDevice(r);
  }

  async function clearDeviceDefault(personId: string, device: string): Promise<void> {
    await db.db
      .delete(profileDevice)
      .where(and(eq(profileDevice.personId, personId), eq(profileDevice.device, device)));
  }

  return {
    deviceDefaults,
    setDeviceDefault,
    clearDeviceDefault,
    list: async (personId: string) => (await listRows(personId)).map(out),
    async active(me: Me): Promise<Profile> {
      const all = await listRows(me.person.id);
      const chosen = me.profile && all.find((p) => p.id === me.profile?.id);
      return out(chosen ?? (all[0] as Row));
    },
    async languages(profileId: string) {
      const [r] = await db.db.select().from(profile).where(eq(profile.id, profileId));
      if (!r) throw new Problem(profilesErrors.notFound);
      return { audioLanguages: r.audioLanguages, subtitleLanguages: r.subtitleLanguages, subtitleMode: r.subtitleMode };
    },
    async textLanguages(): Promise<string[]> {
      const rows = await db.sql<{ l: string }[]>`
        select language as l from person union select jsonb_array_elements_text(audio_languages) from profile`;
      return rows.map((r) => r.l);
    },
    create,
    update,
    remove,
    select,
  };
}

export type ProfilesCore = ReturnType<typeof createProfiles>;
