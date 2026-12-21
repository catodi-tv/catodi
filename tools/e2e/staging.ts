// Staging as the Test account without leftovers: sign in with the password from a `.local` env file, run, and always
// sign that device out again, also on failure (staging's Test account had 44 stale devices from one-off runs).
// Every harness or one-off script that signs in to staging goes through `withSignIn`. As a CLI:
//
//   bun tools/e2e/staging.ts approve <code> [--env .local/video-test.env]   approves a TV's sign-in code (docs/c1.md)
//   bun tools/e2e/staging.ts get <path> [--env .local/music-test.env]       one authenticated read, the JSON printed
//
// The env file has <P>_URL, <P>_USER and <P>_PASSWORD with P = VIDEO or MUSIC (never printed).
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

export type Account = { url: string; name: string; password: string };
/** One call as the signed-in device: GET without a body, POST with one, unless `method` says otherwise. */
export type Api = (path: string, init?: { method?: string; body?: unknown }) => Promise<Response>;

/** The account in a `.local/*-test.env` file (VIDEO_* or MUSIC_*, whichever it has). */
export function readAccount(file: string): Account {
  const env = Object.fromEntries(
    readFileSync(file, "utf8")
      .split("\n")
      .flatMap((l) => {
        const m = /^\s*([A-Z_]+)=(.*)$/.exec(l);
        return m ? [[m[1], (m[2] as string).trim().replace(/^["']|["']$/g, "")]] : [];
      }),
  ) as Record<string, string>;
  const p = env.VIDEO_URL ? "VIDEO" : "MUSIC";
  const url = (env[`${p}_URL`] ?? "").replace(/\/+$/, "");
  const name = env[`${p}_USER`] ?? "";
  const password = env[`${p}_PASSWORD`] ?? "";
  if (!url || !name || !password) throw new Error(`${file} needs ${p}_URL, ${p}_USER and ${p}_PASSWORD`);
  return { url, name, password };
}

/** Signs in as `device`, runs `fn`, then signs that device out whatever `fn` did. */
export async function withSignIn<T>(
  a: Account,
  device: { name: string; platform?: string },
  fn: (api: Api) => Promise<T>,
  f: typeof fetch = fetch,
): Promise<T> {
  let token = "";
  const api: Api = (path, init = {}) =>
    f(a.url + path, {
      method: init.method ?? (init.body === undefined ? "GET" : "POST"),
      headers: {
        origin: a.url,
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  const r = await api("/api/v1/auth/password", {
    body: {
      name: a.name,
      password: a.password,
      device: { platform: "other", appVersion: "0.0.1", ...device },
    },
  });
  if (!r.ok) throw new Error(`sign-in: ${r.status}`);
  token = ((await r.json()) as { token: string }).token;
  try {
    return await fn(api);
  } finally {
    await api("/api/v1/auth/sign-out", { body: {} }).catch(() => {});
  }
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { env: { type: "string", default: join(resolve(import.meta.dir, "../.."), ".local/video-test.env") } },
  });
  const [cmd, arg] = positionals;
  if ((cmd !== "approve" && cmd !== "get") || !arg) {
    console.log("approve <code> | get <path>  [--env .local/video-test.env]");
    process.exit(2);
  }
  const ok = await withSignIn(readAccount(values.env as string), { name: `staging.ts ${cmd}` }, async (api) => {
    const r =
      cmd === "approve"
        ? await api(`/api/v1/device-codes/${arg.replace(/\D/g, "")}/approve`, { body: {} })
        : await api(arg);
    console.log(r.status, await r.text());
    return r.ok;
  });
  process.exit(ok ? 0 : 1);
}
