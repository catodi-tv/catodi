// What a refused MCP call says (spec.md "Errors"): every validation problem names its field, the allowed values or the
// kind of ID it takes, and the tool to call next. An ID that has the right prefix but no such thing behind it is a
// plain not-found. One place for every tool, from the tool's own JSON Schema; tools only throw
// `Problem(invalidInput, { field })` for a field their action needs.
import { type ErrorDef, kernelErrors, Problem } from "@catodi/kernel";
import type { z } from "zod";
import { mcpErrors } from "./tokens.ts";

type Json = Record<string, unknown>;

/** What an ID prefix names, and the tools that hand such IDs out: the first one the server has is named. */
const ID_KINDS: Record<string, [string, ...string[]]> = {
  al: ["album", "music_search"],
  ar: ["artist", "music_search"],
  tr: ["track", "music_search"],
  ge: ["genre", "music_search"],
  ti: ["title", "search_library"],
  se: ["season", "search_library"],
  it: ["item", "title_get", "search_library"],
  cp: ["copy", "title_get", "search_library"],
  mf: ["file", "library_health", "music_health"],
  pe: ["person", "people"],
  co: ["collection", "collections"],
  lb: ["library", "libraries"],
  us: ["person", "users"],
  dv: ["device", "users"],
  jb: ["job", "jobs"],
  wk: ["worker", "workers"],
  rq: ["request", "requests", "request_decide"],
  tg: ["request target", "request_targets"],
  ls: ["list", "lists"],
  ps: ["playback session", "playback_sessions"],
  pr: ["profile", "profiles"],
  rp: ["playback report", "playback_reports"],
  cr: ["content report", "content_reports"],
  ag: ["agent token", "agent_connections"],
  iv: ["invite", "invites"],
  sh: ["guest link", "share_links", "shares_admin"],
  pc: ["podcast", "music_podcasts"],
  ep: ["episode", "music_podcasts"],
  mx: ["mix", "music_discover"],
  pl: ["playlist", "music_playlists"],
  ap: ["approval"],
};

const prefixOf = (pattern: unknown) =>
  typeof pattern === "string" ? /^\/?\^([a-z]{2})_/.exec(pattern)?.[1] : undefined;
/** An echoed value, cut short: an agent may paste anything into an ID field. */
const clip = (v: string) => (v.length > 64 ? `${v.slice(0, 64)}…` : v);
const isObject = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);

/** The schema with every `$ref` to its `$defs` written out (cached per schema). */
const inlined = new WeakMap<Json, Json>();
function inline(schema: Json): Json {
  const defs = (schema.$defs ?? {}) as Json;
  const walk = (v: unknown, depth: number): unknown => {
    if (Array.isArray(v)) return v.map((x) => walk(x, depth));
    if (!isObject(v) || depth > 20) return v;
    if (typeof v.$ref === "string") return walk(defs[v.$ref.replace("#/$defs/", "")], depth + 1);
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, depth)]));
  };
  const out = inlined.get(schema) ?? (walk(schema, 0) as Json);
  inlined.set(schema, out);
  return out;
}

/** The JSON Schema of `path` inside a tool's input schema, looking into every union branch. */
function at(schema: Json, path: PropertyKey[]): Json[] {
  let nodes = [inline(schema)];
  for (const seg of path) {
    const next: Json[] = [];
    const visit = (n: Json) => {
      for (const k of ["anyOf", "oneOf", "allOf"]) if (Array.isArray(n[k])) for (const b of n[k]) visit(b as Json);
      const props = n.properties as Json | undefined;
      if (typeof seg === "string" && isObject(props?.[seg])) next.push(props[seg] as Json);
      if (typeof seg === "number" && isObject(n.items)) next.push(n.items);
    };
    for (const n of nodes) visit(n);
    nodes = next;
  }
  return nodes;
}

/** Allowed values (enums and consts across branches) and ID prefixes of a field. */
function hints(nodes: Json[]) {
  const allowed = new Set<unknown>();
  const prefixes = new Set<string>();
  const visit = (n: Json) => {
    for (const k of ["anyOf", "oneOf"]) if (Array.isArray(n[k])) for (const b of n[k]) visit(b as Json);
    if (Array.isArray(n.enum)) for (const v of n.enum) allowed.add(v);
    if ("const" in n) allowed.add(n.const);
    const p = prefixOf(n.pattern);
    if (p) prefixes.add(p);
    if (isObject(n.items)) visit(n.items);
  };
  for (const n of nodes) visit(n);
  return { allowed: [...allowed], prefixes: [...prefixes] };
}

type Explained = { field: string; message: string; allowed?: unknown[]; expected?: string };

export function createExplainer(opts: { has: (tool: string) => boolean }) {
  const source = (prefix: string) => ID_KINDS[prefix]?.slice(1).find((t) => opts.has(t));
  const idText = (prefix: string) => {
    const [kind] = ID_KINDS[prefix] ?? [prefix];
    const from = source(prefix);
    return `${/^[aeiou]/.test(kind) ? "an" : "a"} ${kind} ID (${prefix}_…)${from ? ` from ${from}` : ""}`;
  };

  function describe(field: string, nodes: Json[], what: string): Explained {
    const { allowed, prefixes } = hints(nodes);
    const out: Explained = { field, message: `${field}: ${what}` };
    if (allowed.length) {
      out.allowed = allowed;
      out.message += `; one of ${allowed.map((v) => JSON.stringify(v)).join(", ")}`;
    } else if (prefixes.length) {
      out.expected = prefixes.map(idText).join(" or ");
      out.message += `; ${out.expected}`;
    } else {
      const type = nodes.map((n) => n.type).find((t) => typeof t === "string");
      if (type && what.startsWith("required")) out.message += ` (${type})`;
    }
    const about = nodes.map((n) => n.description).find((d) => typeof d === "string");
    if (about) out.message += ` — ${about}`;
    return out;
  }

  /** The tool to call next: where the IDs of the first ID field come from, else this tool again. */
  const nextOf = (tool: string, schema: Json, fields: string[]) => {
    for (const f of fields) {
      const p = hints(at(schema, f.split("."))).prefixes[0];
      const from = p && source(p);
      if (from && from !== tool) return from;
    }
    return tool;
  };

  const problem = (def: ErrorDef, next: string, params: Json, detail: string) =>
    new Problem({ ...def, next }, params, detail);

  return {
    /** A refused parse: one problem naming every field, or a not-found for a well-prefixed ID with nothing behind it. */
    issues(tool: string, schema: Json, issues: z.core.$ZodIssue[]): Problem {
      const out: Explained[] = [];
      let unknown: Problem | null = null;
      for (const i of issues) {
        const field = i.path.map(String).join(".") || "(arguments)";
        const nodes = at(schema, i.path);
        const input = (i as { input?: unknown }).input;
        const given = (i as { input?: unknown }).input !== undefined;
        if (i.code === "invalid_format" && i.format === "regex" && typeof input === "string") {
          const p = prefixOf((i as { pattern?: string }).pattern);
          if (p && input.startsWith(`${p}_`)) {
            const from = source(p);
            const [kind] = ID_KINDS[p] ?? [p];
            const id = clip(input);
            const message = `No ${kind} ${id}${from ? `: ${kind} IDs come from ${from}` : ""}`;
            unknown ??= problem(mcpErrors.unknownId, from ?? tool, { field, id, kind }, `${message}.`);
            out.push({ field, message, expected: idText(p) });
            continue;
          }
          const other = /^([a-z]{2})_/.exec(input)?.[1];
          out.push(
            describe(field, nodes, other && ID_KINDS[other] ? `got ${idText(other).split(" from")[0]}` : "malformed"),
          );
          continue;
        }
        if (i.code === "invalid_union" && "options" in i && Array.isArray(i.options)) {
          const last = String(i.path.at(-1) ?? "");
          const e = describe(field, [], given && isObject(input) && last in input ? "not allowed" : "required");
          e.allowed = i.options as unknown[];
          e.message += `; one of ${e.allowed.map((v) => JSON.stringify(v)).join(", ")}`;
          out.push(e);
          continue;
        }
        if (!given && (i.code === "invalid_type" || i.code === "invalid_value")) {
          out.push(describe(field, nodes, "required"));
          continue;
        }
        out.push(describe(field, nodes, given ? i.message.replace(/^Invalid input: /, "") : "required"));
      }
      // A well-prefixed ID with nothing behind it, and nothing else wrong: a plain not-found.
      if (unknown && out.length === 1) return unknown;
      return problem(
        kernelErrors.invalidInput,
        nextOf(
          tool,
          schema,
          out.map((e) => e.field),
        ),
        { issues: out.map(({ message: _, ...e }) => e) },
        out.map((e) => e.message).join(". "),
      );
    },

    /** A tool's own `Problem(invalidInput, { field })` (a field its action needs), with the same hints. */
    thrown(tool: string, schema: Json, p: Problem, args: Json): Problem {
      const field = p.params.field;
      if (p.def.code !== kernelErrors.invalidInput.code || typeof field !== "string" || p.detail) return p;
      const action = typeof args.action === "string" ? ` for action ${JSON.stringify(args.action)}` : "";
      const e = describe(field, at(schema, field.split(".")), `required${action}`);
      const { message, ...hint } = e;
      return problem(p.def, nextOf(tool, schema, [field]), { ...p.params, issues: [hint] }, message);
    },
  };
}
