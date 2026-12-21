// A fake OpenID Connect provider for tests and local runs, written from OpenID Connect Core 1.0 and Discovery 1.0,
// RFC 7517 (JWK), 7519 (JWT), 7636 (PKCE) and 9207 (iss on the authorization response). In memory:
//   GET  <issuer>/.well-known/openid-configuration
//   GET  <issuer>/jwks                      the current RSA key (rotate() makes a new one with a new kid)
//   GET  <issuer>/authorize                 signs `user` in at once: 302 to redirect_uri with code, state, iss;
//                                           auth_time is now with prompt=login or max_age=0, else an hour ago
//   POST <issuer>/token                     authorization_code with S256 PKCE; HTTP Basic or client_id in the body
//   GET  <issuer>/userinfo                  the user's claims for the access token
// Knobs (`knobs`) break one thing at a time, so tests can prove the relying party refuses it. Nothing here is a real
// credential.

export type FakeUser = {
  sub: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
  preferred_username?: string;
  locale?: string;
  groups?: string[];
};

export type Knobs = {
  /** The ID token's iss. */
  iss?: string;
  /** The discovery document's issuer. */
  discoveryIssuer?: string;
  aud?: string | string[];
  azp?: string;
  nonce?: string;
  alg?: "RS256" | "HS256" | "none";
  /** exp an hour ago. */
  expired?: boolean;
  /** Groups only in the userinfo answer, not in the ID token. */
  groupsInUserinfo?: boolean;
  /** The authorization response's iss (RFC 9207); false leaves it out. */
  callbackIss?: string | false;
  /** The authorization endpoint answers ?error=access_denied. */
  deny?: boolean;
  /** The ID token is signed with a key the JWKS does not list (a rotation the RP has not seen). */
  unlistedKey?: boolean;
  /** Ignores prompt=login and max_age: auth_time stays an hour ago (a provider that keeps its old session). */
  staleLogin?: boolean;
  /** No auth_time claim at all. */
  noAuthTime?: boolean;
};

export const FAKE_CLIENT_ID = "catodi-test";
export const FAKE_CLIENT_SECRET = "fake-oidc-secret-0001";

type Key = { kid: string; pair: CryptoKeyPair; jwk: Record<string, unknown> };
const b64u = (b: ArrayBuffer | Uint8Array | string) =>
  Buffer.from(typeof b === "string" ? b : b instanceof Uint8Array ? b : new Uint8Array(b)).toString("base64url");

async function newKey(n: number): Promise<Key> {
  const pair = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const kid = `key-${n}`;
  const jwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid, use: "sig", alg: "RS256" };
  delete (jwk as { key_ops?: string[] }).key_ops;
  delete (jwk as { ext?: boolean }).ext;
  return { kid, pair, jwk };
}

export async function createFakeOidc(opts: { issuer?: string; clientSecret?: string | null; now?: () => number } = {}) {
  const issuer = opts.issuer ?? "http://127.0.0.1:9400";
  const secret = opts.clientSecret === undefined ? FAKE_CLIENT_SECRET : opts.clientSecret;
  const now = opts.now ?? Date.now;
  let n = 1;
  let key = await newKey(n);
  const codes = new Map<
    string,
    { user: FakeUser; nonce?: string; challenge: string; redirect: string; fresh: boolean }
  >();
  const tokens = new Map<string, FakeUser>();
  const fake = {
    issuer,
    clientId: FAKE_CLIENT_ID,
    /** Who the next /authorize signs in. */
    user: { sub: "sub-1", email: "anna@example.org", email_verified: true, name: "Anna" } as FakeUser,
    knobs: {} as Knobs,
    /** Every request, as "METHOD path". */
    calls: [] as string[],
    /** The query of every /authorize, in order. */
    authorizes: [] as URLSearchParams[],
    /** A new signing key with a new kid; the old one leaves the JWKS. */
    async rotate() {
      key = await newKey(++n);
    },
    fetch: (url: string, init?: RequestInit) => handle(new Request(url, init)),
    handle,
  };
  const at = (p: string) => `${issuer.replace(/\/$/, "")}${p}`;

  async function sign(claims: Record<string, unknown>): Promise<string> {
    const k = fake.knobs;
    const alg = k.alg ?? "RS256";
    const signer = k.unlistedKey ? await newKey(999) : key;
    const head = b64u(JSON.stringify(alg === "RS256" ? { alg, typ: "JWT", kid: signer.kid } : { alg, typ: "JWT" }));
    const body = b64u(JSON.stringify(claims));
    const input = new TextEncoder().encode(`${head}.${body}`);
    if (alg === "none") return `${head}.${body}.`;
    if (alg === "HS256") {
      const hk = await crypto.subtle.importKey(
        "raw",
        new TextEncoder().encode(secret ?? "x"),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"],
      );
      return `${head}.${body}.${b64u(await crypto.subtle.sign("HMAC", hk, input))}`;
    }
    return `${head}.${body}.${b64u(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", signer.pair.privateKey, input))}`;
  }

  async function handle(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname.replace(new URL(issuer).pathname.replace(/\/$/, ""), "");
    fake.calls.push(`${req.method} ${path}`);
    const k = fake.knobs;
    if (path === "/.well-known/openid-configuration")
      return Response.json({
        issuer: k.discoveryIssuer ?? issuer,
        authorization_endpoint: at("/authorize"),
        token_endpoint: at("/token"),
        userinfo_endpoint: at("/userinfo"),
        jwks_uri: at("/jwks"),
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["client_secret_basic", "none"],
        authorization_response_iss_parameter_supported: true,
      });
    if (path === "/jwks") return Response.json({ keys: [key.jwk] });
    if (path === "/authorize") {
      const q = url.searchParams;
      fake.authorizes.push(new URLSearchParams(q));
      const redirect = q.get("redirect_uri") ?? "";
      if (q.get("client_id") !== FAKE_CLIENT_ID || !redirect) return new Response("bad client", { status: 400 });
      const to = new URL(redirect);
      if (q.get("state")) to.searchParams.set("state", q.get("state") as string);
      if (k.callbackIss !== false) to.searchParams.set("iss", k.callbackIss ?? issuer);
      if (k.deny || q.get("code_challenge_method") !== "S256") {
        to.searchParams.set("error", "access_denied");
        return Response.redirect(to.toString(), 302);
      }
      const code = b64u(crypto.getRandomValues(new Uint8Array(24)));
      codes.set(code, {
        user: { ...fake.user },
        nonce: q.get("nonce") ?? undefined,
        challenge: q.get("code_challenge") ?? "",
        redirect,
        fresh: !k.staleLogin && ((q.get("prompt") ?? "").split(" ").includes("login") || q.get("max_age") === "0"),
      });
      to.searchParams.set("code", code);
      return Response.redirect(to.toString(), 302);
    }
    if (path === "/token" && req.method === "POST") {
      const f = new URLSearchParams(await req.text());
      const basic = req.headers.get("authorization")?.match(/^Basic (.+)$/)?.[1];
      const [cid, csec] = basic
        ? Buffer.from(basic, "base64").toString().split(":").map(decodeURIComponent)
        : [f.get("client_id"), undefined];
      const bad = (error: string) => Response.json({ error }, { status: 400 });
      if (cid !== FAKE_CLIENT_ID || (secret !== null && csec !== secret)) return bad("invalid_client");
      const c = codes.get(f.get("code") ?? "");
      codes.delete(f.get("code") ?? "");
      if (!c || f.get("grant_type") !== "authorization_code" || f.get("redirect_uri") !== c.redirect)
        return bad("invalid_grant");
      const digest = b64u(
        await crypto.subtle.digest("SHA-256", new TextEncoder().encode(f.get("code_verifier") ?? "")),
      );
      if (digest !== c.challenge) return bad("invalid_grant");
      const access = b64u(crypto.getRandomValues(new Uint8Array(24)));
      tokens.set(access, c.user);
      const t = Math.floor(now() / 1000);
      const { groups, ...rest } = c.user;
      const claims: Record<string, unknown> = {
        ...rest,
        ...(groups && !k.groupsInUserinfo ? { groups } : {}),
        iss: k.iss ?? issuer,
        aud: k.aud ?? FAKE_CLIENT_ID,
        ...(k.azp ? { azp: k.azp } : {}),
        iat: k.expired ? t - 7200 : t,
        ...(k.noAuthTime ? {} : { auth_time: c.fresh ? t : t - 3600 }),
        exp: k.expired ? t - 3600 : t + 300,
        ...(c.nonce || k.nonce ? { nonce: k.nonce ?? c.nonce } : {}),
      };
      return Response.json(
        { access_token: access, token_type: "Bearer", expires_in: 300, id_token: await sign(claims) },
        { headers: { "cache-control": "no-store" } },
      );
    }
    if (path === "/userinfo") {
      const u = tokens.get(req.headers.get("authorization")?.replace(/^Bearer /, "") ?? "");
      return u ? Response.json(u) : new Response(null, { status: 401 });
    }
    return new Response("not found", { status: 404 });
  }

  return fake;
}

export type FakeOidc = Awaited<ReturnType<typeof createFakeOidc>>;
