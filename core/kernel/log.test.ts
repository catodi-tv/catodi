import { expect, test } from "bun:test";
import { createLogger, logRequest, maskTokens, noteRoute, SLOW_REQUEST_MS } from "./log.ts";

const capture = () => {
  const lines: string[] = [];
  return {
    lines,
    log: createLogger(
      "debug",
      (l) => lines.push(l),
      () => new Date(0),
    ),
  };
};

test("deep nesting never writes secrets in clear", () => {
  const { lines, log } = capture();
  log("info", "x", { a: { b: { c: { d: { e: { authorization: "Bearer SECRET" } } } } } });
  expect(lines[0]).not.toContain("SECRET");
});

test("a secret-looking key never reaches the log", () => {
  const { lines, log } = capture();
  log("info", "x", { password: "hunter2", apiKey: "k1", nested: [{ sessionToken: "t1" }], cookie: "c1" });
  for (const s of ["hunter2", "k1", "t1", "c1"]) expect(lines[0]).not.toContain(s);
});

test("bearer tokens are masked in any string, the message and errors", () => {
  const { lines, log } = capture();
  const token = `ctk_w_${"A".repeat(43)}`;
  log("error", `worker ${token} failed`, { stderr: `argv --auth ${token}`, err: new Error(`bad ${token}`) });
  expect(lines[0]).not.toContain("A".repeat(43));
  expect(lines[0]).toContain("ctk_w_[redacted]");
});

test("caller fields cannot overwrite level or msg", () => {
  const { lines, log } = capture();
  log("error", "boom", { level: "debug", msg: "fake" });
  expect(JSON.parse(lines[0] as string)).toMatchObject({
    level: "error",
    msg: "boom",
    time: "1970-01-01T00:00:00.000Z",
  });
});

test("lines below the level are dropped", () => {
  const lines: string[] = [];
  const log = createLogger("warn", (l) => lines.push(l));
  log("info", "quiet");
  log("warn", "loud");
  expect(lines).toHaveLength(1);
});

test("every secret shape is masked inside any string", () => {
  const jwt = `eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0bWRiIn0.${"S".repeat(43)}`;
  const sealed = `v1.${"B".repeat(60)}`;
  const text = [
    `GET /s/1764000000.${"M".repeat(43)}/hls/jb_x/seg_00001.m4s`,
    "Authorization: Bearer abcdefgh12345678",
    "Cookie: catodi=plainCookieValue; other=1",
    "http://radarr:7878/api?apikey=arrKey123&q=x",
    `tmdb ${jwt}`,
    `sealed ${sealed}`,
  ].join("\n");
  const out = maskTokens(text);
  for (const s of ["M".repeat(43), "abcdefgh12345678", "plainCookieValue", "arrKey123", "S".repeat(43), "B".repeat(60)])
    expect(out).not.toContain(s);
  expect(out).toContain("/s/…/hls/jb_x/seg_00001.m4s");
  expect(out).toContain("q=x");
  // ffmpeg's own words stay readable.
  expect(maskTokens("-keyint_min 48 -cookies none /media/s/Film.mkv")).toBe(
    "-keyint_min 48 -cookies none /media/s/Film.mkv",
  );
});

test("a refused request's line names its code and masked params; a fine one stays short", async () => {
  const { lines, log } = capture();
  const problem = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/problem+json" } });
  const setup = new Request("http://h/api/v1/setup?code=SECRETCODE", { method: "POST" });
  noteRoute(setup, "/api/v1/setup");
  await logRequest(
    log,
    setup,
    problem(409, { code: "files.name-taken", params: { name: "de", password: "hunter2", note: "ctk_s_abcdefgh" } }),
    12.4,
  );
  await logRequest(
    log,
    new Request("http://h/api/v1/x"),
    problem(500, { code: "server.internal-error", params: {} }),
    3,
  );
  await logRequest(log, new Request("http://h/api/v1/me"), new Response("{}", { status: 200 }), 1);
  await logRequest(log, new Request("http://h/y"), new Response("<html>", { status: 502 }), 1);
  const [refused, broken, fine, gateway] = lines.map((l) => JSON.parse(l));
  expect(refused).toMatchObject({
    level: "info",
    msg: "request",
    method: "POST",
    route: "/api/v1/setup",
    status: 409,
    ms: 12,
    code: "files.name-taken",
    params: { name: "de", password: "[redacted]", note: "ctk_s_[redacted]" },
  });
  expect(lines[0]).not.toContain("SECRETCODE");
  expect(lines[0]).not.toContain("hunter2");
  expect(broken).toMatchObject({ level: "error", status: 500, code: "server.internal-error" });
  expect(broken.params).toBeUndefined();
  expect(Object.keys(fine).sort()).toEqual(["level", "method", "ms", "msg", "route", "status", "time"]);
  expect(gateway).toMatchObject({ level: "error", status: 502 });
  expect(gateway.code).toBeUndefined();
});

test("the line names the route pattern, never the path or query; a slow request is a warning", async () => {
  const { lines, log } = capture();
  const share = new Request("http://h/s/abcdefghijklmnop/art/al_1?w=300&sig=SECRET");
  noteRoute(share, "/s/:token/art/:al");
  await logRequest(log, share, new Response(null, { status: 200 }), SLOW_REQUEST_MS + 1);
  await logRequest(log, new Request("http://h/assets/app.js?v=1"), new Response("", { status: 200 }), 2, true);
  await logRequest(log, new Request("http://h/nothing/al_42"), new Response("", { status: 404 }), 0.4);
  const [slow, web, none] = lines.map((l) => JSON.parse(l));
  expect(slow).toMatchObject({ level: "warn", msg: "slow request", route: "/s/:token/art/:al", ms: 1001 });
  expect(lines[0]).not.toContain("abcdefghijklmnop");
  expect(lines[0]).not.toContain("SECRET");
  expect(lines[0]).not.toContain("w=300");
  expect(web).toMatchObject({ level: "info", route: "web", ms: 2 });
  expect(none).toMatchObject({ route: "-", status: 404, ms: 0 });
  expect(lines[2]).not.toContain("al_42");
  // Machine routes: a fine answer is debug, a failed one still info.
  for (const [route, status] of [
    ["/api/v1/health", 200],
    ["/api/v1/workers/:wk/claims", 204],
    ["/api/v1/workers/:wk/claims", 409],
  ] as const) {
    const r = new Request("http://h/x");
    noteRoute(r, route);
    await logRequest(log, r, new Response(null, { status }), 1);
  }
  expect(lines.slice(3).map((l) => JSON.parse(l).level)).toEqual(["debug", "debug", "info"]);
  // A claim long poll waits on purpose: never a "slow request", debug when fine, info when refused.
  for (const status of [204, 200, 409]) {
    const r = new Request("http://h/x", { method: "POST" });
    noteRoute(r, "/api/v1/workers/:wk/claims");
    await logRequest(log, r, new Response(null, { status }), 25_000);
  }
  expect(lines.slice(6).map((l) => [JSON.parse(l).level, JSON.parse(l).msg])).toEqual([
    ["debug", "request"],
    ["debug", "request"],
    ["info", "request"],
  ]);
  // The TV remote's wait is a long poll too.
  const wait = new Request("http://h/x");
  noteRoute(wait, "/api/v1/remote/wait");
  await logRequest(log, wait, new Response(null, { status: 200 }), 25_000);
  expect(JSON.parse(lines.pop() as string)).toMatchObject({ level: "debug", msg: "request" });
  // Another worker route that is slow is still a warning.
  const hb = new Request("http://h/x");
  noteRoute(hb, "/api/v1/workers/:wk/heartbeat");
  await logRequest(log, hb, new Response(null, { status: 204 }), 5000);
  expect(JSON.parse(lines[9] as string)).toMatchObject({ level: "warn", msg: "slow request" });
  // A 5xx stays an error, slow or not.
  await logRequest(log, new Request("http://h/"), new Response("", { status: 503 }), 5000);
  expect(JSON.parse(lines[10] as string)).toMatchObject({ level: "error", msg: "request" });
});

test("logging a refused request leaves its body readable for the client", async () => {
  const { log } = capture();
  const res = new Response(JSON.stringify({ code: "auth.throttled" }), {
    status: 429,
    headers: { "content-type": "application/problem+json" },
  });
  await logRequest(log, new Request("http://h/"), res, 1);
  expect(await res.json()).toEqual({ code: "auth.throttled" });
});
