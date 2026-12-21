import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createLogger, kernelErrors, type McpTool, Problem, registry } from "@catodi/kernel";
import * as music from "@catodi/music-server/app.ts";
import { MODULES } from "@catodi/server/app.ts";
import postgres from "postgres";
import { coverage } from "./index.ts";

const tool = (covers: string[]): McpTool => ({
  name: "libraries",
  description: "Libraries.",
  scope: "admin.write",
  covers,
  run: async () => ({}),
});
const doc = {
  paths: {
    "/api/v1/libraries": {
      get: { operationId: "listLibraries" },
      post: { operationId: "createLibrary", "x-catodi-admin": true },
    },
    "/api/v1/logs": {
      get: { operationId: "getLogs", "x-catodi-admin": true, "x-catodi-mcp-exempt": "Read by the admin page only." },
    },
  },
};

test("an admin route without a tool fails", () => {
  expect(coverage(doc, [], {})).toEqual([
    "POST /api/v1/libraries (createLibrary) is an admin route with no MCP tool: add one that covers it",
  ]);
});

test("a covering tool or a written exemption passes", () => {
  expect(coverage(doc, [tool(["createLibrary"])], {})).toEqual([]);
});

test("a tool covering a route that does not exist fails", () => {
  expect(coverage(doc, [tool(["createLibrary", "deleteLibrary"])], {})).toEqual([
    'MCP tool libraries covers "deleteLibrary", which is not a route',
  ]);
});

test("a covering tool still on a stub fails", () => {
  const stub: McpTool = {
    ...tool(["createLibrary"]),
    run: async () => {
      throw new Problem(kernelErrors.notImplemented);
    },
  };
  expect(coverage(doc, [stub], {})).toEqual(["MCP tool libraries covers admin routes but is a stub"]);
  // A wave's pending stub passes until it is built; then its PENDING line must go.
  expect(coverage(doc, [stub], { libraries: "W9.9" })).toEqual([]);
  expect(coverage(doc, [tool(["createLibrary"])], { libraries: "W9.9" })).toEqual([
    "MCP tool libraries is built: delete its line from PENDING in tools/mcp-coverage",
  ]);
});

test("the Catodi server is covered", () => {
  const committed = JSON.parse(readFileSync(resolve(import.meta.dir, "../../servers/catodi/openapi.json"), "utf8"));
  expect(coverage(committed, registry(MODULES).mcpTools.values())).toEqual([]);
});

test("the Music server is covered", async () => {
  // Music has no committed openapi.json yet (INFRA-6 in docs/handoff.md): its document comes from a boot on a throwaway schema.
  const data = mkdtempSync(join(tmpdir(), "catodi-music-coverage-"));
  const url = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
  const schema = `coverage_${crypto.randomUUID().replaceAll("-", "").slice(0, 10)}`;
  const pg = postgres(url, { max: 1, onnotice: () => {} });
  await pg.unsafe(`CREATE SCHEMA "${schema}"`);
  try {
    const env = { CATODI_DATA: data, DATABASE_URL: `${url}?search_path=${schema}` };
    const { app, booted, close } = await music.buildApp({ env, log: createLogger("error", () => {}) });
    await close();
    expect(coverage(music.document(app) as never, booted.mcpTools.values())).toEqual([]);
  } finally {
    await pg.unsafe(`DROP SCHEMA "${schema}" CASCADE`);
    await pg.end();
    rmSync(data, { recursive: true, force: true });
  }
});
