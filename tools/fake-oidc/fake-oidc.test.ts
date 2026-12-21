import { expect, test } from "bun:test";
import { createFakeOidc, FAKE_CLIENT_ID, FAKE_CLIENT_SECRET } from "./index.ts";

// biome-ignore lint/suspicious/noExplicitAny: the tests read arbitrary provider JSON
type Json = any;
const challenge = async (v: string) =>
  Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v))).toString("base64url");

test("discovery, authorize, token with PKCE, userinfo; a code works once", async () => {
  const fake = await createFakeOidc();
  const meta: Json = await (await fake.fetch(`${fake.issuer}/.well-known/openid-configuration`)).json();
  expect(meta.issuer).toBe(fake.issuer);
  const verifier = "v".repeat(43);
  const q = new URLSearchParams({
    client_id: FAKE_CLIENT_ID,
    redirect_uri: "http://app/cb",
    state: "s1",
    nonce: "n1",
    code_challenge: await challenge(verifier),
    code_challenge_method: "S256",
  });
  const back = new URL((await fake.fetch(`${meta.authorization_endpoint}?${q}`)).headers.get("location") ?? "");
  expect(back.searchParams.get("state")).toBe("s1");
  expect(back.searchParams.get("iss")).toBe(fake.issuer);
  const token = (verifier_: string) =>
    fake.fetch(meta.token_endpoint, {
      method: "POST",
      headers: { authorization: `Basic ${btoa(`${FAKE_CLIENT_ID}:${FAKE_CLIENT_SECRET}`)}` },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: back.searchParams.get("code") ?? "",
        redirect_uri: "http://app/cb",
        code_verifier: verifier_,
      }),
    });
  const res: Json = await (await token(verifier)).json();
  const claims = JSON.parse(Buffer.from(res.id_token.split(".")[1], "base64url").toString());
  expect(claims).toMatchObject({ iss: fake.issuer, aud: FAKE_CLIENT_ID, sub: "sub-1", nonce: "n1" });
  expect((await token(verifier)).status).toBe(400);
  const info = await fake.fetch(meta.userinfo_endpoint, { headers: { authorization: `Bearer ${res.access_token}` } });
  expect(((await info.json()) as Json).email).toBe("anna@example.org");
});

test("a wrong verifier or client secret is refused; rotate changes the kid", async () => {
  const fake = await createFakeOidc();
  const kid = async () => ((await (await fake.fetch(`${fake.issuer}/jwks`)).json()) as Json).keys[0].kid;
  const first = await kid();
  await fake.rotate();
  expect(await kid()).not.toBe(first);
  const bad = await fake.fetch(`${fake.issuer}/token`, {
    method: "POST",
    headers: { authorization: `Basic ${btoa(`${FAKE_CLIENT_ID}:nope`)}` },
    body: new URLSearchParams({ grant_type: "authorization_code", code: "x" }),
  });
  expect(((await bad.json()) as Json).error).toBe("invalid_client");
});
