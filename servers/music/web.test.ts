import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APP_ROUTES, appNotFound, encodings, firstDir, webFiles } from "./web.ts";

const root = mkdtempSync(join(tmpdir(), "music-web-"));
const app = join(root, "app");
mkdirSync(join(app, "_expo"), { recursive: true });
writeFileSync(join(app, "index.html"), "<p>app</p>");
writeFileSync(join(app, "favicon.svg"), "<svg/>");
writeFileSync(join(app, "_expo/a.js"), "1");
writeFileSync(join(root, "secret.txt"), "no");
afterAll(() => rmSync(root, { recursive: true, force: true }));

const web = webFiles(app);
const get = (path: string, method = "GET") => web(new Request(`http://h:7787${path}`, { method }));
const text = async (path: string) => (await get(path)?.text()) ?? "(api)";

test("the app's files and its shell for every route; the API is left alone", async () => {
  expect(await text("/")).toBe("<p>app</p>");
  expect(await text("/album/al_x")).toBe("<p>app</p>");
  expect(await text("/admin/users")).toBe("<p>app</p>");
  // The pages core's links open: setup, invite, recovery, TV and agent approval, OAuth consent.
  for (const p of ["/setup", "/join", "/recover", "/approve-tv", "/approve/ap_x", "/oauth/consent"])
    expect(await text(p)).toBe("<p>app</p>");
  expect(await text("/_expo/a.js")).toBe("1");
  for (const p of ["/api/v1/hello", "/link", "/mcp", "/_expo/gone.js", "/nope", "/album/a/b"])
    expect(get(p)).toBeUndefined();
  expect(get("/", "POST")).toBeUndefined();
});

test("pages refuse framing; paths never leave the folder; caching", async () => {
  expect(get("/")?.headers.get("x-frame-options")).toBe("DENY");
  expect(await text("/%2e%2e/secret.txt")).toBe("(api)");
  expect(await text("/..%2fsecret.txt")).toBe("(api)");
  expect(get("/_expo/a.js")?.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
  expect(get("/favicon.svg")?.headers.get("cache-control")).toBe("no-cache");
});

test("without a built app nothing is served; firstDir picks the first built folder", () => {
  expect(webFiles(undefined)(new Request("http://h/"))).toBeUndefined();
  expect(firstDir(join(root, "none"), app)).toBe(app);
});

test("every screen of the Music app gets its shell", () => {
  const dir = join(import.meta.dir, "../../apps/music/app");
  const screens = (readdirSync(dir, { recursive: true }) as string[])
    .filter((f) => f.endsWith(".tsx") && !/(^|\/)[_+]/.test(f))
    .map(
      (f) =>
        `/${f
          .replace(/\.tsx$/, "")
          .replace(/(^|\/)index$/, "")
          .replace(/\[(\w+)\]/g, "x_1")}`,
    );
  expect(screens.length).toBeGreaterThan(8);
  for (const s of screens) expect(APP_ROUTES.test(s), s).toBe(true);
});

test("Accept-Encoding: br before gzip, q=0 refuses one", () => {
  const names = (a: string | null) => encodings(a).map(([e]) => e);
  expect(names("gzip, deflate, br")).toEqual(["br", "gzip"]);
  expect(names("br;q=0, gzip")).toEqual(["gzip"]);
  expect(names("*;q=0.5, br;q=0")).toEqual(["gzip"]);
  expect(names(null)).toEqual([]);
});

test("precompressed variants with the original's headers; missing one falls back; HEAD and ranges over HTTP", async () => {
  writeFileSync(join(app, "_expo/z.js"), "plain");
  writeFileSync(join(app, "_expo/z.js.br"), "BR");
  writeFileSync(join(app, "index.html.gz"), "GZ-HTML");
  const ask = (path: string, ae?: string) =>
    web(new Request(`http://h${path}`, { headers: ae ? { "accept-encoding": ae } : {} }));
  const br = ask("/_expo/z.js", "gzip, br");
  expect(await br?.text()).toBe("BR");
  expect(br?.headers.get("content-encoding")).toBe("br");
  expect(br?.headers.get("content-type")).toStartWith("text/javascript");
  expect(br?.headers.get("vary")).toBe("accept-encoding");
  expect(br?.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
  expect(await ask("/_expo/z.js", "gzip")?.text()).toBe("plain");
  const page = ask("/library", "br, gzip");
  expect(await page?.text()).toBe("GZ-HTML");
  expect(page?.headers.get("content-type")).toStartWith("text/html");
  expect(page?.headers.get("cache-control")).toBe("no-cache");
  expect(await ask("/library")?.text()).toBe("<p>app</p>");
  const server = Bun.serve({ port: 0, fetch: (req) => web(req) ?? new Response("api", { status: 404 }) });
  try {
    const url = `http://127.0.0.1:${server.port}/_expo/z.js`;
    const head = await fetch(url, { method: "HEAD", headers: { "accept-encoding": "br" }, decompress: false });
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
