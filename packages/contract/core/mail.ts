// core/mail (core/mail/spec.md): SMTP for invites and recovery only.
import { createRoute, z } from "@hono/zod-openapi";
import { admin, body, noContent } from "./common.ts";

export const testMail = createRoute({
  method: "post",
  path: "/api/v1/mail/test",
  operationId: "testMail",
  tags: ["mail"],
  summary: "Send a test mail with the current mail settings",
  request: { body: body(z.object({ to: z.email() })) },
  responses: noContent("Sent."),
  ...admin,
});
