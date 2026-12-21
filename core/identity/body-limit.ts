// How much body a route may be sent. It lives here because a chunked body becomes a new Request, which must keep the
// TCP peer noted on the old one (throttle.ts).
import { kernelErrors, Problem } from "@catodi/kernel";
import type { MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { notePeer, peerOf } from "./throttle.ts";

const MB = 1024 * 1024;
/** The largest real ones: a worker's 200,000 fingerprint hashes (2 to 3 MB), a queue of 5000 tracks (under 1 MB). */
export const ROUTE_BODY_BYTES = 8 * MB;
/** `state_merge` takes a whole user-state file as an argument. */
export const MCP_BODY_BYTES = 128 * MB;

const limitTo = (maxSize: number) =>
  bodyLimit({
    maxSize,
    onError: () => {
      throw new Problem(kernelErrors.bodyTooLarge);
    },
  });

/** Refuses larger bodies with 413 server.body-too-large; paths matching `open` stream theirs and have no limit here. */
export function limitBodies(open?: RegExp): MiddlewareHandler {
  const route = limitTo(ROUTE_BODY_BYTES);
  const mcp = limitTo(MCP_BODY_BYTES);
  return (c, next) => {
    if (open?.test(c.req.path)) return next();
    const first = c.req.raw;
    // A chunked body is read here, before /mcp has checked the token, so only one that states its length gets the room.
    const stated = first.headers.has("content-length") && !first.headers.has("transfer-encoding");
    return (c.req.path === "/mcp" && stated ? mcp : route)(c, () => {
      // Without its peer every chunked client would share one throttle key and lose its address (W5.6).
      if (c.req.raw !== first) notePeer(c.req.raw, peerOf(first));
      return next();
    });
  };
}
