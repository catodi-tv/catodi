// Calls against Catodi's contract with plain fetch. Not openapi-fetch: its dist uses optional chaining and nullish
// coalescing, which Chromium 79 cannot parse and Bun does not lower. Only the generated types come from
// @catodi/client. The TV sends its session as a bearer token, so the server answers it with CORS (servers/catodi).
import type { components } from "@catodi/client";
import { type Key, strings } from "@catodi/i18n";

export type S = components["schemas"];
/** A refused call: the HTTP status, the problem's stable `code` (empty when the body had none) and its params. */
export type ApiError = Error & { status: number; code: string; params?: Record<string, unknown> };

/**
 * `call<S["Me"]>(base, "/api/v1/me", { token })`; a body makes it a POST unless `method` says otherwise. Resolves
 * undefined on 204.
 */
export function call<T>(
  base: string,
  path: string,
  opts: { token?: string; body?: unknown; method?: "PATCH" | "PUT" | "DELETE"; signal?: AbortSignal } = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  return fetch(base + path, {
    method: opts.method || (opts.body === undefined ? "GET" : "POST"),
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    signal: opts.signal,
  }).then((r) => {
    if (r.status === 204) return undefined as T;
    if (r.ok) return r.json() as Promise<T>;
    return refused(r);
  });
}

/**
 * The i18n key for a refused call: its code (packages/i18n has a message for every code a person can meet); nothing
 * answering, or an answer without a known code, is `network`. The app's twin is packages/account/api.ts.
 */
export const errorKey = (e: unknown): Key => {
  const { code, params } = (e || {}) as Partial<ApiError>;
  const why = params && params.code;
  if (why === "probe.file-not-found" || why === "probe.incomplete") return why;
  return typeof code === "string" && code in strings.en ? (code as Key) : "network";
};

/** Rejects with the problem's code and params, or only the status when the body is not a problem. */
export const refused = (r: Response): Promise<never> =>
  r.json().then(
    (p: { code?: string; params?: Record<string, unknown> } | null) => {
      const b = p || {}; // ES2019: Chromium 79 cannot parse `?.`
      return Promise.reject(apiError(r.status, b.code || "", b.params));
    },
    () => Promise.reject(apiError(r.status, "")),
  );

const apiError = (status: number, code: string, params?: Record<string, unknown>): ApiError =>
  Object.assign(new Error(code || String(status)), { status, code, params });
