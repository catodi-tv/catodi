// A small SMTP client: STARTTLS (587), TLS from the start (465) or none (a relay on the local network), AUTH PLAIN,
// one message with a plain-text and a minimal HTML part. With starttls or tls nothing, the password included, is sent
// before the connection is encrypted. No dependency: the dozen commands are smaller than any SMTP library.
// ponytail: one connection per message and no pooling; fine for a household's invites and recovery links.
import { randomUUID } from "node:crypto";
import net from "node:net";
import tls from "node:tls";

export type SmtpConfig = {
  host: string;
  port: number;
  security: "starttls" | "tls" | "none";
  user: string;
  password: string | undefined;
  from: string;
  /** The sender's display name: the product ("Catodi", "Catodi Music"). */
  fromName: string;
  /** Our name in EHLO and the Message-ID. */
  helo: string;
};
export type Message = { to: string; subject: string; text: string; html: string };
/** `code`: "unreachable" (no connection, timeout, TLS), "rejected" (the server said no, `reply` holds its code). */
export type SmtpError = Error & { code: "unreachable" | "rejected" | "not_configured"; reply?: number };

const fail = (code: SmtpError["code"], message: string, reply?: number): SmtpError =>
  Object.assign(new Error(message), { code, ...(reply ? { reply } : {}) });
const SAFE_ADDRESS = /^[^\s<>"\r\n]+@[^\s<>"\r\n]+$/;

type Reply = { code: number; text: string };

/** Reads whole replies (multi-line "250-…" up to "250 …") from one socket. */
function conversation(sock: net.Socket) {
  let buf = "";
  let lines: string[] = [];
  const replies: Reply[] = [];
  let waiting: { resolve: (r: Reply) => void; reject: (e: Error) => void } | null = null;
  let broken: Error | null = null;
  const onData = (d: Buffer) => {
    buf += d.toString("utf8");
    for (let i = buf.indexOf("\r\n"); i >= 0; i = buf.indexOf("\r\n")) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 2);
      lines.push(line);
      if (line[3] === "-") continue;
      replies.push({ code: Number(line.slice(0, 3)), text: lines.join("\n") });
      lines = [];
    }
    if (waiting && replies.length) {
      const w = waiting;
      waiting = null;
      w.resolve(replies.shift() as Reply);
    }
  };
  const onEnd = (err?: Error) => {
    broken = err ?? new Error("connection closed");
    waiting?.reject(broken);
    waiting = null;
  };
  sock.on("data", onData);
  sock.on("error", onEnd);
  sock.on("close", () => onEnd());
  return {
    read(): Promise<Reply> {
      const next = replies.shift();
      if (next) return Promise.resolve(next);
      if (broken) return Promise.reject(broken);
      return new Promise((resolve, reject) => {
        waiting = { resolve, reject };
      });
    },
    write: (s: string) => sock.write(s),
    detach() {
      sock.off("data", onData);
      sock.removeAllListeners("error");
      sock.removeAllListeners("close");
    },
  };
}

/** Base64 in 76-character lines, so no line can start with a dot or run too long. */
const b64 = (s: string) =>
  (
    Buffer.from(s, "utf8")
      .toString("base64")
      .match(/.{1,76}/g) ?? []
  ).join("\r\n");

/** RFC 2047 subject; multipart/alternative with a plain-text and an HTML part (RFC 2046). */
export function buildMessage(from: string, fromName: string, mail: Message, now: Date, host: string): string {
  const boundary = `catodi-${randomUUID()}`;
  return [
    `From: ${fromName} <${from}>`,
    `To: <${mail.to}>`,
    `Subject: =?UTF-8?B?${Buffer.from(mail.subject, "utf8").toString("base64")}?=`,
    `Date: ${now.toUTCString()}`,
    `Message-ID: <${randomUUID()}@${host}>`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "Auto-Submitted: auto-generated",
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    b64(mail.text),
    `--${boundary}`,
    "Content-Type: text/html; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    b64(mail.html),
    `--${boundary}--`,
  ].join("\r\n");
}

export async function sendMail(
  cfg: SmtpConfig,
  mail: Message,
  o: { tls?: tls.ConnectionOptions; timeoutMs?: number; now?: Date } = {},
): Promise<void> {
  if (!cfg.host || !SAFE_ADDRESS.test(cfg.from)) throw fail("not_configured", "smtp host or sender missing");
  if (cfg.user && !cfg.password) throw fail("not_configured", "smtp password missing");
  if (!SAFE_ADDRESS.test(mail.to)) throw fail("rejected", "bad recipient");
  const tlsOpts = { servername: cfg.host, ...o.tls };

  // One deadline for the whole exchange, armed before the connect: a dropped SYN or a TLS peer that never finishes
  // the handshake must not hold the caller. Destroying the first socket also ends a STARTTLS socket on top of it.
  let timer: ReturnType<typeof setTimeout> | undefined;
  let sock: net.Socket = await new Promise<net.Socket>((resolve, reject) => {
    const s =
      cfg.security === "tls"
        ? tls.connect({ host: cfg.host, port: cfg.port, ...tlsOpts }, () => resolve(s))
        : net.connect(cfg.port, cfg.host, () => resolve(s));
    timer = setTimeout(() => s.destroy(new Error("timeout")), o.timeoutMs ?? 15_000);
    s.once("error", reject);
  }).catch(() => {
    clearTimeout(timer);
    throw fail("unreachable", "smtp connect failed");
  });
  let talk = conversation(sock);
  const expect = async (ok: number[], line?: string) => {
    if (line !== undefined) talk.write(`${line}\r\n`);
    const r = await talk.read().catch(() => {
      throw fail("unreachable", "smtp connection lost");
    });
    if (!ok.includes(r.code)) throw fail("rejected", `smtp answered ${r.code}`, r.code);
    return r;
  };

  try {
    await expect([220]);
    const ehlo = await expect([250], `EHLO ${cfg.helo}`);
    if (cfg.security === "starttls") {
      if (!/^250[- ]STARTTLS\b/im.test(ehlo.text)) throw fail("rejected", "smtp offers no STARTTLS");
      await expect([220], "STARTTLS");
      talk.detach();
      const plain = sock;
      sock = await new Promise<net.Socket>((resolve, reject) => {
        const s = tls.connect({ socket: plain, ...tlsOpts }, () => resolve(s));
        s.once("error", reject);
      }).catch(() => {
        throw fail("unreachable", "smtp tls failed");
      });
      talk = conversation(sock);
      await expect([250], `EHLO ${cfg.helo}`);
    }
    if (cfg.user) {
      const plainAuth = Buffer.from(`\0${cfg.user}\0${cfg.password ?? ""}`, "utf8").toString("base64");
      await expect([235], `AUTH PLAIN ${plainAuth}`);
    }
    await expect([250], `MAIL FROM:<${cfg.from}>`);
    await expect([250, 251], `RCPT TO:<${mail.to}>`);
    await expect([354], "DATA");
    await expect([250], `${buildMessage(cfg.from, cfg.fromName, mail, o.now ?? new Date(), cfg.helo)}\r\n.`);
    talk.write("QUIT\r\n");
  } finally {
    clearTimeout(timer);
    sock.end();
  }
}
