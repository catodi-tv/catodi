// Errors as RFC 9457 problem details (application/problem+json). Every error has a stable `code` that clients
// translate; `title` is English for developers and the generated docs/reference/errors.md. `next` names the MCP
// tool an agent should call next (architecture §8).
import type { Logger } from "./log.ts";

export type ErrorDef = {
  /** Stable, `<area>.<kebab-case>`, e.g. `request.already-requested`. */
  code: string;
  status: number;
  title: string;
  next?: string;
};

export type ProblemBody = {
  type: string;
  title: string;
  status: number;
  code: string;
  params: Record<string, unknown>;
  detail?: string;
  next?: string;
};

const CODE = /^[a-z][a-z0-9]*(-[a-z0-9]+)*(\.[a-z][a-z0-9]*(-[a-z0-9]+)*)+$/;

export function defineError(def: ErrorDef): ErrorDef {
  if (!CODE.test(def.code)) throw new Error(`error code "${def.code}" is not <area>.<kebab-case>`);
  if (!Number.isInteger(def.status) || def.status < 400 || def.status > 599)
    throw new Error(`error ${def.code}: status ${def.status} is not 4xx or 5xx`);
  if (!def.title.trim()) throw new Error(`error ${def.code}: empty title`);
  return def;
}

/** Thrown by handlers; turned into a problem+json response by `problemResponse`. */
export class Problem extends Error {
  constructor(
    readonly def: ErrorDef,
    readonly params: Record<string, unknown> = {},
    readonly detail?: string,
  ) {
    super(detail ? `${def.code}: ${detail}` : def.code);
    this.name = "Problem";
  }

  toJSON(): ProblemBody {
    const { code, status, title, next } = this.def;
    return {
      type: `urn:catodi:error:${code}`,
      title,
      status,
      code,
      params: this.params,
      ...(this.detail ? { detail: this.detail } : {}),
      ...(next ? { next } : {}),
    };
  }
}

export const kernelErrors = {
  bodyTooLarge: defineError({ code: "server.body-too-large", status: 413, title: "The request body is too large." }),
  internal: defineError({ code: "server.internal-error", status: 500, title: "Something went wrong on the server." }),
  notFound: defineError({ code: "server.not-found", status: 404, title: "There is nothing at this address." }),
  /** A path ID of the wrong shape: nothing can have it, so the same 404 as a missing one (ADMIN-25). */
  noSuchId: defineError({ code: "server.no-such-id", status: 404, title: "Nothing has this ID." }),
  invalidInput: defineError({ code: "server.invalid-input", status: 400, title: "The request has invalid fields." }),
  notImplemented: defineError({
    code: "server.not-implemented",
    status: 501,
    title: "This part of Catodi is specified but not built yet.",
  }),
};

/**
 * The response for anything thrown. A `Problem` keeps its code; anything else becomes `server.internal-error`
 * without its message (it may hold paths or secrets) and is logged instead.
 */
export function problemResponse(err: unknown, log?: Logger): Response {
  const problem = err instanceof Problem ? err : new Problem(kernelErrors.internal);
  if (!(err instanceof Problem)) log?.("error", "unhandled error", { err });
  return new Response(JSON.stringify(problem), {
    status: problem.def.status,
    headers: { "content-type": "application/problem+json" },
  });
}
