import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { boardFile, boardRoutes, designRoutes, finePointer, problems, serve, WIDTHS } from "./screenshots.ts";

test("only 1024 and 1440 get the forced fine pointer; TV 1920 stays coarse", () => {
  expect(WIDTHS.filter(finePointer)).toEqual([1024, 1440]);
});

test("problems lists axe violations and sideways scroll, nothing for a clean page", () => {
  expect(problems("a.png", { data: { violations: [] } }, 0)).toEqual([]);
  expect(problems("a.png", { data: { violations: [{ id: "region", impact: "moderate", nodeCount: 2 }] } }, 12)).toEqual(
    ["a.png: axe region (moderate) on 2 nodes", "a.png: scrolls sideways by 12 px"],
  );
});

const dist = mkdtempSync(join(tmpdir(), "shots-"));
afterAll(() => rmSync(dist, { recursive: true, force: true }));

test("serve gives files, falls back to index.html and passes /api/* on", async () => {
  writeFileSync(join(dist, "index.html"), "INDEX");
  writeFileSync(join(dist, "app.js"), "JS");
  const api = Bun.serve({ port: 0, fetch: (req) => new Response(`API ${new URL(req.url).pathname}`) });
  const s = serve(dist, `http://127.0.0.1:${api.port}`);
  const get = async (p: string) => (await fetch(`http://127.0.0.1:${s.port}${p}`)).text();
  expect(await get("/app.js")).toBe("JS");
  expect(await get("/some/route")).toBe("INDEX");
  expect(await get("/api/v1/health")).toBe("API /api/v1/health");
  s.stop(true);
  api.stop(true);
});

test("design: DESIGN pairs override and extend the board table, bad pairs are ignored", () => {
  const t = designRoutes("DeskFilm=/title/ti_1 Main=/browse/movie junk Bad=nope", { Main: "/" });
  expect(t).toEqual({ Main: "/browse/movie", DeskFilm: "/title/ti_1" });
});

test("design: board paths map to the snapshot's files and nothing else", () => {
  expect(boardFile("ds/catodi/tokens.css", "/d")).toBe("/d/system/tokens.css");
  expect(boardFile("ds/catodi/components/bundle.css", "/d")).toBe("/d/system/components/bundle.css");
  expect(boardFile("Main.dc.html", "/d")).toBe("/d/screens/Main.dc.html");
  expect(boardFile("support.js", "/d")).toEndWith("screenshots-board.js");
  expect(boardFile("../secrets.txt", "/d")).toBeNull();
  expect(boardFile("x/Main.dc.html", "/d")).toBeNull();
});

test("design: every board in the table exists on the canvas", () => {
  const canvas = JSON.parse(readFileSync(join(import.meta.dir, "../docs/design/catodi/screens/canvas.json"), "utf8"));
  for (const b of Object.keys(boardRoutes)) expect(Object.keys(canvas.boards)).toContain(`${b}.dc.html`);
});
