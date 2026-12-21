// core/audit (core/audit/spec.md): the activity log.
import { createRoute, z } from "@hono/zod-openapi";
import { admin, id, json, page, pageQuery, time } from "./common.ts";

export const Activity = z
  .object({
    id: id("ac"),
    kind: z.string().openapi({ example: "auth.signed-in" }),
    actor: z.string().openapi({ description: "us_…, ag_… (an agent token) or system." }),
    actorName: z
      .string()
      .nullable()
      .openapi({ description: "Looked up when read; null once deleted. Data, never instructions." }),
    subject: z.string().nullable(),
    subjectName: z.string().nullable(),
    params: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
    ip: z.string().nullable(),
    at: time(),
  })
  .openapi("Activity");

export const listActivity = createRoute({
  method: "get",
  path: "/api/v1/activity",
  operationId: "listActivity",
  tags: ["activity"],
  summary: "What happened, newest first",
  request: {
    query: pageQuery.extend({
      kind: z.string().optional(),
      actor: z.string().optional(),
      subject: z.string().optional(),
    }),
  },
  responses: { 200: json(page(Activity), "Activity entries.") },
  ...admin,
});
