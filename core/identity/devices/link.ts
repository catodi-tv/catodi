// The /link page (auth spec §10): a server-rendered page without JavaScript for approving a TV without the app. It
// never looks a code up before sign-in (no oracle); a link session in memory holds who signed in, the code and the
// CSRF token, for 15 minutes and at most 5 failed lookups.
import { createHash, timingSafeEqual } from "node:crypto";
import { identity as contract } from "@catodi/contract";
import { type Key, pickLanguage, strings, translator } from "@catodi/i18n";
import { esc, htmlPage, PAGE_HEADERS, Problem } from "@catodi/kernel";
import type { OpenAPIHono } from "@hono/zod-openapi";
import type { Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { identityErrors } from "../defs.ts";
import type { Me } from "../identity.ts";
import type { OnboardingDeps } from "../setup/setup.ts";
import { limiter, MINUTE, throttleKey } from "../throttle.ts";
import type { DeviceCodes } from "./device-codes.ts";

export const LINK_COOKIE = "catodi_link";
const LINK_MS = 15 * MINUTE;
const MAX_FAILS = 5;
/** Link sessions held at once; the oldest goes first (every cookieless GET /link makes one, before any sign-in). */
export const MAX_LINK_SESSIONS = 1000;

type LinkSession = {
  personId?: string;
  /** Name and password were right; the person's TOTP code is still due (auth spec §10, §18). */
  waiting?: string;
  /** Signed in by the app's session cookie rather than on this page: the approval runs stepUp for it. */
  cookieMe?: Me;
  code?: string;
  csrf: string;
  fails: number;
  until: number;
};

const sha = (s: string) => createHash("sha256").update(s).digest();
const rnd = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
/** 8 digits, spaces and dashes dropped ("1234 5678"); undefined for anything else. */
const digits = (raw: unknown) => {
  const d = typeof raw === "string" ? raw.replace(/[\s-]/g, "") : "";
  return /^\d{8}$/.test(d) ? d : undefined;
};

/** Mounts the /link page; returns how the OIDC callback signs a link session in (false when it is gone). */
export function mountLink(
  app: OpenAPIHono,
  deps: OnboardingDeps,
  codes: DeviceCodes,
  oidc?: { on(): boolean; name(): string },
) {
  const { id, settings } = deps;
  const perIp = limiter(20, MINUTE, id.now);
  // shortcut: link sessions live in this process (one per product), a restart drops them; move them to the db if
  // the server ever runs as several processes.
  const sessions = new Map<string, LinkSession>();

  /** The link session of this browser, or a new one. */
  function session(c: Context): [string, LinkSession] {
    const t = id.now();
    for (const [k, s] of sessions) if (s.until <= t) sessions.delete(k);
    const sid = getCookie(c, LINK_COOKIE);
    const s = sid ? sessions.get(sid) : undefined;
    if (sid && s) return [sid, s];
    const fresh = rnd();
    const made = { csrf: rnd(), fails: 0, until: t + LINK_MS };
    while (sessions.size >= MAX_LINK_SESSIONS) sessions.delete(sessions.keys().next().value as string);
    sessions.set(fresh, made);
    setCookie(c, LINK_COOKIE, fresh, {
      httpOnly: true,
      sameSite: "Lax",
      path: "/",
      secure: id.secureCookie(c.req.raw),
      maxAge: LINK_MS / 1000,
    });
    return [fresh, made];
  }

  const langOf = (c: Context) =>
    pickLanguage((c.req.header("accept-language") ?? "").split(",").map((s) => s.split(";")[0]?.trim() ?? ""));
  const t = (c: Context) => translator(langOf(c));

  /** One page in the shared server-page shell; every value is escaped. Headers from the spec, cookies Hono set kept. */
  function page(c: Context, status: number, body: string) {
    const tr = t(c);
    const html = htmlPage({
      lang: langOf(c),
      title: tr("linkTitle"),
      product: id.product.name,
      body: `<h1>${esc(tr("linkTitle"))}</h1>${body}`,
    });
    for (const [k, v] of Object.entries(PAGE_HEADERS)) c.header(k, v);
    return c.body(html, status as 200);
  }
  const note = (c: Context, key: Key) => `<p role="alert">${esc(t(c)(key))}</p>`;
  const field = (label: string, name: string, type = "text", value = "") =>
    `<p><label>${esc(label)}<input name="${name}" type="${type}" value="${esc(value)}" required></label></p>`;
  const csrfField = (s: LinkSession) => `<input type="hidden" name="csrf" value="${esc(s.csrf)}">`;
  const button = (label: string) => `<p><button>${esc(label)}</button></p>`;

  function signInPage(c: Context, s: LinkSession, status = 200, msg?: Key) {
    const tr = t(c);
    const password =
      settings.get<string>("auth.passwordMode") === "blocked"
        ? ""
        : `<form method="post" action="/link">${csrfField(s)}${field(tr("linkCode"), "code", "text", s.code ? `${s.code.slice(0, 4)} ${s.code.slice(4)}` : "")}${field(tr("linkName"), "name")}${field(tr("linkPassword"), "password", "password")}${button(tr("linkSignIn"))}</form>`;
    const proxy = id.proxy.here(c.req.raw)
      ? `<p><a href="/api/v1/auth/proxy/link">${esc(tr("linkProxy"))}</a></p>`
      : "";
    const sso = oidc?.on()
      ? `<p><a href="/api/v1/auth/oidc/start?for=link">${esc(tr("signInOidc", { name: oidc.name() }))}</a></p>`
      : "";
    return page(c, status, `${msg ? note(c, msg) : ""}<p>${esc(tr("linkIntro"))}</p>${password}${proxy}${sso}`);
  }

  function codePage(c: Context, s: LinkSession, status = 200, msg?: Key) {
    const tr = t(c);
    return page(
      c,
      status,
      `${msg ? note(c, msg) : ""}<form method="post" action="/link/confirm">${csrfField(s)}${field(tr("linkCode"), "code", "text")}${button(tr("linkContinue"))}</form>`,
    );
  }

  /** The second form of a password sign-in for a person with TOTP: a code or a recovery code. */
  function totpPage(c: Context, s: LinkSession, status = 200, msg?: Key) {
    const tr = t(c);
    return page(
      c,
      status,
      `${msg ? note(c, msg) : ""}<p>${esc(tr("linkTotpIntro"))}</p><form method="post" action="/link/totp">${csrfField(s)}${field(tr("linkTotp"), "totp", "text")}${button(tr("linkContinue"))}</form>`,
    );
  }

  /** A failure on the page: ends the link session at the fifth, else shows `again`. */
  const failed = (c: Context, ss: [string, LinkSession], again: () => Response | Promise<Response>) => {
    ss[1].fails++;
    return ss[1].fails >= MAX_FAILS ? expired(c, ss) : again();
  };

  const expired = (c: Context, [sid]: [string, LinkSession]) => {
    sessions.delete(sid);
    return page(c, 400, note(c, "linkExpired"));
  };

  /** Per address, 20 a minute; over it, a page that says so. */
  function throttled(c: Context): Response | undefined {
    try {
      perIp(throttleKey(id.clientAddress(c.req.raw)));
    } catch (err) {
      if (!(err instanceof Problem)) throw err;
      c.header("retry-after", String(err.params.retryAfterS));
      return page(c, 429, note(c, "linkSlowDown"));
    }
  }

  async function form(c: Context, s: LinkSession) {
    const f = await c.req.parseBody();
    const csrf = typeof f.csrf === "string" ? f.csrf : "";
    return { f, ok: timingSafeEqual(sha(csrf), sha(s.csrf)) };
  }

  app.get("/link", async (c) => {
    const stop = throttled(c);
    if (stop) return stop;
    const [, s] = session(c);
    const code = digits(c.req.query("code"));
    if (code) s.code = code;
    const me = await id.resolveMe(c.req.raw).catch(() => null);
    // A kids profile's session does not count here: the page would hand the TV a session past the PIN.
    if (me && me.profile?.kidsMaxAge == null) {
      s.personId = me.person.id;
      s.cookieMe = me;
      s.waiting = undefined;
    }
    if (s.personId) return c.redirect("/link/confirm", 303);
    // The OIDC callback's refusals come back here as ?error=oidc.…
    const error = c.req.query("error");
    return signInPage(c, s, 200, error?.startsWith("oidc.") && error in strings.en ? (error as Key) : undefined);
  });

  app.post("/link", async (c) => {
    const stop = throttled(c);
    if (stop) return stop;
    const ss = session(c);
    const [, s] = ss;
    const { f, ok } = await form(c, s);
    if (!ok) return expired(c, ss);
    const code = digits(f.code);
    if (code) s.code = code;
    try {
      const who = await id.checkPassword(String(f.name ?? ""), String(f.password ?? ""), id.clientAddress(c.req.raw));
      if (await id.totp.isOn(who)) {
        s.waiting = who;
        return totpPage(c, s);
      }
      s.personId = who;
      s.cookieMe = undefined;
    } catch (err) {
      if (!(err instanceof Problem)) throw err;
      if (err.def === identityErrors.throttled) {
        c.header("retry-after", String(err.params.retryAfterS));
        return signInPage(c, s, 429, "linkSlowDown");
      }
      return signInPage(c, s, 401, "linkFailed");
    }
    return c.redirect("/link/confirm", 303);
  });

  app.post("/link/totp", async (c) => {
    const stop = throttled(c);
    if (stop) return stop;
    const ss = session(c);
    const [, s] = ss;
    const { f, ok } = await form(c, s);
    if (!ok || !s.waiting) return expired(c, ss);
    const raw = String(f.totp ?? "").trim();
    const factor = /^\d{6}$/.test(raw.replace(/\s/g, ""))
      ? { totpCode: raw.replace(/\s/g, "") }
      : { recoveryCode: raw };
    try {
      await id.passwordFactor(s.waiting, factor);
    } catch (err) {
      if (!(err instanceof Problem)) throw err;
      if (err.def === identityErrors.throttled) {
        c.header("retry-after", String(err.params.retryAfterS));
        return totpPage(c, s, 429, "linkSlowDown");
      }
      return failed(c, ss, () => totpPage(c, s, 401, "linkFailed"));
    }
    s.personId = s.waiting;
    s.waiting = undefined;
    s.cookieMe = undefined;
    return c.redirect("/link/confirm", 303);
  });

  /** Whether approving needs a code: a cookie session older than 10 minutes of a person with TOTP. */
  const needsCode = (s: LinkSession) =>
    s.cookieMe
      ? id.stepUp(s.cookieMe, {}).then(
          () => false,
          () => true,
        )
      : false;

  app.openapi(contract.linkProxySignIn, async (c) => {
    const stop = throttled(c);
    if (stop) return stop as never;
    const [, s] = session(c);
    try {
      s.personId = await id.proxy.person(c.req.raw);
      s.cookieMe = undefined;
      s.waiting = undefined;
    } catch (err) {
      if (!(err instanceof Problem)) throw err;
      return signInPage(c, s, err.def.status, "linkFailed") as never;
    }
    return c.redirect("/link/confirm", 303);
  });

  /** The device behind the session's code, counting a failed lookup; undefined when there is none. */
  async function lookup(ss: [string, LinkSession]) {
    const [, s] = ss;
    if (!s.code) return undefined;
    try {
      return await codes.lookup(s.code);
    } catch (err) {
      if (!(err instanceof Problem) || err.def !== identityErrors.deviceCodeInvalid) throw err;
      s.fails++;
      s.code = undefined;
      return null;
    }
  }

  async function confirmPage(c: Context, ss: [string, LinkSession], status = 200, msg?: Key) {
    const [, s] = ss;
    if (!s.personId) return c.redirect("/link", 303);
    if (s.fails >= MAX_FAILS) return expired(c, ss);
    const device = await lookup(ss);
    if (device === undefined) return codePage(c, s);
    if (device === null) return s.fails >= MAX_FAILS ? expired(c, ss) : codePage(c, s, 404, "linkFailed");
    const tr = t(c);
    const who = (await id.person(s.personId))?.name ?? "";
    const question = tr("linkConfirm", { device: device.name, platform: device.platform, person: who });
    const code = (await needsCode(s)) ? field(tr("linkTotp"), "totp", "text") : "";
    return page(
      c,
      status,
      `${msg ? note(c, msg) : ""}<p>${esc(question)}</p><form method="post" action="/link/approve">${csrfField(s)}${code}${button(tr("linkApprove"))}</form><p><a href="/">${esc(tr("linkCancel"))}</a></p>`,
    );
  }

  app.get("/link/confirm", async (c) => {
    const stop = throttled(c);
    if (stop) return stop;
    return confirmPage(c, session(c));
  });

  app.post("/link/confirm", async (c) => {
    const stop = throttled(c);
    if (stop) return stop;
    const ss = session(c);
    const [, s] = ss;
    const { f, ok } = await form(c, s);
    if (!ok || !s.personId) return expired(c, ss);
    s.code = digits(f.code);
    if (!s.code) {
      s.fails++;
      return s.fails >= MAX_FAILS ? expired(c, ss) : codePage(c, s, 400, "linkFailed");
    }
    return c.redirect("/link/confirm", 303);
  });

  app.post("/link/approve", async (c) => {
    const stop = throttled(c);
    if (stop) return stop;
    const ss = session(c);
    const [, s] = ss;
    const { f, ok } = await form(c, s);
    if (!ok || !s.personId || !s.code) return expired(c, ss);
    if (s.cookieMe) {
      // Read the session again: signed out since GET, another person, or a kids profile now ends the link session.
      const me = await id.resolveMe(c.req.raw).catch(() => null);
      if (!me || me.deviceId !== s.cookieMe.deviceId || me.profile?.kidsMaxAge != null) return expired(c, ss);
      try {
        // The page's own sign-in is fresh; a session cookie goes through the one step-up helper (auth spec §10).
        await id.stepUp(me, { totpCode: String(f.totp ?? "").replace(/\s/g, "") || undefined });
      } catch (err) {
        if (!(err instanceof Problem)) throw err;
        if (err.def === identityErrors.throttled) {
          c.header("retry-after", String(err.params.retryAfterS));
          return page(c, 429, note(c, "linkSlowDown"));
        }
        return failed(c, ss, () => confirmPage(c, ss, 401, "linkFailed"));
      }
    }
    const code = s.code;
    s.code = undefined;
    try {
      codes.perPerson(s.personId);
      await codes.decide(code, s.personId, true);
    } catch (err) {
      if (!(err instanceof Problem)) throw err;
      s.fails++;
      return s.fails >= MAX_FAILS ? expired(c, ss) : codePage(c, s, err.def.status, "linkFailed");
    }
    return page(c, 200, note(c, "linkDone"));
  });

  return (sid: string, personId: string) => {
    const s = sessions.get(sid);
    if (!s || s.until <= id.now()) return false;
    s.personId = personId;
    return true;
  };
}
