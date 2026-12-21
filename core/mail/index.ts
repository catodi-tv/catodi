// Mail (spec.md): SMTP for recovery, the admin's test mail, and the link security mail (D6 exception). Strings from packages/i18n.
import { hostname } from "node:os";
import type tls from "node:tls";
import { auditModule } from "@catodi/audit";
import { mail as contract } from "@catodi/contract";
import { type Key, pickLanguage, translator } from "@catodi/i18n";
import { defineError, defineModule, defineSetting, type Logger, Problem } from "@catodi/kernel";
import { type Settings, serverName, settingsModule } from "@catodi/settings";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { z } from "zod";
import { type SmtpConfig, type SmtpError, sendMail } from "./smtp.ts";

export type MailMessage = {
  to: string;
  /** `test` is the admin's test mail; `oidc-linked` the informational link mail (auth spec §17). Both: no link. */
  kind: "recovery" | "test" | "oidc-linked";
  /** The link and the names the template needs (`provider` for oidc-linked). */
  params: { link: string; [name: string]: string };
  language: string;
};

export type Mail = {
  /** True when `mail.host` is set. */
  configured(): boolean;
  /** Throws `mail.not-configured` or `mail.send-failed` (with the SMTP reply code in `params.reply`). */
  send(message: MailMessage): Promise<void>;
};

export const mailErrors = {
  notConfigured: defineError({
    code: "mail.not-configured",
    status: 409,
    title: "Mail is not set up: set mail.host first.",
    next: "settings_update",
  }),
  sendFailed: defineError({
    code: "mail.send-failed",
    status: 502,
    title: "The mail server refused or did not answer.",
  }),
};

const destination = "Changing it clears mail.password, so the password never goes to a server it was not typed for.";

export const MAIL_SETTINGS = [
  defineSetting({
    key: "mail.host",
    schema: z.string().trim().max(253),
    default: "",
    reason: "Only the household knows its mail server; without one, invites go by link and nobody gets recovery mail.",
    effect: `The SMTP server; empty turns mail off. ${destination}`,
  }),
  defineSetting({
    key: "mail.port",
    schema: z.int().min(1).max(65535),
    default: 587,
    reason: "Providers use 465 (TLS) or 587 (STARTTLS).",
    effect: `The SMTP port. ${destination}`,
  }),
  defineSetting({
    key: "mail.security",
    schema: z.enum(["starttls", "tls", "none"]),
    default: "starttls",
    reason: "Port 465 needs tls; a relay on the local network may need none.",
    effect: `How the connection is encrypted. ${destination}`,
  }),
  defineSetting({
    key: "mail.username",
    schema: z.string().max(254),
    default: "",
    reason: "Most providers need a login.",
    effect: `The SMTP login; empty sends without one. ${destination}`,
  }),
  defineSetting({
    key: "mail.password",
    schema: z.string(),
    default: "",
    secret: true,
    reason: "The SMTP login's password.",
    effect: "Typed on Catodi's secret page only. Applies to the next mail.",
  }),
  defineSetting({
    key: "mail.from",
    schema: z.union([z.literal(""), z.email()]),
    default: "",
    reason: "Providers accept only their own sender addresses.",
    effect: "The sender address; empty uses catodi@ and the host of server.publicUrl. Applies to the next mail.",
  }),
];

const TEMPLATES: Record<MailMessage["kind"], [Key, Key]> = {
  recovery: ["mailRecoverySubject", "mailRecoveryBody"],
  test: ["mailTestSubject", "mailTestBody"],
  "oidc-linked": ["mailOidcLinkedSubject", "mailOidcLinkedBody"],
};
const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);

/** Subject, text and HTML for one mail; the link is the only link. */
export function render(m: MailMessage, server: string) {
  const t = translator(pickLanguage([m.language]));
  const [subject, body] = TEMPLATES[m.kind];
  const vars = { ...m.params, server };
  const text = t(body, vars);
  const link = m.params.link;
  return {
    subject: t(subject, vars),
    text: link ? `${text}\n\n${link}\n` : `${text}\n`,
    html: `<!doctype html><meta charset="utf-8"><p>${esc(text)}</p>${link ? `<p><a href="${esc(link)}">${esc(link)}</a></p>` : ""}`,
  };
}

export function createMail(deps: {
  settings: Pick<Settings, "get" | "secret">;
  log: Logger;
  /** The product's name: the sender's display name, and the server's name when none is set. */
  product: string;
  /** Tests only: TLS options for the fake server, and a short timeout. */
  smtp?: { tls?: tls.ConnectionOptions; timeoutMs?: number };
}): Mail {
  const { settings, log } = deps;
  const host = () => hostname();
  return {
    configured: () => !!settings.get<string>("mail.host"),
    async send(m) {
      const publicUrl = settings.get<string>("server.publicUrl");
      const sender = settings.get<string>("mail.from") || `catodi@${publicUrl ? new URL(publicUrl).hostname : host()}`;
      const cfg: SmtpConfig = {
        host: settings.get("mail.host"),
        port: settings.get("mail.port"),
        security: settings.get("mail.security"),
        user: settings.get("mail.username"),
        password: settings.secret("mail.password"),
        from: sender,
        fromName: deps.product,
        helo: publicUrl ? new URL(publicUrl).hostname : host(),
      };
      const server = serverName(settings.get<string>("server.name"), deps.product, host());
      try {
        await sendMail(cfg, { to: m.to, ...render(m, server) }, deps.smtp);
        log("info", "mail sent", { kind: m.kind });
      } catch (err) {
        const e = err as SmtpError;
        // The reason and the reply code only: never the link, the address or the password.
        log("warn", "mail not sent", { kind: m.kind, reason: e.code, reply: e.reply });
        if (e.code === "not_configured") throw new Problem(mailErrors.notConfigured);
        throw new Problem(mailErrors.sendFailed, e.reply ? { reply: e.reply } : {});
      }
    },
  };
}

// The MCP tool needs the started handle; the latest boot wins (one server per process).
let started: Mail | undefined;
const handle = () => {
  if (!started) throw new Error("core.mail has not started");
  return started;
};

async function test(to: string, language: string) {
  const mail = handle();
  if (!mail.configured()) throw new Problem(mailErrors.notConfigured);
  await mail.send({ to, kind: "test", params: { link: "" }, language });
}

export const mailModule = defineModule({
  id: "core.mail",
  needs: ["core.settings", "core.audit"],
  settings: MAIL_SETTINGS,
  errors: Object.values(mailErrors),
  start: (ctx) => {
    started = createMail({ settings: ctx.need(settingsModule), log: ctx.log, product: ctx.product.name });
    return started;
  },
  routes: (app, ctx) => {
    (app as OpenAPIHono).openapi(contract.testMail, async (c) => {
      await ctx.need(auditModule).admin(c.req.raw);
      const lang = (c.req.header("accept-language") ?? "").split(",").map((s) => s.split(";")[0]?.trim() ?? "");
      await test(c.req.valid("json").to, pickLanguage(lang));
      return c.body(null, 204);
    });
  },
  mcpTools: [
    {
      name: "mail_test",
      description: "Sends a test mail with the current mail settings to the given address and says whether it worked.",
      scope: "admin.write",
      input: contract.testMail.request.body.content["application/json"].schema,
      covers: ["testMail"],
      run: async (input: { to: string }) => {
        await test(input.to, "en");
        return { sent: true };
      },
    },
  ],
});
