// Identity's HTTP routes (packages/contract/core/identity.ts); the proxy routes are in proxy.ts; setup, invites,
// device codes and recovery in their own folders.
import { requireGrownUp } from "@catodi/access";
import { identity as contract } from "@catodi/contract";
import { Problem } from "@catodi/kernel";
import type { OpenAPIHono } from "@hono/zod-openapi";
import type { Context } from "hono";
import { deleteCookie, setCookie } from "hono/cookie";
import { identityErrors, requireUnlocked } from "./defs.ts";
import { activities, type DeviceIn, type IdentityCore, type Me, SESSION_COOKIE } from "./identity.ts";
import { mountProxyRoutes } from "./proxy.ts";

export type App = OpenAPIHono;

/** The response of a sign-in: web gets the cookie, every other platform the token in the body (auth spec §7). */
export function signedIn(c: Context, id: IdentityCore, device: DeviceIn, s: { token: string; me: Me }) {
  if (device.platform !== "web") return { token: s.token, me: s.me };
  setCookie(c, SESSION_COOKIE, s.token, {
    httpOnly: true,
    sameSite: "Lax",
    path: "/",
    secure: id.secureCookie(c.req.raw),
    maxAge: 180 * 24 * 3600,
  });
  return { me: s.me };
}

export function mountIdentityRoutes(app: App, id: IdentityCore, admin: (me: Me) => void) {
  const me = (c: Context) => id.requireMe(c.req.raw);
  const asAdmin = async (c: Context) => {
    const m = await me(c);
    admin(m);
    return m;
  };
  const ip = (c: Context) => id.clientAddress(c.req.raw);

  // A throttled answer carries Retry-After (auth spec §12).
  app.use("/api/v1/*", async (c, next) => {
    await next();
    const e = c.error;
    if (e instanceof Problem && e.def === identityErrors.throttled)
      c.res.headers.set("retry-after", String(e.params.retryAfterS));
  });

  app.openapi(contract.signInMethods, async (c) => c.json(await id.methods(c.req.raw), 200));

  app.openapi(contract.signInWithPassword, async (c) => {
    const { name, password, device, totpCode, recoveryCode } = c.req.valid("json");
    const personId = await id.checkPassword(name, password, ip(c));
    // After the full password check, so unknown and wrong still look the same (rule 7).
    await id.passwordFactor(personId, { totpCode, recoveryCode });
    return c.json(signedIn(c, id, device, await id.signIn(personId, device, ip(c), "password")), 200);
  });

  mountProxyRoutes(app, id);

  app.openapi(contract.exchangeCode, async (c) => {
    const { code, codeVerifier, device } = c.req.valid("json");
    const { personId, via } = id.redeemCode(code, codeVerifier, ip(c));
    return c.json(signedIn(c, id, device, await id.signIn(personId, device, ip(c), via)), 200);
  });

  app.openapi(contract.signOut, async (c) => {
    const m = await me(c);
    await id.revokeDevice(m.deviceId, m.person.id, m.person.id, true);
    deleteCookie(c, SESSION_COOKIE, { path: "/" });
    return c.body(null, 204);
  });

  app.openapi(contract.getMe, async (c) => {
    const m = await id.resolveMe(c.req.raw); // not requireMe: the saved language, whatever the app shows
    if (!m) throw new Problem(identityErrors.signInRequired);
    return c.json(m, 200);
  });

  app.openapi(contract.updateMe, async (c) => {
    const m = await me(c);
    const { totpCode, ...change } = c.req.valid("json");
    // A locked (shared) account keeps its name, the sign-in name, and its recovery e-mail; the language is per visitor.
    if (change.name !== undefined || change.email !== undefined) requireUnlocked(m);
    // The recovery e-mail can reset the password: a new one takes the password change's checks.
    if (change.email !== undefined && change.email !== m.person.email) {
      requireGrownUp(m);
      await id.stepUp(m, { totpCode });
    }
    await id.db.db.transaction(async (tx) => {
      await id.updatePerson(tx, m.person.id, change);
      await id.audit.record(tx, { kind: activities.personUpdated, actor: m.person.id, subject: m.person.id });
    });
    return c.json(await id.requireMe(c.req.raw), 200);
  });

  // APP-54: the same deletion as an admin's (deletePerson), behind the link step-up's proof (auth spec §7, §17).
  app.openapi(contract.deleteMe, async (c) => {
    const m = await me(c);
    requireGrownUp(m);
    requireUnlocked(m);
    await id.stepUp(m, c.req.valid("json"), "delete");
    await id.deletePerson(m.person.id, m.person.id);
    deleteCookie(c, SESSION_COOKIE, { path: "/" });
    return c.body(null, 204);
  });

  app.openapi(contract.changeMyPassword, async (c) => {
    const m = await me(c);
    requireGrownUp(m);
    requireUnlocked(m);
    const { password, totpCode } = c.req.valid("json");
    await id.stepUp(m, { totpCode });
    if (!id.passwordAllowed(m.role)) throw new Problem(identityErrors.passwordOff);
    await id.db.db.transaction(async (tx) => {
      await id.setPassword(tx, m.person.id, password);
      await id.audit.record(tx, { kind: activities.passwordChanged, actor: m.person.id, subject: m.person.id });
    });
    await id.revokeSessions(m.person.id, { except: m.deviceId });
    return c.body(null, 204);
  });

  // The sign-in form over the page for the link step-up (auth spec §17): no session made, nobody signed out.
  app.openapi(contract.reconfirmMe, async (c) => {
    await id.reconfirm(await me(c), c.req.valid("json"), ip(c));
    return c.body(null, 204);
  });

  app.openapi(contract.listMyDevices, async (c) => {
    const m = await me(c);
    return c.json({ items: await id.devices(m.person.id, m.deviceId) }, 200);
  });

  app.openapi(contract.revokeMyOtherDevices, async (c) => {
    const m = await me(c);
    requireUnlocked(m);
    await id.revokeOtherDevices(m.person.id, m.deviceId);
    return c.body(null, 204);
  });

  app.openapi(contract.revokeMyDevice, async (c) => {
    const m = await me(c);
    const dv = c.req.valid("param").dv;
    // Signing yourself out always works; a locked (shared) account does not sign the others out.
    if (dv !== m.deviceId) requireUnlocked(m);
    await id.revokeDevice(dv, m.person.id, m.person.id, dv === m.deviceId);
    return c.body(null, 204);
  });

  // --- TOTP (auth spec §18) ---

  app.openapi(contract.startTotp, async (c) => {
    const m = await me(c);
    requireGrownUp(m);
    requireUnlocked(m);
    await id.stepUp(m, c.req.valid("json"));
    return c.json(await id.totp.start(m.person.id, m.person.name), 201);
  });

  app.openapi(contract.confirmTotp, async (c) => {
    const m = await me(c);
    requireGrownUp(m);
    requireUnlocked(m);
    return c.json(await id.totp.confirm(m.person.id, c.req.valid("json").code), 200);
  });

  app.openapi(contract.turnOffTotp, async (c) => {
    const m = await me(c);
    requireGrownUp(m);
    requireUnlocked(m);
    await id.stepUp(m, c.req.valid("json"));
    await id.totp.turnOff(m.person.id, m.person.id);
    return c.body(null, 204);
  });

  app.openapi(contract.renewRecoveryCodes, async (c) => {
    const m = await me(c);
    requireGrownUp(m);
    requireUnlocked(m);
    await id.stepUp(m, c.req.valid("json"));
    return c.json(await id.totp.renew(m.person.id), 200);
  });

  // --- People (admin) ---

  app.openapi(contract.listUsers, async (c) => {
    await asAdmin(c);
    const { cursor, limit } = c.req.valid("query");
    const items = await id.users({ cursor, limit: limit + 1 });
    const more = items.length > limit;
    const page = items.slice(0, limit);
    return c.json({ items: page, nextCursor: more ? (page.at(-1)?.name ?? null) : null }, 200);
  });

  app.openapi(contract.getUser, async (c) => {
    await asAdmin(c);
    return c.json(await id.user(c.req.valid("param").us), 200);
  });

  app.openapi(contract.createUser, async (c) => {
    const m = await asAdmin(c);
    return c.json(await id.addUser(c.req.valid("json"), m.person.id), 201);
  });

  app.openapi(contract.updateUser, async (c) => {
    const m = await asAdmin(c);
    return c.json(await id.changeUser(c.req.valid("param").us, c.req.valid("json"), m.person.id), 200);
  });

  app.openapi(contract.deleteUser, async (c) => {
    const m = await asAdmin(c);
    await id.deletePerson(c.req.valid("param").us, m.person.id);
    return c.body(null, 204);
  });

  app.openapi(contract.resetUserTotp, async (c) => {
    const m = await asAdmin(c);
    const us = c.req.valid("param").us;
    await id.resetTotp(us, m.person.id);
    return c.body(null, 204);
  });

  app.openapi(contract.listUserDevices, async (c) => {
    const m = await asAdmin(c);
    const us = c.req.valid("param").us;
    await id.user(us);
    return c.json({ items: await id.devices(us, m.deviceId) }, 200);
  });

  app.openapi(contract.revokeUserDevice, async (c) => {
    const m = await asAdmin(c);
    const { us, dv } = c.req.valid("param");
    await id.revokeDevice(dv, us, m.person.id, dv === m.deviceId);
    return c.body(null, 204);
  });
}
