// Every ID-shaped parameter of every MCP tool, on both servers, accepts the IDs the server really issues (an `it_`
// schema once wanted 26 characters where items have 16, so watch_state and markers took no real ID at all).
import { expect, test } from "bun:test";
import { CATALOGUE, type CataloguePrefix, catalogueId, copyId, newId, PREFIXES, type TimePrefix } from "@catodi/ids";
import { type McpTool, registry } from "@catodi/kernel";
import { MODULES as MUSIC } from "@catodi/music-server/app.ts";
import { MODULES as VIDEO } from "@catodi/server/app.ts";
import { inputSchema } from "../../core/mcp/server.ts";
import { mintId } from "../../products/music/scan/place.ts";

const MUSIC_KINDS = { ar: "artist", al: "album", tr: "track", ge: "genre" } as const;

/** One ID of this prefix, made by the code that mints it on the server. */
function issued(prefix: string): string {
  if (prefix in MUSIC_KINDS) return mintId(MUSIC_KINDS[prefix as keyof typeof MUSIC_KINDS], "probe");
  if (prefix === "cp") return copyId(catalogueId("it", "name:probe"), null, null);
  if ((CATALOGUE as readonly string[]).includes(prefix)) return catalogueId(prefix as CataloguePrefix, "name:probe");
  if (prefix in PREFIXES) return newId(prefix as TimePrefix);
  throw new Error(`no server issues ${prefix}_ IDs`);
}

/** Every `pattern` in a JSON Schema, with the path it sits at. */
function patterns(node: unknown, path: string, out: [string, string][] = []): [string, string][] {
  if (Array.isArray(node)) for (const [i, n] of node.entries()) patterns(n, `${path}[${i}]`, out);
  else if (node && typeof node === "object")
    for (const [k, v] of Object.entries(node)) {
      if (k === "pattern" && typeof v === "string") out.push([path, v]);
      else patterns(v, `${path}.${k}`, out);
    }
  return out;
}

// `tr_…|ep_…` names its prefixes; music's TrackId writes the track side as `[a-z]{2}_`, which is a track.
const prefixesIn = (p: string) => [
  ...new Set(
    [...p.matchAll(/(?:^|[(|^:])([a-z]{2})_/g)]
      .map((m) => m[1] as string)
      .concat(p.includes("[a-z]{2}_") ? ["tr"] : []),
  ),
];

const servers = { video: VIDEO, music: MUSIC };

for (const [server, modules] of Object.entries(servers))
  test(`${server}: every ID parameter of every MCP tool takes the IDs the server issues`, () => {
    const tools: McpTool[] = [...registry(modules).mcpTools.values()];
    const problems: string[] = [];
    let checked = 0;
    for (const t of tools) {
      // The schema agents get from tools/list: a sub-schema used twice sits once under $defs, walked like the rest.
      const schema = inputSchema(t);
      for (const [path, pattern] of patterns(schema, t.name))
        for (const prefix of prefixesIn(pattern)) {
          checked++;
          let id: string;
          try {
            id = issued(prefix);
          } catch (e) {
            problems.push(`${path}: ${(e as Error).message}`);
            continue;
          }
          // A share token is the share's ID, a dot and its key.
          const value = pattern.includes("\\.") ? `${id}.${"a".repeat(22)}` : id;
          if (!new RegExp(pattern).test(value)) problems.push(`${path} (${pattern}) refuses ${value}`);
          // Exactly: one character more is no ID of ours.
          const longer = value.replace(id, `${id}0`);
          if (new RegExp(pattern).test(longer)) problems.push(`${path} (${pattern}) takes ${longer}`);
        }
    }
    expect(problems).toEqual([]);
    expect(checked).toBeGreaterThan(5);
  });
