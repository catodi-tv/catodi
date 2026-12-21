import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APP_ROUTES, appNotFound, encodings, firstDir, webFiles } from "./web.ts";

const root = mkdtempSync(join(tmpdir(), "catodi-web-"));
const app = join(root, "app");
const tv = join(root, "tv");
mkdirSync(join(app, "_expo"), { recursive: true });
writeFileSync(join(app, "favicon.svg"), "<svg/>");
mkdirSync(tv);
writeFileSync(join(app, "index.html"), "<p>app</p>");
writeFileSync(join(app, "_expo/a.js"), "1");
writeFileSync(join(root, "secret.txt"), "no");
writeFileSync(join(tv, "index.html"), "<p>tv</p>");
writeFileSync(join(tv, "main.js"), "2");
afterAll(() => rmSync(root, { recursive: true, force: true }));

const web = webFiles({ app, tv });
const get = (path: string, method = "GET") => web(new Request(`http://h:7787${path}`, { method }));
const text = async (path: string) => (await get(path)?.text()) ?? "(api)";

test("the app's files, its shell for every route, tv-web under /tv/, and the API left alone", async () => {
  expect(await text("/_expo/a.js")).toBe("1");
  expect(await text("/setup")).toBe("<p>app</p>");
  expect(await text("/approve/ap_x")).toBe("<p>app</p>");
  expect(await text("/oauth/consent")).toBe("<p>app</p>");
  expect(await text("/oauth/authorize")).toBe("(api)");
  expect(await text("/tv/")).toBe("<p>tv</p>");
  expect(await text("/tv/main.js")).toBe("2");
  expect(get("/tv")?.headers.get("location")).toBe("/tv/");
  expect(get("/tv/nope.js")).toBeUndefined();
  for (const p of ["/api/v1/hello", "/link", "/link/confirm", "/mcp", "/_expo/gone.js", "/nope", "/setup/x"])
    expect(get(p)).toBeUndefined();
  expect(get("/setup", "POST")).toBeUndefined();
});

test("pages refuse framing; paths never leave the folder", async () => {
  expect(get("/approve/ap_x")?.headers.get("x-frame-options")).toBe("DENY");
  expect(get("/")?.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
  expect(await text("/%2e%2e/secret.txt")).toBe("(api)");
  expect(await text("/..%2fsecret.txt")).toBe("(api)");
  expect(await text("/tv/..%2f..%2fsecret.txt")).toBe("(api)");
});

test("without built clients nothing is served; firstDir picks the first built folder", () => {
  expect(webFiles({})(new Request("http://h/setup"))).toBeUndefined();
  expect(firstDir(join(root, "none"), tv, app)).toBe(tv);
});

test("hashed files are cached for good, the shell and fixed names revalidate", () => {
  expect(get("/_expo/a.js")?.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
  for (const p of ["/", "/setup", "/favicon.svg", "/tv/", "/tv/main.js"])
    expect(get(p)?.headers.get("cache-control")).toBe("no-cache");
});

test("every screen of the app gets its shell", () => {
  const dir = join(import.meta.dir, "../../apps/app/app");
  const screens = (readdirSync(dir, { recursive: true }) as string[])
    .filter((f) => f.endsWith(".tsx") && !/(^|\/)[_+]/.test(f))
    .map(
      (f) =>
        `/${f
          .replace(/\.tsx$/, "")
          .replace(/(^|\/)index$/, "")
          .replace(/\[(\w+)\]/g, "x_1")}`,
    );
  expect(screens.length).toBeGreaterThan(10);
  for (const s of screens) expect(APP_ROUTES.test(s), s).toBe(true);
});

test("Accept-Encoding: br before gzip, q=0 and an absent * refuse one, junk refuses all", () => {
  const names = (a: string | null) => encodings(a).map(([e]) => e);
  expect(names("gzip, deflate, br, zstd")).toEqual(["br", "gzip"]);
  expect(names("gzip;q=1, br;q=0.1")).toEqual(["br", "gzip"]);
  expect(names("br;q=0, gzip")).toEqual(["gzip"]);
  expect(names("BR ; Q=0 , gzip;q=0")).toEqual([]);
  expect(names("*")).toEqual(["br", "gzip"]);
  expect(names("*;q=0.5, br;q=0")).toEqual(["gzip"]);
  expect(names("identity")).toEqual([]);
  expect(names("br;q=x")).toEqual([]);
  expect(names(null)).toEqual([]);
});

test("precompressed variants: the best one taken, a missing one falls back, headers of the original", async () => {
  writeFileSync(join(app, "_expo/z.js"), "plain");
  writeFileSync(join(app, "_expo/z.js.br"), "BR");
  writeFileSync(join(app, "_expo/z.js.gz"), "GZ");
  writeFileSync(join(app, "index.html.gz"), "GZ-HTML");
  const ask = (path: string, ae?: string, extra: Record<string, string> = {}) =>
    web(new Request(`http://h${path}`, { headers: { ...(ae ? { "accept-encoding": ae } : {}), ...extra } }));
  const br = ask("/_expo/z.js", "gzip, br");
  expect(await br?.text()).toBe("BR");
  expect(br?.headers.get("content-encoding")).toBe("br");
  expect(br?.headers.get("content-type")).toStartWith("text/javascript");
  expect(br?.headers.get("vary")).toBe("accept-encoding");
  expect(br?.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
  expect(await ask("/_expo/z.js", "gzip")?.text()).toBe("GZ");
  expect(await ask("/_expo/z.js", "br;q=0, gzip;q=0")?.text()).toBe("plain");
  const plain = ask("/_expo/z.js");
  expect(await plain?.text()).toBe("plain");
  expect(plain?.headers.get("content-encoding")).toBeNull();
  expect(plain?.headers.get("vary")).toBe("accept-encoding");
  // A range is over the file's own bytes.
  expect(await ask("/_expo/z.js", "br", { range: "bytes=0-1" })?.text()).toBe("plain");
  // The shell has only .gz: br falls back to it; the route keeps its own headers.
  const page = ask("/approve/ap_x", "br, gzip");
  expect(await page?.text()).toBe("GZ-HTML");
  expect(page?.headers.get("content-encoding")).toBe("gzip");
  expect(page?.headers.get("content-type")).toStartWith("text/html");
  expect(page?.headers.get("cache-control")).toBe("no-cache");
  expect(page?.headers.get("x-frame-options")).toBe("DENY");
  expect(await ask("/favicon.svg", "br, gzip")?.text()).toBe("<svg/>");
});

test("over HTTP: HEAD sends the variant's headers without a body; a range still works", async () => {
  const server = Bun.serve({ port: 0, fetch: (req) => web(req) ?? new Response("api", { status: 404 }) });
  try {
    const url = `http://127.0.0.1:${server.port}/_expo/z.js`;
    const head = await fetch(url, { method: "HEAD", headers: { "accept-encoding": "br" }, decompress: false });
    expect(head.status).toBe(200);
    expect(head.headers.get("content-encoding")).toBe("br");
    expect(head.headers.get("content-length")).toBe("2");
    expect(await head.text()).toBe("");
    const range = await fetch(url, { headers: { range: "bytes=1-3", "accept-encoding": "br" }, decompress: false });
    expect(range.status).toBe(206);
    expect(await range.text()).toBe("lai");
  } finally {
    server.stop(true);
  }
});

test("a browser opening an unknown address gets the app with a 404; the API and other clients keep the JSON", async () => {
  const problem = () => new Response("{}", { status: 404, headers: { "content-type": "application/problem+json" } });
  const html = { accept: "text/html,application/xhtml+xml" };
  const miss = (path: string, headers: Record<string, string> = html) =>
    appNotFound(app)(new Request(`http://h${path}`, { headers }), problem());
  const page = miss("/nope/here");
  expect(page.status).toBe(404);
  expect(await page.text()).toBe("<p>app</p>");
  for (const res of [miss("/api/v1/nope"), miss("/mcp"), miss("/nope/here", { accept: "application/json" })])
    expect(res.headers.get("content-type")).toBe("application/problem+json");
  // A server page's own HTML 404 and a missing app build stay as they are.
  const own = new Response("<p>gone</p>", { status: 404, headers: { "content-type": "text/html" } });
  expect(appNotFound(app)(new Request("http://h/link/x", { headers: html }), own)).toBe(own);
  expect((await appNotFound(undefined)(new Request("http://h/nope", { headers: html }), problem())).status).toBe(404);
});
