// core/settings (core/settings/spec.md): every declared setting, all-or-nothing changes, secrets typed on a page.
import { createRoute, z } from "@hono/zod-openapi";
import { admin, body, json, noContent, totpCode } from "./common.ts";

const tags = ["settings"];

export const SettingItem = z
  .object({
    key: z.string().openapi({ example: "server.name" }),
    module: z.string(),
    value: z.unknown().openapi({ description: "null for a secret: see set." }),
    default: z.unknown(),
    secret: z.boolean(),
    set: z.boolean().openapi({ description: "Secrets only: whether a value is stored." }).optional(),
    env: z
      .string()
      .openapi({ description: "The environment variable that decides this value; it is read-only here." })
      .optional(),
    reason: z.string().openapi({ description: "Why a household changes it." }),
    effect: z.string().openapi({ description: "What changes, and when it applies." }),
    schema: z.looseObject({}).openapi({ description: "JSON Schema of the value." }),
  })
  .openapi("SettingItem");

const key = z.object({ key: z.string().regex(/^[a-z][a-zA-Z0-9]*(\.[a-z][a-zA-Z0-9]*)+$/) });

export const getSettings = createRoute({
  method: "get",
  path: "/api/v1/settings",
  operationId: "getSettings",
  tags,
  summary: "Every setting with its value, default, reason and effect",
  responses: { 200: json(z.object({ items: z.array(SettingItem) }), "The settings, by key.") },
  ...admin,
});

export const updateSettings = createRoute({
  method: "patch",
  path: "/api/v1/settings",
  operationId: "updateSettings",
  tags,
  summary: "Change settings, all or nothing (null puts a key back to its default)",
  description:
    "Secret keys are refused here (settings.secret-on-own-page). Refused (settings.blocked-needs-proxy) when the result would leave password sign-in blocked without proxy sign-in.",
  request: { body: body(z.object({ values: z.record(z.string(), z.unknown()) })) },
  responses: { 200: json(z.object({ items: z.array(SettingItem) }), "Every setting after the change.") },
  ...admin,
});

export const setSecret = createRoute({
  method: "put",
  path: "/api/v1/settings/secrets/{key}",
  operationId: "setSecret",
  tags,
  summary: "Store a secret setting, typed on Catodi's secret page (step-up)",
  request: { params: key, body: body(z.object({ value: z.string().min(1).max(4096), totpCode: totpCode() })) },
  responses: noContent("Stored."),
  ...admin,
});

export const clearSecret = createRoute({
  method: "delete",
  path: "/api/v1/settings/secrets/{key}",
  operationId: "clearSecret",
  tags,
  summary: "Clear a secret setting",
  description:
    "Refused (settings.blocked-needs-proxy) when it would leave password sign-in blocked without proxy sign-in.",
  request: { params: key },
  responses: noContent("Cleared."),
  ...admin,
});
