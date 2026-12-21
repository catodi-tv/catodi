// core/access: roles, flags and library sets (core/access/spec.md).
import { createRoute, z } from "@hono/zod-openapi";
import { admin, body, id, json } from "./common.ts";

export const Role = z.enum(["viewer", "manager", "admin"]).openapi("Role");

export const Flags = z
  .object({
    request: z.boolean(),
    autoApprove: z.boolean(),
    download: z.boolean(),
    manageCollections: z.boolean(),
  })
  .openapi("Flags", { description: "Implied flags (a manager's autoApprove, every flag of an admin) read true." });

export const Libraries = z
  .array(id("lb"))
  .nullable()
  .openapi("Libraries", { description: "null: every library, including future ones." });

export const Access = z
  .object({ role: Role, flags: Flags, libraries: Libraries, disabled: z.boolean() })
  .openapi("Access");

export const setUserAccess = createRoute({
  method: "put",
  path: "/api/v1/users/{us}/access",
  operationId: "setUserAccess",
  tags: ["users"],
  summary: "Set a person's role, flags, libraries and whether they are disabled",
  description: "Refused for the last enabled admin (access.last-admin) and for your own person (access.self).",
  request: { params: z.object({ us: id("us") }), body: body(Access) },
  responses: { 200: json(Access, "The access now in force.") },
  ...admin,
});
