import { expect, test } from "bun:test";
import { defineError, kernelErrors, Problem, problemResponse } from "./errors.ts";
import { createLogger } from "./log.ts";

const already = defineError({
  code: "request.already-requested",
  status: 409,
  title: "This title is already requested.",
  next: "request_find",
});

test("a Problem becomes RFC 9457 problem+json with code, params and next", async () => {
  const res = problemResponse(new Problem(already, { requestId: "rq_x" }, "requested by Anna"));
  expect(res.status).toBe(409);
  expect(res.headers.get("content-type")).toBe("application/problem+json");
  expect(await res.json()).toEqual({
    type: "urn:catodi:error:request.already-requested",
    title: "This title is already requested.",
    status: 409,
    code: "request.already-requested",
    params: { requestId: "rq_x" },
    detail: "requested by Anna",
    next: "request_find",
  });
});

test("anything else becomes an internal error without its message, and is logged masked", async () => {
  const lines: string[] = [];
  const res = problemResponse(
    new Error(`db at /srv failed with ctk_s_${"A".repeat(43)}`),
    createLogger("info", (l) => lines.push(l)),
  );
  expect(res.status).toBe(500);
  const body = (await res.json()) as { code: string };
  expect(body.code).toBe(kernelErrors.internal.code);
  expect(JSON.stringify(body)).not.toContain("/srv");
  expect(lines[0]).toContain("/srv");
  expect(lines[0]).not.toContain("A".repeat(43));
});

test("error definitions are checked", () => {
  expect(() => defineError({ code: "Bad Code", status: 400, title: "x" })).toThrow();
  expect(() => defineError({ code: "a.b", status: 200, title: "x" })).toThrow();
  expect(() => defineError({ code: "a.b", status: 400, title: " " })).toThrow();
});
