// The sign-in and offline smoke on the built image (roadmap W5.6): the server and worker images from this checkout, on
// a throwaway database, with tools/fake-oidc in this process, driven in Chromium:
//   OIDC: Bruno (in the allowed group) signs in with the provider's button and is made a viewer; Eve (in no allowed
//         group) is sent back to the sign-in screen with the translated reason.
//   TOTP: Anna turns two-step sign-in on in Settings → Security (secret shown once, ten recovery codes); her session
//         is aged past 10 minutes, so new recovery codes ask for the authenticator code (the step-up); a password
//         sign-in asks for the second factor, a wrong code shows its reason, a recovery code signs her in.
//   OAuth: a client registers (RFC 7591), Anna approves on the consent page (a step-up again, admin rights left
//         unticked), the code comes back to the client's loopback redirect, the token calls a tool on /mcp, a refresh
//         rotates the pair, reusing the old refresh token ends the connection.
//   Offline: a download with the low preset is prepared by the worker and fetched by range.
// The server log must hold no token, code or TOTP secret. Everything is removed at the end.
//
//   bun tools/e2e/signin.ts [shots dir]        (bun run e2e:signin in tools/e2e)
//   E2E_NO_BUILD=1                              use the images already tagged catodi-smoke/*:local
//   CATODI_SMOKE_NETNS=<container>              whose network the containers share (default: this one, by hostname)
//   CATODI_SMOKE_KEEP=1                         leave the containers and database for a look
//
// Needs Docker, agent-browser with Chromium, the test Postgres (TEST_DATABASE_URL) and ports 7787 and 9400 free on
// loopback. The containers join this machine's network namespace, so the browser, the fake provider and the server
// meet on 127.0.0.1 and nothing is published. Runnable by hand and before a wave is reported done; not a CI matrix.
import { mkdirSync, rmSync } from "node:fs";
import { hostname } from "node:os";
import { join, resolve } from "node:path";
import { createFakeOidc, FAKE_CLIENT_ID, FAKE_CLIENT_SECRET } from "@catodi/fake-oidc";
import { strings } from "@catodi/i18n";
import { fromBase32, hotp, stepAt } from "@catodi/identity";
import { browser } from "../../apps/app/e2e/browser.ts";
import { buildImages, clip, SERVER, sh, WORKER } from "./image.ts";

const root = resolve(import.meta.dir, "../..");
const en = strings.en;
const BASE = "http://127.0.0.1:7787";
const ISSUER = "http://127.0.0.1:9400";
const FILM = "Small Hours (2020)";

/** The next authenticator code newer than the last one spent (a step works once), waiting for the clock if needed. */
export async function nextCode(key: Uint8Array, last: number, now = Date.now): Promise<{ code: string; step: number }> {
  while (last >= stepAt(now()) + 1) await Bun.sleep(1000);
  const step = Math.max(last + 1, stepAt(now()) - 1);
  return { code: hotp(key, step), step };
}

/** An authenticator for a TOTP secret as Settings → Security shows it: each call gives the next unused code. */
export function authenticator(secret: string, now = Date.now): () => Promise<string> {
  const key = fromBase32(secret.replace(/\s+/g, ""));
  let last = -1;
  return async () => {
    const n = await nextCode(key, last, now);
    last = n.step;
    return n.code;
  };
}

async function main(shots: string) {
  const tag = `catodi-w5-6-signin-${process.pid}`;
  const work = join(root, ".smoke", tag);
  const netns = process.env.CATODI_SMOKE_NETNS || hostname();
  const DB = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
  const dbName = tag.replaceAll("-", "_");
  const pg = new Bun.SQL(DB, { max: 1 });
  const { ab, see, press, type, js, fetchJson } = browser(`w5-6-${process.pid}`, shots);
  const people: string[] = [];
  const t0 = Date.now();
  const step = (what: string) => console.log(`✓ ${((Date.now() - t0) / 1000).toFixed(1).padStart(6)} s  ${what}`);
  const fake = await createFakeOidc({ issuer: ISSUER });
  const provider = Bun.serve({ hostname: "127.0.0.1", port: 9400, fetch: (req) => fake.handle(req) });
  let db: Bun.SQL | undefined;
  // The client's loopback redirect (RFC 8252): the browser lands here with the code.
  let landed: URL | undefined;
  const client = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (req) => {
      const u = new URL(req.url);
      if (u.pathname === "/callback") landed = u;
      return new Response("back in the client");
    },
  });
  const redirect = `http://127.0.0.1:${client.port}/callback`;

  const teardown = async () => {
    for (const who of people) await ab(who, "close").catch(() => "");
    provider.stop(true);
    client.stop(true);
    await db?.close();
    if (process.env.CATODI_SMOKE_KEEP === "1") return console.log(`· kept: containers ${tag}-*, database ${dbName}`);
    for (const c of ["worker", "server"]) Bun.spawnSync(["docker", "rm", "-f", "-v", `${tag}-${c}`]);
    Bun.spawnSync(["docker", "volume", "rm", `${tag}-data`, `${tag}-cache`]);
    await pg.unsafe(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await pg.close();
    rmSync(work, { recursive: true, force: true });
  };

  try {
    if (buildImages()) step("images built");
    const tree = join(work, "media");
    mkdirSync(join(tree, "en", FILM), { recursive: true });
    sh(["cp", clip(work, tag), join(tree, "en", FILM, `${FILM}.mp4`)]);
    await pg.unsafe(`CREATE DATABASE "${dbName}"`);
    const dbUrl = DB.replace(/\/[^/]*$/, `/${dbName}`);
    db = new Bun.SQL(dbUrl, { max: 1 });

    const common = ["--network", `container:${netns}`, "-v", `${tag}-cache:/cache`, "-v", `${tree}:/media/movies:ro`];
    sh(
      ["docker", "run", "-d", "--name", `${tag}-server`, ...common, "-v", `${tag}-data:/data`].concat([
        "-e",
        `DATABASE_URL=${dbUrl}`,
        "-e",
        `CATODI_PUBLIC_URL=${BASE}`,
        SERVER,
      ]),
    );
    for (let end = Date.now() + 60_000; ; await Bun.sleep(500)) {
      if ((await fetch(`${BASE}/api/v1/health`).catch(() => null))?.ok) break;
      if (Date.now() > end) throw new Error(`the server did not start:\n${sh(["docker", "logs", `${tag}-server`])}`);
    }
    sh(
      ["docker", "run", "-d", "--name", `${tag}-worker`, ...common, "-v", `${tag}-data:/data:ro`].concat([
        "-e",
        `CATODI_SERVER=${BASE}`,
        WORKER,
      ]),
    );
    const log = () => {
      const r = Bun.spawnSync(["docker", "logs", `${tag}-server`]);
      return r.stdout.toString() + r.stderr.toString();
    };
    const code = /#code=([0-9a-z]{8})/.exec(log())?.[1];
    if (!code) throw new Error("no setup link in the log");
    step("server and worker up on the built images");

    // Setup by API (the onboarding smoke drives it in the browser): Anna, admin, with the one library.
    const api = async (method: string, path: string, body?: unknown, token?: string) => {
      const res = await fetch(BASE + path, {
        method,
        headers: {
          ...(body === undefined ? {} : { "content-type": "application/json" }),
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await res.text();
      if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text}`);
      return text ? JSON.parse(text) : null;
    };
    // A native device: its session is a bearer token (a web one is a cookie only).
    const device = { name: "smoke", platform: "ios", appVersion: "0.1.0" };
    const setup = await api("POST", "/api/v1/setup", {
      code,
      name: "Anna",
      password: "a good password",
      language: "en",
      libraries: [{ name: "Movies", language: "en", paths: ["/media/movies/en"] }],
      device,
    });
    const anna: string = setup.token;
    await api(
      "PATCH",
      "/api/v1/settings",
      {
        values: {
          "auth.oidcIssuer": ISSUER,
          "auth.oidcClientId": FAKE_CLIENT_ID,
          "auth.oidcName": "Fake ID",
          "auth.oidcAllowedGroups": ["household"],
        },
      },
      anna,
    );
    await api("PUT", "/api/v1/settings/secrets/auth.oidcClientSecret", { value: FAKE_CLIENT_SECRET }, anna);
    const tested = await api("POST", "/api/v1/auth/oidc/test", undefined, anna);
    if (!tested.ok || tested.callbackUrl !== `${BASE}/api/v1/auth/oidc/callback`)
      throw new Error(`signin_test: ${JSON.stringify(tested)}`);
    step("set up; OIDC configured and tested against the fake provider");

    // --- OIDC ---
    const oidcButton = en.signInOidc.replace("{{name}}", "Fake ID");
    people.push("bruno", "eve", "anna", "anna2");
    fake.user = {
      sub: "bruno-1",
      email: "bruno@example.org",
      email_verified: true,
      name: "Bruno",
      groups: ["household"],
    };
    await ab("bruno", "open", `${BASE}/sign-in`);
    await press("bruno", oidcButton);
    await see("bruno", en.navHome, 20000);
    const bruno = (await fetchJson("bruno", "GET", "/api/v1/me")) as { person: { name: string }; role: string };
    if (bruno.person.name !== "Bruno" || bruno.role !== "viewer") throw new Error(`OIDC made ${JSON.stringify(bruno)}`);
    await ab("bruno", "screenshot", join(shots, "1-oidc-home.png"));
    step("OIDC: Bruno signed in with the provider's button and was made a viewer");

    fake.user = { sub: "eve-1", email: "eve@example.org", email_verified: true, name: "Eve", groups: ["guests"] };
    await ab("eve", "open", `${BASE}/sign-in`);
    await press("eve", oidcButton);
    await see("eve", en["oidc.not-allowed"], 20000);
    if (!String(await js("eve", "location.search")).includes("error=oidc.not-allowed"))
      throw new Error("Eve's refusal did not come back to the sign-in screen");
    await ab("eve", "screenshot", join(shots, "2-oidc-refused.png"));
    step(`OIDC: Eve (no allowed group) sees "${en["oidc.not-allowed"]}"`);

    // --- TOTP ---
    await ab("anna", "open", `${BASE}/sign-in`);
    await type("anna", en.name, "Anna");
    await type("anna", en.password, "a good password");
    await ab("anna", "find", "role", "button", "click", "--name", en.signIn, "--exact");
    await see("anna", en.navHome, 20000);
    await ab("anna", "open", `${BASE}/settings/security`);
    await see("anna", en.totpStart);
    await press("anna", en.totpStart);
    await ab("anna", "wait", '[data-testid="totp-secret"]');
    const secret = (await ab("anna", "find", "testid", "totp-secret", "text")).replace(/\s+/g, "");
    const totp = authenticator(secret);
    await type("anna", en.totpCode, await totp());
    await press("anna", en.totpTurnOn);
    await ab("anna", "wait", '[data-testid="recovery-codes"]');
    const first = (await ab("anna", "find", "testid", "recovery-codes", "text")).split(/\s+/);
    if (first.length !== 10 || !first.every((c) => /^[0-9a-z]{5}-[0-9a-z]{5}$/.test(c)))
      throw new Error(`recovery codes: ${first.join(" ")}`);
    await ab("anna", "screenshot", join(shots, "3-totp-recovery-codes.png"));
    await press("anna", en.done);
    step("TOTP: turned on in Settings → Security; ten recovery codes shown once");

    // The step-up: her sessions are aged past 10 minutes, so new recovery codes ask for the authenticator code.
    await db.unsafe(
      `UPDATE "session" SET created_at = created_at - interval '11 minutes' WHERE person_id = (SELECT id FROM person WHERE name = 'Anna')`,
    );
    await ab("anna", "reload");
    await see("anna", en.totpRenew);
    await press("anna", en.totpRenew);
    await see("anna", en.stepUpAsk);
    await ab("anna", "screenshot", join(shots, "4-step-up.png"));
    await type("anna", en.totpCode, await totp());
    await press("anna", en.continue);
    await ab("anna", "wait", '[data-testid="recovery-codes"]');
    const fresh = (await ab("anna", "find", "testid", "recovery-codes", "text")).split(/\s+/);
    if (fresh.some((c) => first.includes(c))) throw new Error("the renewed recovery codes repeat old ones");
    await press("anna", en.done);
    step("TOTP: the step-up asked for the code on an old session; new recovery codes after it");

    // A password sign-in asks for the second factor: a wrong code shows its reason, an old recovery code is void, a
    // new one signs in.
    await ab("anna2", "open", `${BASE}/sign-in`);
    await type("anna2", en.name, "Anna");
    await type("anna2", en.password, "a good password");
    const signIn = () => ab("anna2", "find", "role", "button", "click", "--name", en.signIn, "--exact");
    await signIn();
    await see("anna2", en.totpSignIn);
    await type("anna2", en.totpSignIn, first[0] as string);
    await signIn();
    await see("anna2", en["auth.totp-invalid"]);
    await ab("anna2", "screenshot", join(shots, "5-totp-refused.png"));
    await type("anna2", en.totpSignIn, fresh[0] as string);
    await signIn();
    await see("anna2", en.navHome, 20000);
    const me2 = (await fetchJson("anna2", "GET", "/api/v1/me")) as { totp?: { recoveryCodesLeft: number } };
    if (me2.totp?.recoveryCodesLeft !== 9) throw new Error(`recovery codes left: ${JSON.stringify(me2.totp)}`);
    step(
      `TOTP: password sign-in asked for the code; a void code shows "${en["auth.totp-invalid"]}"; a recovery code worked once`,
    );

    // --- OAuth for a remote MCP client ---
    const reg = await api("POST", "/oauth/register", { client_name: "Smoke client", redirect_uris: [redirect] });
    const verifier = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
    const challenge = new Bun.CryptoHasher("sha256").update(verifier).digest("base64url");
    const q = new URLSearchParams({
      response_type: "code",
      client_id: reg.client_id,
      redirect_uri: redirect,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: "smoke-state",
      scope: "read watch admin.write",
      resource: `${BASE}/mcp`,
    });
    await ab("anna", "open", `${BASE}/oauth/authorize?${q}`);
    await see("anna", en.consentTitle);
    await see("anna", `${redirect.split("/")[2]}`);
    await ab("anna", "screenshot", join(shots, "6-consent.png"));
    await press("anna", en.consentAllow);
    await see("anna", en.stepUpAsk);
    await type("anna", en.totpCode, await totp());
    await press("anna", en.continue);
    for (const end = Date.now() + 15000; !landed; await Bun.sleep(200))
      if (Date.now() > end) throw new Error("the browser did not come back to the client's redirect");
    const back = landed as URL;
    if (back.searchParams.get("state") !== "smoke-state" || back.searchParams.get("iss") !== BASE)
      throw new Error(`redirect back: ${back}`);
    type Tokens = { access_token: string; refresh_token: string; scope: string; error?: string };
    const token = (body: Record<string, string>) =>
      fetch(`${BASE}/oauth/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(body),
      });
    const grant = (await (
      await token({
        grant_type: "authorization_code",
        code: back.searchParams.get("code") ?? "",
        redirect_uri: redirect,
        client_id: reg.client_id,
        code_verifier: verifier,
        resource: `${BASE}/mcp`,
      })
    ).json()) as Tokens;
    if (grant.scope !== "read watch") throw new Error(`granted: ${JSON.stringify(grant.scope)}`);
    const mcp = (access: string) =>
      fetch(`${BASE}/mcp`, {
        method: "POST",
        headers: { authorization: `Bearer ${access}`, "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      });
    const tools = (await (await mcp(grant.access_token)).json()) as { result?: { tools: unknown[] } };
    if (!tools.result?.tools.length) throw new Error(`tools/list: ${JSON.stringify(tools)}`);
    const refresh = (r: string) => token({ grant_type: "refresh_token", refresh_token: r, client_id: reg.client_id });
    const next = (await (await refresh(grant.refresh_token)).json()) as Tokens;
    if (!next.access_token || next.refresh_token === grant.refresh_token) throw new Error("refresh did not rotate");
    if ((await mcp(grant.access_token)).status !== 401) throw new Error("the old access token still works");
    const reuse = await refresh(grant.refresh_token);
    if (reuse.status !== 400 || ((await reuse.json()) as Tokens).error !== "invalid_grant")
      throw new Error("reuse was accepted");
    if ((await mcp(next.access_token)).status !== 401) throw new Error("reuse did not end the connection");
    step(
      `OAuth: registered, consented with a step-up (got "read watch"), ${tools.result.tools.length} tools on /mcp, refresh rotated, reuse ended it`,
    );

    // --- Offline: a prepared download, fetched by range ---
    let itemId = "";
    for (const end = Date.now() + 120_000; !itemId; await Bun.sleep(1000)) {
      const titles = (await api("GET", "/api/v1/titles", undefined, anna)) as { items: { id: string; name: string }[] };
      const ti = titles.items.find((x) => x.name.startsWith("Small Hours"));
      const workers = (await api("GET", "/api/v1/workers", undefined, anna)) as { workers: unknown[] };
      if (ti && workers.workers.length)
        itemId = (await api("GET", `/api/v1/screens/title/${ti.id}`, undefined, anna)).copies[0]?.itemId ?? "";
      if (Date.now() > end) throw new Error("the film was not scanned or no worker joined");
    }
    const asked = await api("POST", "/api/v1/downloads", { items: [itemId], preset: "low", audio: ["en"] }, anna);
    const dl = asked.items[0].id as string;
    let ready: { state: string; error: string | null; file: { url: string; bytes: number } | null } | undefined;
    for (const end = Date.now() + 120_000; ready?.state !== "ready"; await Bun.sleep(1000)) {
      ready = await api("GET", `/api/v1/downloads/${dl}`, undefined, anna);
      if (ready?.state === "failed") throw new Error(`prepare failed: ${ready.error}`);
      if (Date.now() > end) throw new Error(`the download stayed ${ready?.state}`);
    }
    const file = ready?.file as { url: string; bytes: number };
    const part = await fetch(BASE + file.url, { headers: { authorization: `Bearer ${anna}`, range: "bytes=0-15" } });
    const head = Buffer.from(await part.arrayBuffer());
    if (part.status !== 206 || head.subarray(4, 8).toString() !== "ftyp" || !part.headers.get("content-range"))
      throw new Error(`range: ${part.status} ${part.headers.get("content-range")} ${head.toString("hex")}`);
    step(
      `offline: the worker prepared the low preset (${file.bytes} bytes); a range request answered 206 with the MP4 header`,
    );

    // Nothing secret in the server's log.
    const text = log();
    for (const [what, re] of [
      ["a token", /ctk_[a-z]_[A-Za-z0-9_-]{20}/],
      ["the TOTP secret", new RegExp(secret)],
      ["a recovery code", new RegExp(fresh.join("|"))],
      ["the OAuth code", new RegExp(back.searchParams.get("code") ?? "x^")],
      ["the provider's client secret", new RegExp(FAKE_CLIENT_SECRET)],
    ] as const)
      if (re.test(text)) throw new Error(`the server log holds ${what}`);
    step("the server log holds no token, code, recovery code or secret");
  } catch (e) {
    for (const who of people) await ab(who, "screenshot", join(shots, `failed-${who}.png`)).catch(() => "");
    throw e;
  } finally {
    await teardown();
  }
  console.log(`sign-in and offline smoke on the image: passed in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}

if (import.meta.main) {
  const shots = resolve(process.argv[2] ?? join(root, ".smoke", "shots-signin"));
  try {
    await main(shots);
  } catch (e) {
    console.error(`✗ sign-in smoke: ${e instanceof Error ? e.message : e}`);
    console.error(`  screenshots: ${shots}`);
    process.exit(1);
  }
}
