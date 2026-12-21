// First run (auth spec §8): a setup code in memory and in one log line, the three questions, the first libraries.
import { createHash, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { hostname } from "node:os";
import { type Access, DEFAULT_FLAGS } from "@catodi/access";
import { defineActivity } from "@catodi/audit";
import { identity as contract } from "@catodi/contract";
import type { Files } from "@catodi/files";
import { base32 } from "@catodi/ids";
import { type Logger, Problem } from "@catodi/kernel";
import type { Mail } from "@catodi/mail";
import type { Settings } from "@catodi/settings";
import type { OpenAPIHono } from "@hono/zod-openapi";
import type { MiddlewareHandler } from "hono";
import { z } from "zod";
import { identityErrors } from "../defs.ts";
import type { IdentityCore } from "../identity.ts";
import { signedIn } from "../routes.ts";
import { person } from "../schema.ts";
import { inList, limiter, localHost, MINUTE, throttleKey } from "../throttle.ts";

/** What W1.4's sign-in surfaces need beside the identity core. */
export type OnboardingDeps = {
  id: IdentityCore;
  access: Access;
  settings: Settings;
  mail: Mail;
  files: Files;
  log: Logger;
  /** CATODI_PUBLIC_URL as read at start ("" when unset). */
  publicUrlEnv?: string;
};

/** 256 random bits, base64url: invite and recovery tokens (only their hash is stored). */
export const randomToken = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");

/** The start of every link: the public URL, else the address this request came to, else this host on `port` (the
 * product's published port). */
export const linkBase = (settings: Settings, port: number, req?: Request, origin?: (req: Request) => string) =>
  settings.get<string>("server.publicUrl") ||
  (req ? (origin?.(req) ?? new URL(req.url).origin) : `http://${hostname()}:${port}`);

/**
 * An address that names only the machine it is typed on: loopback (127.0.0.0/8, ::1, `localhost` and `*.localhost`,
 * RFC 6761) or unspecified (0.0.0.0, ::, which browsers send to this machine). No other device can open it.
 */
export const loopback = (host: string) => {
  const h = host
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "")
    .toLowerCase();
  if (isIP(h)) return inList(h, ["127.0.0.0/8", "0.0.0.0/32", "::1/128", "::/128"]);
  return h === "localhost" || h.endsWith(".localhost");
};

/**
 * The page the first admin set up from (the browser's Origin header), when it is a plain http(s) scheme and host. Behind
 * a reverse proxy the request's own URL is the inner `http://…`, and auth.proxyTrusted is still empty at setup, so the
 * browser is the only one that knows the public address. Only the holder of the setup code gets here.
 */
export function pageOrigin(req: Request): string | null {
  const o = req.headers.get("origin");
  if (!o || !/^https?:\/\/[^/?#@\s]+$/i.test(o)) return null;
  try {
    return new URL(o).origin;
  } catch {
    return null;
  }
}

const sha = (s: string) => createHash("sha256").update(s).digest();

export const setupCompleted = defineActivity("setup.completed", z.object({}));

export function createSetup(deps: OnboardingDeps) {
  const { id, access, settings, files, log, publicUrlEnv = "" } = deps;
  const { product } = id;
  const wrong = limiter(5, 10 * MINUTE, id.now);
  let code: string | undefined;

  const anyone = async () => (await id.db.db.select({ id: person.id }).from(person).limit(1)).length > 0;

  let told = false;

  /** At start: CATODI_PUBLIC_URL, when set, is server.publicUrl (a changed domain in compose wins over the stored
   * one, which otherwise refuses every cookie write from the new origin); then, on a database without any person, a
   * new code and one warning line. A restart makes a new one. */
  async function announce() {
    const wanted = publicUrlEnv.replace(/\/+$/, "");
    const stored = settings.get<string>("server.publicUrl");
    if (wanted && stored !== wanted)
      await settings
        .patch({ "server.publicUrl": wanted }, "system")
        .then(() => stored && log("warn", `server.publicUrl follows CATODI_PUBLIC_URL: ${stored} -> ${wanted}`))
        .catch(() => log("error", "CATODI_PUBLIC_URL must be scheme and host only, e.g. https://media.example.org"));
    if (await anyone()) return;
    code = base32(crypto.getRandomValues(new Uint8Array(5)));
    told = !!settings.get<string>("server.publicUrl");
    if (told) log("warn", `Set up ${product.name}: ${linkBase(settings, product.port)}/setup#code=${code}`);
    else
      log("warn", `Set up ${product.name}: http://<this server's address>:${product.port}/setup#code=${code}`, {
        how: `Use the address this server has in your network; the full link follows here once a browser opens ${product.name}. CATODI_PUBLIC_URL sets it ahead.`,
      });
  }

  /** The first browser to load the app while setup waits and the address is unknown: the link with its host, once,
   * and only for a Host in this network (localHost), with the client's address so the admin can tell it is theirs. */
  function seen(req: Request) {
    if (told || !code || settings.get<string>("server.publicUrl")) return;
    if (!localHost(new URL(req.url).hostname)) return;
    told = true;
    log(
      "warn",
      `Set up ${product.name}: ${linkBase(settings, product.port, req, id.requestOrigin)}/setup#code=${code}`,
      {
        from: id.clientAddress(req) || "unknown",
      },
    );
  }
  const watch: MiddlewareHandler = async (c, next) => {
    seen(c.req.raw);
    await next();
  };

  /** 404 setup.done once anyone exists; 401 setup.code-invalid (5 wrong per address per 10 minutes) otherwise. */
  async function check(given: string, ip: string) {
    if (await anyone()) throw new Problem(identityErrors.setupDone);
    // Gate first: once an address used its 5 wrong guesses, even the right code waits (W1.10 security review).
    wrong.full(throttleKey(ip));
    if (!code || !timingSafeEqual(sha(given.toLowerCase()), sha(code))) {
      wrong(throttleKey(ip));
      throw new Problem(identityErrors.setupCodeInvalid);
    }
  }

  function mount(app: OpenAPIHono) {
    app.openapi(contract.listSetupFolders, async (c) => {
      await check(c.req.valid("json").code, id.clientAddress(c.req.raw));
      return c.json(await files.folders(), 200);
    });

    app.openapi(contract.completeSetup, async (c) => {
      const ip = id.clientAddress(c.req.raw);
      const input = c.req.valid("json");
      await check(input.code, ip);
      // Voided before the first await, so a second setup racing this one fails the code check.
      const held = code;
      code = undefined;
      let made: { personId: string; deviceId: string; token: string };
      try {
        made = await id.db.db.transaction(async (tx) => {
          const personId = await id.createPerson(tx, input);
          await id.setPassword(tx, personId, input.password);
          await access.set(
            tx,
            personId,
            { role: "admin", flags: DEFAULT_FLAGS, libraries: null, disabled: false },
            "system",
          );
          for (const lib of input.libraries) await files.create(tx, lib, personId);
          await id.audit.record(tx, { kind: setupCompleted, actor: personId, subject: personId });
          return { personId, ...(await id.createSession(tx, personId, input.device, ip, "setup")) };
        });
      } catch (err) {
        code = held;
        throw err;
      }
      // A setup from the server's own machine (127.0.0.1, localhost, 0.0.0.0) names no address another device can open: the
      // TV's sign-in code would show it (APP-16). Then the links keep following each request's own address.
      const at = pageOrigin(c.req.raw) ?? id.requestOrigin(c.req.raw);
      if (!settings.get<string>("server.publicUrl") && !loopback(new URL(at).hostname))
        await settings
          .patch({ "server.publicUrl": at }, made.personId)
          .catch((err) => log("warn", "public URL not set at setup", { reason: String(err) }));
      const me = await id.meBySession(made.deviceId);
      if (!me) throw new Problem(identityErrors.signInFailed);
      return c.json(signedIn(c, id, input.device, { token: made.token, me }), 200);
    });
  }

  return { announce, seen, watch, mount, /** Tests only. */ code: () => code };
}
