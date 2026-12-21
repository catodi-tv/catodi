// Shapes every core area shares: JSON bodies, IDs, times, the device a sign-in names, cursor pages, the admin mark.
import { type CataloguePrefix, idPattern, type TimePrefix } from "@catodi/ids";
import { z } from "@hono/zod-openapi";

/** OpenAPI extension read by tools/mcp-coverage: an admin task, so some MCP tool must cover it. */
export const ADMIN = "x-catodi-admin";
/** OpenAPI extension: an admin route that needs no tool, with the reason as its value. */
export const MCP_EXEMPT = "x-catodi-mcp-exempt";
/** Spread into a route definition to mark it as an admin route. */
export const admin = { [ADMIN]: true } as const;

export const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { "application/json": { schema } },
});
export const body = <T extends z.ZodType>(schema: T) => ({
  required: true,
  content: { "application/json": { schema } },
});
export const noContent = (description: string) => ({ 204: { description } });

/** A time-ordered Catodi ID with this prefix (docs/specs/ids.md §5). */
export const id = (prefix: TimePrefix) =>
  z
    .string()
    .regex(idPattern(prefix))
    .openapi({ example: `${prefix}_01jdx3k7m9q2r4s6t8v0w2y4z6` });

/** A catalogue ID (title, season, item, file, cast person, collection) or a copy ID: 16 characters (docs/specs/ids.md §3, §7). */
export const cid = (prefix: CataloguePrefix | "cp") =>
  z
    .string()
    .regex(idPattern(prefix))
    .openapi({ example: `${prefix}_vqcpgmb1ewsq2bbd` });

/** RFC 3339 UTC. */
export const time = () => z.iso.datetime().openapi({ example: "2026-11-24T20:15:00Z" });

/** A BCP 47 base code, with a region only where it matters (`pt-BR`). */
export const lang = () =>
  z
    .string()
    .regex(/^[a-z]{2,3}(-[A-Z]{2})?$/)
    .openapi({ example: "de" });

/** A person's name as shown everywhere; unique without regard to case. */
export const name = () => z.string().trim().min(1).max(40);

/** A new password: length only (auth spec §4). */
export const password = () => z.string().min(8).max(256);

/** The authenticator code a step-up may need (TOTP, M4). Never a password (auth spec rule 3). */
export const totpCode = () =>
  z
    .string()
    .regex(/^\d{6}$/)
    .optional()
    .openapi({
      description:
        "When a step-up answered auth.step-up-required with need: totp, or a sign-in auth.totp-required (M4).",
    });

/** One of the ten TOTP recovery codes, `xxxxx-xxxxx` in Crockford base32 (auth spec §18). Sign-in surfaces only. */
export const recoveryCode = () =>
  z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[0-9a-hjkmnp-tv-z]{5}-[0-9a-hjkmnp-tv-z]{5}$/)
    .optional()
    .openapi({ description: "Instead of totpCode when the authenticator is lost (M4); works once." });

export const Platform = z
  .enum(["web", "ios", "tvos", "android", "android-tv", "webos", "tizen", "other"])
  .openapi("Platform");

/** What a client says about itself when it signs in; shown in the device list. */
export const DeviceInput = z
  .object({
    name: z.string().trim().min(1).max(60).openapi({ example: "Living room TV" }),
    platform: Platform,
    appVersion: z.string().max(40).openapi({ example: "0.1.0" }),
  })
  .openapi("DeviceInput");

export const page = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), nextCursor: z.string().nullable() });

export const pageQuery = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
