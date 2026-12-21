import { afterAll, expect, test } from "bun:test";
import { createLogger, type Problem } from "@catodi/kernel";
import { createMail, render } from "./index.ts";

/** A fake SMTP server that records the dialogue. `offer` is the EHLO extension list; `reject` answers a command with 535. */
function fakeSmtp(opts: { offer?: string[]; reject?: string } = {}) {
  const dialogue: string[] = [];
  let data = "";
  const server = Bun.listen<{ inData: boolean; buf: string }>({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open(s) {
        s.data = { inData: false, buf: "" };
        s.write("220 fake ESMTP\r\n");
      },
      data(s, chunk) {
        s.data.buf += chunk.toString();
        for (let i = s.data.buf.indexOf("\r\n"); i >= 0; i = s.data.buf.indexOf("\r\n")) {
          const line = s.data.buf.slice(0, i);
          s.data.buf = s.data.buf.slice(i + 2);
          if (s.data.inData) {
            if (line === ".") {
              s.data.inData = false;
              s.write("250 queued\r\n");
            } else data += `${line}\r\n`;
            continue;
          }
          dialogue.push(line);
          const verb = line.split(" ")[0]?.toUpperCase() ?? "";
          if (opts.reject && verb === opts.reject) s.write("535 no\r\n");
          else if (verb === "EHLO") {
            const ext = ["fake", ...(opts.offer ?? ["AUTH PLAIN"])];
            s.write(ext.map((e, n) => `250${n === ext.length - 1 ? " " : "-"}${e}\r\n`).join(""));
          } else if (verb === "AUTH") s.write("235 ok\r\n");
          else if (verb === "DATA") {
            s.data.inData = true;
            s.write("354 go\r\n");
          } else if (verb === "QUIT") s.end("221 bye\r\n");
          else s.write("250 ok\r\n");
        }
      },
    },
  });
  return { server, dialogue, body: () => data };
}

const servers: { stop: (closeActive?: boolean) => void }[] = [];
afterAll(() => {
  for (const s of servers) s.stop(true);
});

function setup(values: Record<string, unknown>, password?: string, product = "Catodi") {
  const lines: string[] = [];
  const all: Record<string, unknown> = {
    "mail.port": 587,
    "mail.security": "starttls",
    "mail.username": "",
    "mail.from": "",
    "server.name": "Den",
    "server.publicUrl": "https://tv.example.org",
    ...values,
  };
  const mail = createMail({
    settings: { get: <T>(k: string) => all[k] as T, secret: () => password },
    log: createLogger("debug", (l) => lines.push(l)),
    product,
    smtp: { timeoutMs: 2000 },
  });
  return { mail, lines };
}

const decoded = (raw: string) =>
  [...raw.matchAll(/base64\r\n\r\n([A-Za-z0-9+/=\r\n]+?)\r\n--/g)]
    .map((m) => Buffer.from((m[1] ?? "").replace(/\r\n/g, ""), "base64").toString("utf8"))
    .join("\n");

test("security none skips STARTTLS, sends AUTH, and the link is in the body but in no log line", async () => {
  const fake = fakeSmtp();
  servers.push(fake.server);
  const password = "canary-pw-91c2";
  const link = "https://tv.example.org/recover#tok_secret_link";
  const { mail, lines } = setup(
    { "mail.host": "127.0.0.1", "mail.port": fake.server.port, "mail.security": "none", "mail.username": "den" },
    password,
  );
  expect(mail.configured()).toBe(true);
  await mail.send({ to: "ada@example.org", kind: "recovery", params: { link }, language: "de" });
  expect(fake.dialogue.some((l) => l.startsWith("STARTTLS"))).toBe(false);
  const auth = fake.dialogue.find((l) => l.startsWith("AUTH PLAIN "));
  expect(Buffer.from(auth?.slice(11) ?? "", "base64").toString()).toBe(`\0den\0${password}`);
  expect(fake.dialogue).toContain("MAIL FROM:<catodi@tv.example.org>");
  expect(fake.dialogue).toContain("RCPT TO:<ada@example.org>");
  const body = decoded(fake.body());
  expect(body).toContain(link);
  expect(body).toContain("Den"); // German template with the server name
  expect(body).toContain("Passwort");
  expect(lines.join("\n")).not.toContain(password);
  expect(lines.join("\n")).not.toContain("tok_secret_link");
  expect(lines.some((l) => l.includes('"mail sent"') && l.includes('"recovery"'))).toBe(true);
});

test("Music's mail comes from Catodi Music; its subject names the server, which falls back to the product", async () => {
  const fake = fakeSmtp();
  servers.push(fake.server);
  const { mail } = setup(
    { "mail.host": "127.0.0.1", "mail.port": fake.server.port, "mail.security": "none", "server.name": "" },
    undefined,
    "Catodi Music",
  );
  await mail.send({ to: "ada@example.org", kind: "test", params: { link: "" }, language: "en" });
  expect(fake.body()).toContain("From: Catodi Music <catodi@tv.example.org>");
  expect(render({ to: "a@b.c", kind: "test", params: { link: "" }, language: "en" }, "Catodi Music").subject).toBe(
    "Test mail from Catodi Music",
  );
});

test("starttls without the server offering it fails closed: no AUTH, no password", async () => {
  const fake = fakeSmtp({ offer: ["AUTH PLAIN"] });
  servers.push(fake.server);
  const { mail, lines } = setup(
    { "mail.host": "127.0.0.1", "mail.port": fake.server.port, "mail.username": "den" },
    "canary-pw-2",
  );
  const err = await mail.send({ to: "a@b.c", kind: "test", params: { link: "" }, language: "en" }).catch((e) => e);
  expect((err as Problem).def.code).toBe("mail.send-failed");
  expect(fake.dialogue.some((l) => l.startsWith("AUTH"))).toBe(false);
  expect(lines.join("\n")).not.toContain("canary-pw-2");
});

test("a refused login is send-failed with the reply code; no host is not-configured", async () => {
  const fake = fakeSmtp({ reject: "AUTH" });
  servers.push(fake.server);
  const { mail } = setup(
    { "mail.host": "127.0.0.1", "mail.port": fake.server.port, "mail.security": "none", "mail.username": "den" },
    "pw",
  );
  const err = (await mail
    .send({ to: "a@b.c", kind: "test", params: { link: "" }, language: "en" })
    .catch((e) => e)) as Problem;
  expect(err.def.code).toBe("mail.send-failed");
  expect(err.params).toEqual({ reply: 535 });
  const off = setup({ "mail.host": "" }).mail;
  expect(off.configured()).toBe(false);
  const err2 = (await off
    .send({ to: "a@b.c", kind: "test", params: { link: "" }, language: "en" })
    .catch((e) => e)) as Problem;
  expect(err2.def.code).toBe("mail.not-configured");
});

test("render escapes names in the HTML part and keeps the link the only link", () => {
  const r = render(
    {
      to: "a@b.c",
      kind: "oidc-linked",
      params: { link: "https://x.org/i#a&b", provider: "<b>Eve</b>" },
      language: "it",
    },
    "Den",
  );
  expect(r.subject).toBe("Un account <b>Eve</b> è stato collegato al tuo account su Den");
  expect(r.text).toContain("<b>Eve</b>");
  expect(r.html).toContain("&lt;b&gt;Eve&lt;/b&gt;");
  expect(r.html.match(/<a /g)).toHaveLength(1);
  expect(r.html).toContain('href="https://x.org/i#a&amp;b"');
});
