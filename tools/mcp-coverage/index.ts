// `bun tools/mcp-coverage`: every admin route (an operation marked `x-catodi-admin: true` in the server's
// openapi.json) needs an MCP tool that lists its operationId in `covers`, or a written `x-catodi-mcp-exempt` reason
// (architecture §4, "AI first"). Tools that cover a route that does not exist fail too, and so does a covering tool
// still on a stub (its `run` throws `server.not-implemented`): coverage counts only what is built, except the stubs a
// wave's contract committed for its builders (`PENDING`), each named with the package that builds it.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { McpTool } from "@catodi/kernel";
import { registry } from "@catodi/kernel";
import { MODULES } from "@catodi/server/app.ts";

type Operation = { operationId?: string; "x-catodi-admin"?: boolean; "x-catodi-mcp-exempt"?: string };
type Doc = { paths?: Record<string, Record<string, Operation>> };

// ponytail: reads the tool's source text; a stub hidden behind a helper call would slip through. Add a `stub` flag on
// McpTool if stubs ever come back in a form this misses.
const STUB = /notImplemented|not-implemented|stubRun/;

/**
 * Stub tools of the running wave's contract → the package that builds each. A builder deletes its tools' lines in the
 * commit that builds them (a listed tool that is no longer a stub fails); the list is empty when the wave is done.
 */
export const PENDING: Record<string, string> = {};

export function coverage(doc: Doc, tools: Iterable<McpTool>, pending: Record<string, string> = PENDING): string[] {
  const covered = new Map<string, string>();
  const problems: string[] = [];
  for (const t of tools) {
    const stub = STUB.test(String(t.run));
    if (t.name in pending && !stub)
      problems.push(`MCP tool ${t.name} is built: delete its line from PENDING in tools/mcp-coverage`);
    else if (t.covers?.length && stub && !(t.name in pending))
      problems.push(`MCP tool ${t.name} covers admin routes but is a stub`);
    for (const op of t.covers ?? []) covered.set(op, t.name);
  }
  const ids = new Set<string>();
  for (const [path, item] of Object.entries(doc.paths ?? {})) {
    for (const [method, op] of Object.entries(item)) {
      if (op.operationId) ids.add(op.operationId);
      if (!op["x-catodi-admin"]) continue;
      const where = `${method.toUpperCase()} ${path}`;
      if (!op.operationId) problems.push(`${where} is an admin route without an operationId`);
      else if (!covered.has(op.operationId) && !op["x-catodi-mcp-exempt"]?.trim())
        problems.push(`${where} (${op.operationId}) is an admin route with no MCP tool: add one that covers it`);
    }
  }
  for (const [op, tool] of covered)
    if (!ids.has(op)) problems.push(`MCP tool ${tool} covers "${op}", which is not a route`);
  return problems;
}

if (import.meta.main) {
  const doc = JSON.parse(readFileSync(resolve(import.meta.dir, "../../servers/catodi/openapi.json"), "utf8"));
  const problems = coverage(doc, registry(MODULES).mcpTools.values());
  for (const p of problems) console.error(`✗ ${p}`);
  for (const [tool, wp] of Object.entries(PENDING)) console.warn(`… ${tool} is a stub until ${wp}`);
  process.exit(problems.length ? 1 : 0);
}
