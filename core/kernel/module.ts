// The module registry (architecture §4). Every module, in core or a product, is declared once with `defineModule`.
// `registry` checks and sorts the declarations without running anything (tools/gen-reference uses it); `boot`
// does the same, reads the environment, then starts each module after the modules it needs and mounts its routes.
// Every broken declaration stops the boot with one message that lists all of them.
import type { z } from "zod";
import type { ErrorDef } from "./errors.ts";
import type { Logger } from "./log.ts";

/** A value a household may change (principle 2). Stored by core/settings; declared here. */
export type Setting<T = unknown> = {
  /** `<area>.<name>`, camelCase segments, e.g. `backup.folder`. */
  key: string;
  schema: z.ZodType<T>;
  default: T;
  /** Why a real household changes it. Required: no reason, no setting. */
  reason: string;
  /** What changes, and when it applies. */
  effect: string;
  /** Write-only: the API and MCP only say "set" or "not set". */
  secret?: boolean;
};

/** An environment variable, read once at start. */
export type EnvVar = {
  name: string;
  /** Without a default the variable is required and a missing one stops the boot. */
  default?: string;
  reason: string;
  effect: string;
  secret?: boolean;
};

/** Runs one attempt of a job in the server process. Throw to fail it; `retryable: false` on the error ends it. */
export type JobHandler = (
  payload: unknown,
  ctx: {
    id: string;
    /** The attempt number, 1 for the first try. */
    attempt: number;
    log: Logger;
    /** Aborted when the job is cancelled, its lease is lost, or the server stops. */
    signal: AbortSignal;
    progress: (done: number, total: number) => void;
  },
) => Promise<unknown>;

/** A job kind (core/jobs spec). A kind without `run` is claimed by transcode workers instead of the server. */
export type JobDef = {
  run?: JobHandler;
  /** At most this many attempts of the kind run at once, across every process and worker. Default 1. */
  concurrency?: number;
  /** How long a claim lasts without a heartbeat. Default 60 s (batch); live transcodes use 10 s. */
  leaseMs?: number;
  /** Attempts before the job fails for good. Default 3. */
  maxAttempts?: number;
  /** Queue the kind on its own this often (a schedule). */
  everyMs?: number;
  /** Claimed before kinds with a higher number, whatever their age (a viewer waits on 0). Default 1. */
  priority?: number;
};

/** What an agent token may do (architecture §10). A tool needs one (or any one of a list); tokens hold several. */
export const AGENT_SCOPES = [
  "read",
  "watch",
  "requests",
  "requests.manage",
  "admin.read",
  "admin.write",
  "admin.secrets",
] as const;
export type AgentScope = (typeof AGENT_SCOPES)[number];

/** What a tool runs with (core/mcp spec, "Tools"). */
export type McpToolContext = {
  log: Logger;
  /** The calling agent token's `ag_…` ID: the actor of every activity entry the tool writes. */
  agent: string;
  /** The `us_…` of the person who owns the token. */
  person: string;
  /** The calling token's scopes, for a tool that shows more to some (server_status: admins see more). */
  scopes?: readonly AgentScope[];
  /** The `plan` of the yes this call runs on (McpAsk): the tool does exactly that, or refuses. */
  plan?: string;
  /** Tier 2 only: keeps a value for the approver's page instead of the tool result (a link the agent must not see). */
  showToApprover?: (value: unknown) => Promise<void>;
};

/**
 * A person's yes that a call needs before it runs (docs/specs/auth.md §13). Tier 1: the agent confirms with the
 * person and repeats the call with a confirm token. Tier 2: the person approves on a Catodi page. `summary` and
 * `preview` are written by the tool from the parsed input and the database, never copied from free text. `plan` names
 * exactly what they saw: when the repeated call would do something else, their yes no longer counts.
 */
export type McpAsk = { tier: 1 | 2; summary: string; preview?: Record<string, unknown>; plan?: string };

/** An MCP tool, served by core/mcp on `/mcp`. Every admin route needs one (tools/mcp-coverage). */
/** The app a server is: the MCP layer picks a tool's description by it. */
export type McpApp = "video" | "music";

export type McpTool = {
  /** snake_case, e.g. `server_status`. */
  name: string;
  /**
   * What it does and when to call it; agents read this, and so does docs/reference/mcp-tools.md. A tool both apps run
   * gives one text per app where the wording differs (films and series, or albums and artists).
   */
  description: string | Record<McpApp, string>;
  /** The scope a call needs; a list means any one of them. */
  scope: AgentScope | AgentScope[];
  /** Arguments, parsed before `run`; take it from the contract where a route has the same input. None: `{}`. */
  input?: z.ZodType;
  /** `operationId`s of the admin routes this tool covers. */
  covers?: string[];
  /** Decides whether this call needs Tier 1 or Tier 2; null runs it at once. Checked before `run`, with the same input. */
  tier?: (input: never, ctx: McpToolContext) => McpAsk | null | Promise<McpAsk | null>;
  run: (input: never, ctx: McpToolContext) => Promise<unknown>;
};

/** The product a server is, set by its composition root (servers/catodi, servers/music) and handed to every module. */
export type Product = {
  /** "Catodi" or "Catodi Music": what people read (TOTP issuer, pages, mails, the setup log line). */
  name: string;
  /** The native app's URL scheme: native sign-in hands its code only to exactly `${appScheme}://auth` (auth spec §6). */
  appScheme: string;
  /** The port the household compose publishes, for the setup log line before any address is known. */
  port: number;
};

export type ModuleContext = {
  log: Logger;
  product: Product;
  /** The value of every declared environment variable, defaults applied. */
  env: Readonly<Record<string, string>>;
  /** The Drizzle tables and enums of every enabled module, merged (core.db builds the database from it). */
  schema: Readonly<Record<string, unknown>>;
  /** The job kinds of every enabled module, merged (core.jobs runs them). */
  jobs: ReadonlyMap<string, JobDef>;
  /** The settings every enabled module declares (core.settings stores them). */
  settings: readonly (Setting & { module: string })[];
  /** The handle a needed module's `start` returned. Only modules listed in `needs` may be asked for. */
  need<P>(module: { id: string; start?: (ctx: never) => P | Promise<P> }): P;
};

export type Module<App = unknown, P = unknown> = {
  /** `core.<name>` or `<product>.<name>`. */
  id: string;
  needs?: string[];
  /** Runs once at boot, after every module in `needs`. Its result is the module's handle for `ctx.need`. */
  start?: (ctx: ModuleContext) => P | Promise<P>;
  routes?: (app: App, ctx: ModuleContext) => void;
  /** The module's Drizzle tables and enums (the exports of its schema file). */
  schema?: Record<string, unknown>;
  jobs?: Record<string, JobDef>;
  settings?: Setting[];
  env?: EnvVar[];
  errors?: ErrorDef[];
  mcpTools?: McpTool[];
};

export const defineModule = <App = unknown, P = unknown>(m: Module<App, P>) => m;
export const defineSetting = <T>(s: Setting<T>): Setting => s as Setting;
export const defineEnv = (e: EnvVar) => e;

export type Registry<App> = {
  /** Sorted so every module comes after the modules it needs. */
  modules: Module<App>[];
  settings: (Setting & { module: string })[];
  env: (EnvVar & { module: string })[];
  errors: (ErrorDef & { module: string })[];
  jobs: Map<string, JobDef>;
  mcpTools: Map<string, McpTool>;
  schema: Record<string, unknown>;
};

export class BootError extends Error {
  constructor(readonly problems: string[]) {
    super(`Catodi cannot start:\n${problems.map((p) => `- ${p}`).join("\n")}`);
    this.name = "BootError";
  }
}

const SETTING_KEY = /^[a-z][a-zA-Z0-9]*(\.[a-z][a-zA-Z0-9]*)+$/;
const ENV_NAME = /^[A-Z][A-Z0-9_]*$/;
const blank = (s: unknown) => typeof s !== "string" || !s.trim();

/** Checks and sorts the declarations. Throws a `BootError` listing every problem. */
export function registry<App>(declared: Module<App>[]): Registry<App> {
  const problems: string[] = [];
  const byId = new Map<string, Module<App>>();
  for (const m of declared) {
    if (byId.has(m.id)) problems.push(`module "${m.id}" is declared twice`);
    byId.set(m.id, m);
  }
  for (const m of declared)
    for (const n of m.needs ?? [])
      if (!byId.has(n)) problems.push(`module "${m.id}" needs "${n}", which is not enabled in this server`);

  // Depth-first topological sort in declaration order; a module seen again while open is a cycle.
  const modules: Module<App>[] = [];
  const state = new Map<string, "open" | "done">();
  const visit = (m: Module<App>, path: string[]) => {
    if (state.get(m.id) === "done") return;
    if (state.get(m.id) === "open") {
      problems.push(`modules need each other in a circle: ${[...path.slice(path.indexOf(m.id)), m.id].join(" → ")}`);
      return;
    }
    state.set(m.id, "open");
    for (const n of m.needs ?? []) {
      const dep = byId.get(n);
      if (dep) visit(dep, [...path, m.id]);
    }
    state.set(m.id, "done");
    modules.push(m);
  };
  for (const m of byId.values()) visit(m, []);

  const reg: Registry<App> = {
    modules,
    settings: [],
    env: [],
    errors: [],
    jobs: new Map(),
    mcpTools: new Map(),
    schema: {},
  };
  const once = (kind: string, seen: Set<string>, name: string, module: string) => {
    if (seen.has(name)) problems.push(`${kind} "${name}" is declared twice (again in "${module}")`);
    seen.add(name);
  };
  const keys = new Set<string>();
  const names = new Set<string>();
  const codes = new Set<string>();
  for (const m of modules) {
    for (const s of m.settings ?? []) {
      const where = `setting "${s.key}" in "${m.id}"`;
      if (!SETTING_KEY.test(s.key)) problems.push(`${where}: key is not <area>.<name>`);
      if (blank(s.reason))
        problems.push(`${where} has no reason: which household needs it, and why can a default not do it?`);
      if (blank(s.effect)) problems.push(`${where} has no effect: say what changes and when it applies`);
      if (!s.schema.safeParse(s.default).success) problems.push(`${where}: the default does not match its schema`);
      once("setting", keys, s.key, m.id);
      reg.settings.push({ ...s, module: m.id });
    }
    for (const e of m.env ?? []) {
      const where = `environment variable ${e.name} in "${m.id}"`;
      if (!ENV_NAME.test(e.name)) problems.push(`${where}: name is not UPPER_SNAKE_CASE`);
      if (blank(e.reason)) problems.push(`${where} has no reason`);
      if (blank(e.effect)) problems.push(`${where} has no effect`);
      once("environment variable", names, e.name, m.id);
      reg.env.push({ ...e, module: m.id });
    }
    for (const e of m.errors ?? []) {
      once("error code", codes, e.code, m.id);
      reg.errors.push({ ...e, module: m.id });
    }
    for (const [name, job] of Object.entries(m.jobs ?? {})) {
      if (reg.jobs.has(name)) problems.push(`job "${name}" is declared twice (again in "${m.id}")`);
      reg.jobs.set(name, job);
    }
    for (const [name, table] of Object.entries(m.schema ?? {})) {
      if (name in reg.schema) problems.push(`schema export "${name}" is declared twice (again in "${m.id}")`);
      reg.schema[name] = table;
    }
    for (const t of m.mcpTools ?? []) {
      if (reg.mcpTools.has(t.name)) problems.push(`MCP tool "${t.name}" is declared twice (again in "${m.id}")`);
      if ([t.description].flatMap((d) => (typeof d === "string" ? [d] : Object.values(d))).some(blank))
        problems.push(`MCP tool "${t.name}" in "${m.id}" has no description`);
      if (!/^[a-z][a-z0-9_]*$/.test(t.name)) problems.push(`MCP tool "${t.name}" in "${m.id}": name is not snake_case`);
      reg.mcpTools.set(t.name, t);
    }
  }
  if (problems.length) throw new BootError(problems);
  return reg;
}

export type Booted<App> = Registry<App> & {
  /** The value of every declared environment variable, defaults applied. */
  config: Readonly<Record<string, string>>;
  handles: Map<string, unknown>;
};

/** Checks the declarations and the environment, then starts every module in order and mounts its routes. */
export async function boot<App>(
  declared: Module<App>[],
  opts: { app: App; env: Record<string, string | undefined>; log: Logger; product: Product },
): Promise<Booted<App>> {
  const reg = registry(declared);
  const env: Record<string, string> = {};
  const missing: string[] = [];
  for (const v of reg.env) {
    const value = opts.env[v.name] || v.default;
    if (value === undefined) missing.push(`environment variable ${v.name} is not set (${v.effect})`);
    else env[v.name] = value;
  }
  if (missing.length) throw new BootError(missing);
  Object.freeze(env);

  const handles = new Map<string, unknown>();
  for (const m of reg.modules) {
    const ctx: ModuleContext = {
      log: opts.log,
      product: opts.product,
      env,
      schema: reg.schema,
      jobs: reg.jobs,
      settings: reg.settings,
      need: <P>(dep: { id: string }) => {
        if (!m.needs?.includes(dep.id))
          throw new Error(`module "${m.id}" asked for "${dep.id}" without listing it in needs`);
        return handles.get(dep.id) as P;
      },
    };
    handles.set(m.id, await m.start?.(ctx));
    m.routes?.(opts.app, ctx);
  }
  opts.log("info", "modules started", { modules: reg.modules.map((m) => m.id) });
  return { ...reg, config: env, handles };
}
