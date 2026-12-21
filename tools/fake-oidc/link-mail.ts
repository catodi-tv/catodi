// The link mail end to end against a booted server (auth spec §17 "Mail on every new link"): a local SMTP sink and
// this fake provider on local ports, an admin-linked e-mail's first sign-in. servers/catodi and servers/music run it.
import { createFakeOidc, FAKE_CLIENT_ID } from "./index.ts";

type Fetch = (req: Request) => Response | Promise<Response>;
export type Sent = { to: string; text: string };

/** A local SMTP sink: accepts every mail and keeps the recipient and the decoded text. Never a real server. */
function smtpSink() {
  const sent: Sent[] = [];
  const server = Bun.listen<{ buf: string; to: string; data?: string }>({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open(s) {
        s.data = { buf: "", to: "" };
        s.write("220 sink\r\n");
      },
      data(s, chunk) {
        s.data.buf += chunk.toString();
        for (let i = s.data.buf.indexOf("\r\n"); i >= 0; i = s.data.buf.indexOf("\r\n")) {
          const line = s.data.buf.slice(0, i);
          s.data.buf = s.data.buf.slice(i + 2);
          if (s.data.data !== undefined) {
            if (line !== ".") s.data.data += `${line}\r\n`;
            else {
              const text = [...s.data.data.matchAll(/base64\r\n\r\n([A-Za-z0-9+/=\r\n]+?)\r\n--/g)]
                .map((m) => Buffer.from((m[1] ?? "").replace(/\r\n/g, ""), "base64").toString("utf8"))
                .join("\n");
              sent.push({ to: s.data.to, text });
              s.data.data = undefined;
              s.write("250 queued\r\n");
            }
            continue;
          }
          const verb = line.split(" ")[0]?.toUpperCase();
          if (verb === "RCPT") s.data.to = line.match(/<([^>]*)>/)?.[1] ?? "";
          if (verb === "DATA") {
            s.data.data = "";
            s.write("354 go\r\n");
          } else if (verb === "QUIT") s.end("221 bye\r\n");
          else s.write("250 ok\r\n");
        }
      },
    },
  });
  return { sent, port: server.port, stop: () => server.stop(true) };
}

/**
 * Sets up mail and OIDC through the admin API, adds a person with their own e-mail and an admin-linked OIDC e-mail,
 * signs them in through the provider once, and answers what the sink got. `admin` is a fresh admin's bearer token.
 */
export async function linkMailRoundTrip(fetch: Fetch, admin: string): Promise<{ sent: Sent[]; linked: boolean }> {
  const sink = smtpSink();
  let fake: Awaited<ReturnType<typeof createFakeOidc>> | undefined;
  const provider = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (req) => (fake as NonNullable<typeof fake>).handle(req),
  });
  fake = await createFakeOidc({ issuer: `http://127.0.0.1:${provider.port}`, clientSecret: null });
  const base = "http://catodi.test";
  const call = (path: string, init: { method?: string; body?: unknown; cookie?: string } = {}) =>
    fetch(
      new Request(`${base}${path}`, {
        method: init.method ?? "GET",
        headers: {
          ...(init.cookie === undefined ? { authorization: `Bearer ${admin}` } : {}),
          ...(init.body ? { "content-type": "application/json" } : {}),
          ...(init.cookie ? { cookie: init.cookie } : {}),
        },
        body: init.body ? JSON.stringify(init.body) : undefined,
      }),
    );
  try {
    const set = await call("/api/v1/settings", {
      method: "PATCH",
      body: {
        values: {
          "mail.host": "127.0.0.1",
          "mail.port": sink.port,
          "mail.security": "none",
          "server.publicUrl": base,
          "auth.oidcIssuer": fake.issuer,
          "auth.oidcClientId": FAKE_CLIENT_ID,
          "auth.oidcName": "Authentik",
        },
      },
    });
    if (set.status !== 200) throw new Error(`settings: ${set.status} ${await set.text()}`);
    const flags = { request: true, autoApprove: false, download: true, manageCollections: false };
    const add = await call("/api/v1/users", {
      method: "POST",
      body: {
        name: "Mia",
        language: "it",
        email: "mia.home@example.org",
        oidcEmail: "mia@example.org",
        access: { role: "viewer", flags, libraries: null },
      },
    });
    if (add.status !== 201) throw new Error(`user: ${add.status} ${await add.text()}`);
    fake.user = { sub: "sub-mia", email: "mia@example.org", email_verified: true, name: "Mia" };
    const start = await call("/api/v1/auth/oidc/start", { cookie: "" });
    const browser = start.headers
      .getSetCookie()
      .map((c) => c.split(";")[0] ?? "")
      .find((c) => c.startsWith("catodi_oidc="));
    const back = new URL(
      (await fake.handle(new Request(start.headers.get("location") ?? ""))).headers.get("location") ?? "",
    );
    const done = await call(`${back.pathname}${back.search}`, { cookie: browser ?? "" });
    const linked = done.headers.getSetCookie().some((c) => c.startsWith("catodi_session="));
    // The mail goes out after the answer: wait for the sink (a few seconds at most).
    for (let i = 0; i < 100 && !sink.sent.length; i++) await Bun.sleep(50);
    return { sent: sink.sent, linked };
  } finally {
    sink.stop();
    provider.stop(true);
  }
}
