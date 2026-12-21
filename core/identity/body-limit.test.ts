import { expect, test } from "bun:test";
import { Problem } from "@catodi/kernel";
import { Hono } from "hono";
import { limitBodies, MCP_BODY_BYTES, ROUTE_BODY_BYTES } from "./body-limit.ts";
import { notePeer, peerOf } from "./throttle.ts";

const app = new Hono();
app.onError((e, c) => c.json({}, e instanceof Problem && e.def.code === "server.body-too-large" ? 413 : 500));
app.use("*", limitBodies(/^\/outputs$/));
app.post("*", (c) => c.text(peerOf(c.req.raw)));

/** Only the stated length matters: nothing reads the body. */
const stated = async (path: string, bytes: number) =>
  (await app.request(path, { method: "POST", body: "x", headers: { "content-length": String(bytes) } })).status;
const chunked = (path: string, bytes: number) => {
  const req = new Request(`http://x${path}`, {
    method: "POST",
    headers: { "transfer-encoding": "chunked" },
    body: new Blob([new Uint8Array(bytes)]).stream(),
  });
  notePeer(req, "192.0.2.7");
  return app.request(req);
};

test("8 MB on every route, more on /mcp for state_merge, none on a streamed upload", async () => {
  expect(await stated("/api", ROUTE_BODY_BYTES)).toBe(200);
  expect(await stated("/api", ROUTE_BODY_BYTES + 1)).toBe(413);
  expect(await stated("/mcp", MCP_BODY_BYTES)).toBe(200);
  expect(await stated("/mcp", MCP_BODY_BYTES + 1)).toBe(413);
  expect(await stated("/outputs", MCP_BODY_BYTES + 1)).toBe(200);
});

test("a chunked body is held to 8 MB on /mcp too, and keeps the TCP peer", async () => {
  expect((await chunked("/mcp", ROUTE_BODY_BYTES + 1)).status).toBe(413);
  expect(await (await chunked("/mcp", 10)).text()).toBe("192.0.2.7");
});
