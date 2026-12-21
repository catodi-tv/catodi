// The link step-up's sign-in form over the page (auth spec §17, the named exception to rule 3), in both apps, in
// Chromium: Anna signs in with her password, her session is aged past 10 minutes, and "Connect" opens the sign-in form
// as an overlay. Cancel: she is where she was, still signed in on the same device, nothing linked. Again with her
// password: the overlay closes, the browser goes through tools/fake-oidc and back, the account is linked, and it is
// still the same session (same device, no other device, never signed out). Screenshots of the overlay per app.
//
//   (cd apps/app && bun run export:web) && (cd apps/music && bun run export:web)
//   bun tools/e2e/link-again.ts [shots dir]        (bun run e2e:link-again in tools/e2e)
//
// Both servers run in this process on fresh Postgres schemas (TEST_DATABASE_URL, default the shared test one), each
// with its own fake provider on a free loopback port. Exits 1 when a step fails.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createFakeOidc, FAKE_CLIENT_ID } from "@catodi/fake-oidc";
import { strings } from "@catodi/i18n";
import { browser } from "../../apps/app/e2e/browser.ts";

const root = resolve(import.meta.dir, "../..");
const load = (path: string) => import(join(root, path));
const shots = resolve(process.argv[2] ?? join(tmpdir(), "catodi-link-again"));
mkdirSync(shots, { recursive: true });
const en = strings.en;
const DB = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
const PASSWORD = "a good password";
const { ab, see, press, find, type, js, fetchJson } = browser(`link-again-${process.pid}`, shots);
/** The sign-in button itself, not "Sign in with Fake ID". */
const signIn = (who: string) => find(who, "role", "button", "click", "--name", en.signIn, "--exact");
const { createLogger } = await load("core/kernel/index.ts");
const { notePeer } = await load("core/identity/index.ts");

/** A throwaway server of `app` with its web export on one origin, a fake provider, OIDC on; Anna is the admin. */
async function boot(app: "catodi" | "music") {
  const data = mkdtempSync(join(tmpdir(), `catodi-link-again-${app}-`));
  const folder = join(data, "media", app === "music" ? "music" : "movies");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "readme.txt"), "nothing to play");
  const schema = `link_again_${app}_${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
  const pg = new Bun.SQL(DB, { max: 1 });
  await pg.unsafe(`CREATE SCHEMA "${schema}"`);
  const lines: string[] = [];
  const { buildApp } = await load(`servers/${app}/app.ts`);
  const built = await buildApp({
    env: { CATODI_DATA: data, CATODI_MEDIA: join(data, "media"), DATABASE_URL: `${DB}?search_path=${schema}` },
    log: createLogger("warn", (l: string) => lines.push(l)),
  });
  const handler = built.app as { fetch: (req: Request) => Response | Promise<Response> };
  const dist = join(root, `apps/${app === "music" ? "music" : "app"}/dist`);
  const server = Bun.serve({
    port: 0,
    async fetch(req, srv) {
      const { pathname } = new URL(req.url);
      if (/^\/(api|link|mcp|s)(\/|$)/.test(pathname)) {
        notePeer(req, srv.requestIP(req)?.address);
        return handler.fetch(req);
      }
      const file = Bun.file(join(dist, pathname));
      return pathname !== "/" && (await file.exists())
        ? new Response(file)
        : new Response(Bun.file(join(dist, "index.html")), { headers: { "content-type": "text/html" } });
    },
  });
  const url = `http://127.0.0.1:${server.port}`;
  let fake: Awaited<ReturnType<typeof createFakeOidc>> | undefined;
  const provider = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (req) => (fake as NonNullable<typeof fake>).handle(req),
  });
  fake = await createFakeOidc({ issuer: `http://127.0.0.1:${provider.port}`, clientSecret: null });
  fake.user = { sub: `anna-${app}`, email: `anna.${app}@example.org`, email_verified: true, name: "Anna" };

  const api = async (method: string, path: string, body?: unknown, token?: string) => {
    const res = await fetch(url + path, {
      method,
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`${app} ${method} ${path}: ${res.status} ${text}`);
    return text ? JSON.parse(text) : null;
  };
  const code = lines.join("\n").match(/\/setup#code=([0-9a-z]{8})/i)?.[1] ?? "";
  const setup = await api("POST", "/api/v1/setup", {
    code,
    name: "Anna",
    password: PASSWORD,
    language: "en",
    libraries: [
      { name: app === "music" ? "Music" : "Movies", language: app === "music" ? null : "en", paths: [folder] },
    ],
    device: { name: "link-again", platform: "ios", appVersion: "0.0.1" },
  });
  await api(
    "PATCH",
    "/api/v1/settings",
    {
      values: {
        "server.publicUrl": url,
        "auth.oidcIssuer": fake.issuer,
        "auth.oidcClientId": FAKE_CLIENT_ID,
        "auth.oidcName": "Fake ID",
      },
    },
    setup.token,
  );
  const db = new Bun.SQL(`${DB}?search_path=${schema}`, { max: 1 });
  return {
    url,
    /** Every session of Anna's gets older than the 10 fresh minutes. */
    age: () => db.unsafe(`UPDATE "session" SET created_at = created_at - interval '11 minutes'`),
    async stop() {
      provider.stop(true);
      server.stop(true);
      await db.close();
      await built.close();
      await pg.unsafe(`DROP SCHEMA "${schema}" CASCADE`);
      await pg.close();
      rmSync(data, { recursive: true, force: true });
    },
  };
}

type Me = { deviceId: string; oidc?: { linked: boolean; email: string | null } };

async function run(app: "catodi" | "music") {
  const who = `anna-${app}`;
  const s = await boot(app);
  try {
    // Signed in in the browser with the password, then the session is no longer fresh.
    await ab(who, "open", `${s.url}/sign-in`);
    await type(who, en.name, "Anna");
    await type(who, en.password, PASSWORD);
    await signIn(who);
    let me: Me | null = null;
    for (let i = 0; i < 40 && !me?.deviceId; i++, await Bun.sleep(250))
      me = (await fetchJson(who, "GET", "/api/v1/me")) as Me;
    if (!me?.deviceId) {
      await ab(who, "screenshot", join(shots, `${app}-not-signed-in.png`));
      throw new Error(`${app}: not signed in: ${JSON.stringify(me)}`);
    }
    await s.age();
    const security = app === "music" ? "/settings" : "/settings/security";
    const connect = en.securityOidcConnect.replace("{{name}}", "Fake ID");
    const same = async (what: string) => {
      const now = (await fetchJson(who, "GET", "/api/v1/me")) as Me;
      if (now?.deviceId !== me.deviceId) throw new Error(`${app} ${what}: the session changed (${now?.deviceId})`);
      const devices = (await fetchJson(who, "GET", "/api/v1/me/devices")) as { items: { id: string }[] };
      const web = devices.items.map((d) => d.id).filter((id) => id === me.deviceId);
      if (web.length !== 1 || devices.items.length !== 2)
        throw new Error(`${app} ${what}: devices ${JSON.stringify(devices.items.map((d) => d.id))}`);
      return now;
    };

    // Cancel: still on Security, still signed in on the same device, nothing linked.
    // At 1440 px; then a resize across the phone breakpoint keeps it open (the shell keeps the page mounted).
    await ab(who, "set", "viewport", "1440", "900");
    await ab(who, "open", `${s.url}${security}`);
    await press(who, connect);
    await see(who, en.stepUpSignIn);
    await ab(who, "wait", "400");
    await ab(who, "screenshot", join(shots, `${app}-overlay-1440.png`));
    await ab(who, "set", "viewport", "390", "844");
    await ab(who, "wait", "600");
    if (!(await js(who, `document.body.innerText.includes(${JSON.stringify(en.stepUpSignIn)})`)))
      throw new Error(`${app}: a resize to 390 px closed the overlay`);
    console.log(`✓ ${app}: the overlay survives a resize across the phone breakpoint`);
    await press(who, en.cancel);
    await ab(who, "wait", "500");
    if (await js(who, `document.body.innerText.includes(${JSON.stringify(en.stepUpSignIn)})`))
      throw new Error(`${app}: the overlay stayed open after cancel`);
    if (!String(await js(who, "location.pathname")).startsWith(security))
      throw new Error(`${app}: cancel left Security (${await js(who, "location.pathname")})`);
    await see(who, connect);
    if ((await same("after cancel")).oidc?.linked) throw new Error(`${app}: linked after cancel`);
    console.log(`✓ ${app}: cancel keeps her signed in where she was`);

    // Confirm with the password (at 390 px): the step goes on to the provider and back, linked, the same session.
    await press(who, connect);
    await see(who, en.stepUpSignIn);
    await ab(who, "wait", "400");
    await ab(who, "screenshot", join(shots, `${app}-overlay-390.png`));
    await type(who, en.password, PASSWORD);
    await signIn(who);
    await see(
      who,
      en.securityOidcLinkedAs.replace("{{name}}", "Fake ID").replace("{{email}}", `anna.${app}@example.org`),
      20000,
    );
    await ab(who, "screenshot", join(shots, `${app}-linked-390.png`));
    const after = await same("after the link");
    if (!after.oidc?.linked) throw new Error(`${app}: not linked`);
    console.log(`✓ ${app}: confirmed on the form over the page, linked, same session ${me.deviceId}`);
  } finally {
    await ab(who, "close").catch(() => "");
    await s.stop();
  }
}

let failed = false;
for (const app of ["catodi", "music"] as const)
  await run(app).catch((e) => {
    failed = true;
    console.error(`✗ ${app}: ${e instanceof Error ? e.message : e}`);
  });
console.log(`shots in ${shots}`);
process.exit(failed ? 1 : 0);
