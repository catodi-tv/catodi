// Which agent scopes a person may grant (auth spec §13). The server caps them too.
import type { Schemas } from "@catodi/client";

export type Scope = Schemas["AgentScope"];
type Who = { role: Schemas["Role"]; flags: { request: boolean } };

/** The scopes this person may grant, in the order shown (auth spec §13 table). */
export function allowedScopes(me: Who): Scope[] {
  const out: Scope[] = ["read", "watch"];
  if (me.flags.request) out.push("requests");
  if (me.role !== "viewer") out.push("requests.manage");
  if (me.role === "admin") out.push("admin.read", "admin.write", "admin.secrets");
  return out;
}

/** `admin.write` and `admin.secrets` are never preselected, shown in red, and last at most 90 days. */
export const risky = (s: Scope) => s === "admin.write" || s === "admin.secrets";

export const scopeKey = {
  read: "scopeRead",
  watch: "scopeWatch",
  requests: "scopeRequests",
  "requests.manage": "scopeRequestsManage",
  "admin.read": "scopeAdminRead",
  "admin.write": "scopeAdminWrite",
  "admin.secrets": "scopeAdminSecrets",
} as const satisfies Record<Scope, string>;

export type Days = 30 | 90 | 365;

/** The expiries offered: a token with a risky scope lasts at most 90 days. */
export const expiryChoices = (scopes: Iterable<Scope>): readonly Days[] =>
  [...scopes].some(risky) ? [30, 90] : [30, 90, 365];

/** The expiry in force for the chosen scopes (a longer pick is cut to 90 when a risky scope is ticked). */
export const expiryFor = (scopes: Iterable<Scope>, days: Days): Days =>
  expiryChoices(scopes).includes(days) ? days : 90;
