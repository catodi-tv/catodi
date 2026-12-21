import { expect, test } from "bun:test";
import { OpenAPIHono } from "@hono/zod-openapi";
import { recoveryCode } from "./core/common.ts";
import * as identity from "./core/identity.ts";
import * as mcp from "./core/mcp.ts";
import * as oauth from "./core/oauth.ts";
import * as downloads from "./video/downloads.ts";

type Route = Parameters<OpenAPIHono["openapi"]>[0];
const isRoute = (r: unknown): r is Route =>
  typeof r === "object" && r !== null && "method" in r && "path" in r && "responses" in r;
const routes = [identity, mcp, downloads].flatMap((m) => Object.values(m).filter(isRoute));

test("the identity, agent and download routes render with unique operationIds and camelCase keys only", () => {
  const app = new OpenAPIHono();
  for (const r of routes) app.openapi(r, (c) => c.body(null, 501) as never);
  const doc = app.getOpenAPI31Document({ openapi: "3.1.0", info: { title: "t", version: "0" } });
  const ops = Object.values(doc.paths ?? {}).flatMap((p) => Object.values(p as object));
  expect(ops.length).toBe(routes.length);
  expect(new Set(ops.map((o) => o.operationId)).size).toBe(ops.length);
  const keys = new Set<string>();
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object")
      for (const [k, x] of Object.entries(v)) {
        if (k === "properties") for (const p of Object.keys(x as object)) keys.add(p);
        walk(x);
      }
  };
  walk(doc.components);
  walk(doc.paths);
  expect([...keys].filter((k) => !/^[a-z][A-Za-z0-9]*$/.test(k))).toEqual([]);
  // The OAuth wire endpoints are standards, not our API: never in openapi.json.
  expect(Object.keys(doc.paths ?? {}).filter((p) => p.startsWith("/oauth") || p.startsWith("/.well-known"))).toEqual(
    [],
  );
});

test("recovery codes: trimmed, lowercased, Crockford base32 only", () => {
  expect(recoveryCode().parse("  AB3DE-FG7HJ ")).toBe("ab3de-fg7hj");
  for (const bad of ["ab3de-fg7hi", "ab3defg7hj", "ab3de-fg7h", "ab3de-fg7hjk"])
    expect(recoveryCode().safeParse(bad).success).toBe(false);
});

test("OAuth redirect URIs: https or loopback http, no fragment or user info", () => {
  for (const ok of [
    "https://claude.ai/api/mcp/auth_callback",
    "http://127.0.0.1:33418/callback",
    "http://localhost/cb",
  ])
    expect(oauth.redirectUri.safeParse(ok).success).toBe(true);
  for (const bad of [
    "http://claude.ai/cb",
    "http://192.168.1.5/cb",
    "https://a.example/cb#x",
    "https://user:pw@a.example/cb",
    "javascript:alert(1)",
    "myapp://cb",
  ])
    expect(oauth.redirectUri.safeParse(bad).success).toBe(false);
});

test("OAuth requests: S256 only, a public client, the two grants", () => {
  const q = {
    response_type: "code",
    client_id: "https://claude.ai/oauth/mcp-client-metadata",
    redirect_uri: "https://claude.ai/api/mcp/auth_callback",
    code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    code_challenge_method: "S256",
    state: "xyz",
  };
  expect(oauth.AuthorizeQuery.safeParse(q).success).toBe(true);
  expect(oauth.AuthorizeQuery.safeParse({ ...q, code_challenge_method: "plain" }).success).toBe(false);
  expect(oauth.AuthorizeQuery.safeParse({ ...q, state: undefined }).success).toBe(false);
  expect(
    oauth.ClientMetadata.safeParse({
      redirect_uris: ["https://a.example/cb"],
      token_endpoint_auth_method: "client_secret_basic",
    }).success,
  ).toBe(false);
  expect(oauth.ClientMetadata.parse({ redirect_uris: ["https://a.example/cb"] }).token_endpoint_auth_method).toBe(
    "none",
  );
  expect(oauth.TokenRequest.safeParse({ grant_type: "password", username: "a", password: "b" }).success).toBe(false);
  expect(
    oauth.TokenRequest.safeParse({ grant_type: "refresh_token", refresh_token: "ctk_r_x", client_id: "oc_1" }).success,
  ).toBe(true);
});

test("download presets: offered by lines and bitrate, sizes from the target bitrates or the file", () => {
  const src = (height: number | null, kbps: number | null, everywhere = true) => ({
    height,
    kbps,
    bytes: 9e9,
    durationMs: 7_200_000,
    everywhere,
  });
  const offered = (s: ReturnType<typeof src>) => downloads.PresetId.options.filter((p) => downloads.offered(p, s));
  expect(offered(src(2160, 40_000))).toEqual(["original", "lower", "hd", "sd"]);
  expect(offered(src(1080, 9_000))).toEqual(["original", "hd", "sd"]); // 8 Mbit/s would save too little
  expect(offered(src(720, 6_000))).toEqual(["original", "lower", "sd"]); // no HD for a 720p file
  expect(offered(src(480, 1_000))).toEqual(["original"]);
  expect(offered(src(480, 1_000, false))).toEqual(["original", "lower"]); // an AVI's MPEG-4: H.264 at its lines
  expect(offered(src(1080, 9_000, false))).toEqual(["original", "hd", "sd"]); // HD re-encodes it already
  expect(offered(src(null, null))).toEqual(["original", "lower", "hd", "sd"]);
  expect(downloads.target("lower", 2160)).toEqual({ height: 2160, videoKbps: 16000, audioKbps: 192 });
  // 2 h of HD with two audio tracks: (3000 + 2 × 160) kbit/s × 7200 s / 8.
  expect(downloads.estimateBytes("hd", src(1080, 10_000), 2)).toBe(2_988_000_000);
  // A fitting video is copied: never more than the file.
  expect(downloads.estimateBytes("lower", { ...src(720, 1000), bytes: 1000 }, 1)).toBe(1000);
  // HD and SD never bigger than the file either (owner, 13 Dec): a 1080p file at 1 Mbit/s keeps its own bitrate.
  expect(downloads.encodeTarget("hd", src(1080, 1000), 2)).toEqual({ height: 720, videoKbps: 680, audioKbps: 160 });
  expect(downloads.estimateBytes("hd", { ...src(1080, 1000), bytes: 1000 }, 2)).toBe(1000);
  // Lower never above the source's bitrate (owner, 13 Dec): Pingu, an AVI's MPEG-4 at 432 lines, 1293 kbit/s, 5:24.5,
  // 52,449,280 bytes: H.264 at 1293 − 192 = 1101 kbit/s with AAC at 192, so about the file, never the fixed 1392.
  const pingu = { height: 432, kbps: 1293, bytes: 52_449_280, durationMs: 324_520, everywhere: false };
  expect(downloads.encodeTarget("lower", pingu, 1)).toEqual({ height: 432, videoKbps: 1101, audioKbps: 192 });
  expect(downloads.estimateBytes("lower", pingu, 1)).toBe(52_449_280); // 1293 × 324.52 s / 8 is 1.3 KB over: capped
  // A tiny source: each track at most half of its share, the video the rest; fixed targets stay where they are lower.
  expect(downloads.encodeTarget("lower", { ...pingu, kbps: 300 }, 1)).toMatchObject({ videoKbps: 150, audioKbps: 150 });
  expect(downloads.encodeTarget("lower", src(2160, 40_000), 2)).toEqual(downloads.target("lower", 2160));
  expect(downloads.encodeTarget("hd", { ...pingu, height: 1080, kbps: 20_000 }, 1)).toEqual(
    downloads.target("hd", 1080),
  );
  expect(downloads.encodeTarget("sd", { ...pingu, height: 1080, kbps: 1000 }, 1)).toMatchObject({ videoKbps: 872 });
  expect(downloads.estimateBytes("original", src(1080, null), 2)).toBe(9e9);
  expect(downloads.estimateBytes("sd", { ...src(1080, null), durationMs: null }, 1)).toBeNull();
  const ask = { items: ["it_xk3hgb4fe1ryfpyp"], preset: "sd", audio: ["de"] };
  expect(downloads.DownloadInput.parse(ask).subtitles).toEqual([]);
  expect(downloads.DownloadInput.safeParse({ ...ask, audio: [] }).success).toBe(false);
  expect(downloads.DownloadInput.safeParse({ ...ask, preset: "4k" }).success).toBe(false);
});
