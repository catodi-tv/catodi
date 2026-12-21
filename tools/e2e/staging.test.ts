import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readAccount, withSignIn } from "./staging.ts";

const a = { url: "http://staging.test", name: "Test", password: "pw" };

function fakeFetch(signInStatus = 200) {
  const calls: { path: string; auth: string | null }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    const path = url.replace(a.url, "");
    calls.push({ path, auth: new Headers(init.headers).get("authorization") });
    if (path === "/api/v1/auth/password") return Response.json({ token: "tk" }, { status: signInStatus });
    return new Response(null, { status: 204 });
  }) as unknown as typeof fetch;
  return { f, calls };
}

describe("withSignIn", () => {
  test("signs the device out after the run, with its token", async () => {
    const { f, calls } = fakeFetch();
    const out = await withSignIn(a, { name: "probe" }, async (api) => (await api("/api/v1/me")).status, f);
    expect(out).toBe(204);
    expect(calls.map((c) => c.path)).toEqual(["/api/v1/auth/password", "/api/v1/me", "/api/v1/auth/sign-out"]);
    expect(calls.at(-1)?.auth).toBe("Bearer tk");
  });

  test("signs out when the run throws, and rethrows", async () => {
    const { f, calls } = fakeFetch();
    const run = withSignIn(
      a,
      { name: "probe" },
      async () => {
        throw new Error("boom");
      },
      f,
    );
    await expect(run).rejects.toThrow("boom");
    expect(calls.at(-1)?.path).toBe("/api/v1/auth/sign-out");
  });

  test("a refused sign-in runs nothing and signs nothing out", async () => {
    const { f, calls } = fakeFetch(401);
    await expect(withSignIn(a, { name: "probe" }, async () => 1, f)).rejects.toThrow("sign-in: 401");
    expect(calls.map((c) => c.path)).toEqual(["/api/v1/auth/password"]);
  });
});

test("readAccount takes VIDEO_* or MUSIC_* and trims the URL's slash", () => {
  const dir = mkdtempSync(join(tmpdir(), "staging-env-"));
  writeFileSync(join(dir, "m.env"), 'MUSIC_URL=http://m.test/\nMUSIC_USER="Test"\nMUSIC_PASSWORD=x=y\n');
  expect(readAccount(join(dir, "m.env"))).toEqual({ url: "http://m.test", name: "Test", password: "x=y" });
  writeFileSync(join(dir, "v.env"), "VIDEO_URL=http://v.test\nVIDEO_USER=Test\n");
  expect(() => readAccount(join(dir, "v.env"))).toThrow("VIDEO_PASSWORD");
});
