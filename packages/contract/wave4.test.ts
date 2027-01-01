import { expect, test } from "bun:test";
import { OpenAPIHono } from "@hono/zod-openapi";
import * as files from "./core/files.ts";
import * as requests from "./core/requests.ts";
import * as share from "./core/share.ts";
import * as guest from "./video/guest.ts";
import * as health from "./video/health.ts";
import * as lists from "./video/lists.ts";

type Route = Parameters<OpenAPIHono["openapi"]>[0];
const isRoute = (r: unknown): r is Route =>
  typeof r === "object" && r !== null && "method" in r && "path" in r && "responses" in r;
const routes = [requests, share, guest, health, lists, files].flatMap((m) => Object.values(m).filter(isRoute));

test("the wave 4 routes render to OpenAPI with unique operationIds and camelCase keys only", () => {
  const app = new OpenAPIHono();
  for (const r of routes) app.openapi(r, (c) => c.body(null, 501) as never);
  const doc = app.getOpenAPI31Document({ openapi: "3.1.0", info: { title: "t", version: "0" } });
  const ops = Object.values(doc.paths ?? {}).flatMap((p) => Object.values(p as object));
  expect(ops.length).toBe(routes.length);
  expect(new Set(ops.map((o) => o.operationId)).size).toBe(ops.length);
  expect(ops.every((o) => /^[a-z][A-Za-z]+$/.test(o.operationId))).toBe(true);
  const keys = new Set<string>();
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object")
      for (const [k, x] of Object.entries(v)) {
        if (k === "properties") for (const p of Object.keys(x as object)) keys.add(p);
        walk(x);
      }
  };
  walk(doc.components);
  walk(doc.paths);
  expect([...keys].filter((k) => !/^[a-z][A-Za-z0-9]*$/.test(k))).toEqual([]);
});

test("request transitions: the table, terminal states, nothing out of a terminal state", () => {
  const { nextStatus, REQUEST_TRANSITIONS, TERMINAL } = requests;
  expect(nextStatus("pending", "approve")).toBe("approved");
  expect(nextStatus("approved", "send")).toBe("processing");
  expect(nextStatus("processing", "fail")).toBe("failed");
  expect(nextStatus("failed", "retry")).toBe("approved");
  expect(nextStatus("processing", "retry")).toBe("approved");
  expect(nextStatus("processing", "arrive")).toBe("available");
  expect(nextStatus("pending", "arrive")).toBe("available");
  expect(nextStatus("approved", "approve")).toBeNull();
  expect(nextStatus("processing", "decline")).toBeNull();
  expect(nextStatus("pending", "send")).toBeNull();
  // Only an artist's new albums, available once sent, can be switched off again (`stop`).
  for (const s of TERMINAL)
    for (const a of Object.keys(REQUEST_TRANSITIONS) as requests.RequestAction[])
      expect(nextStatus(s, a)).toBe(a === "stop" && s === "available" ? "cancelled" : null);
  // Every non-terminal status can still end: cancel reaches each of them.
  for (const s of requests.RequestStatus.options.filter((s) => !TERMINAL.includes(s)))
    expect(nextStatus(s, "cancel")).toBe("cancelled");
});

test("a request body: subject, seasons, language", () => {
  const ok = requests.RequestInput.safeParse({ subject: "tmdb:tv:1399", seasons: [1, 2], language: "de" });
  expect(ok.success).toBe(true);
  expect(requests.RequestInput.safeParse({ subject: "tmdb:show:1399" }).success).toBe(false);
  expect(requests.RequestInput.safeParse({ subject: "tmdb:movie:603", seasons: [] }).success).toBe(false);
});

test("list entry refs: a title, an item or a subject", () => {
  for (const ref of ["ti_vqcpgmb1ewsq2bbd", "it_vqcpgmb1ewsq2bbd", "tmdb:movie:603"])
    expect(lists.EntryRef.safeParse(ref).success).toBe(true);
  for (const ref of ["co_vqcpgmb1ewsq2bbd", "603", "ls_01jdx3k7m9q2r4s6t8v0w2y4z6"])
    expect(lists.EntryRef.safeParse(ref).success).toBe(false);
  expect(lists.SmartFilter.parse({})).toEqual({ sort: "added" });
});

test("a share link body has defaults; content reports need a known problem", () => {
  expect(share.ShareLinkInput.parse({ itemId: "it_vqcpgmb1ewsq2bbd", copyId: "cp_vqcpgmb1ewsq2bbd" })).toEqual({
    itemId: "it_vqcpgmb1ewsq2bbd",
    copyId: "cp_vqcpgmb1ewsq2bbd",
    days: 7,
    singleUse: false,
  });
  expect(share.ShareLinkInput.safeParse({ copyId: "cp_vqcpgmb1ewsq2bbd", days: 31 }).success).toBe(false);
  expect(health.ContentReportInput.safeParse({ titleId: "ti_vqcpgmb1ewsq2bbd", problem: "too-loud" }).success).toBe(
    false,
  );
});
