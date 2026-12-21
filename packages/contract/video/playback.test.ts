import { expect, test } from "bun:test";
import { OpenAPIHono } from "@hono/zod-openapi";
import * as playback from "./playback.ts";
import * as reports from "./playback-reports.ts";

type Route = Parameters<OpenAPIHono["openapi"]>[0];
const routes = ([...Object.values(playback), ...Object.values(reports)] as unknown[]).filter(
  (r): r is Route => typeof r === "object" && r !== null && "method" in r && "path" in r && "responses" in r,
);

test("the wave 3 routes render to OpenAPI with camelCase keys only", () => {
  const app = new OpenAPIHono();
  for (const r of routes) app.openapi(r, (c) => c.body(null, 501) as never);
  const doc = app.getOpenAPI31Document({ openapi: "3.1.0", info: { title: "t", version: "0" } });
  const ops = Object.values(doc.paths ?? {}).flatMap((p) => Object.values(p as object));
  expect(ops.length).toBe(routes.length);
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

test("a device profile gets its defaults and a session body parses", () => {
  const s = playback.SessionInput.parse({
    itemId: "it_xk3hgb4fe1ryfpyp",
    deviceProfile: {
      platform: "webos",
      modelYear: 2021,
      containers: ["mp4"],
      hls: { native: true, mse: true },
      video: [{ codec: "hevc", maxWidth: 3840, maxHeight: 2160 }],
      audio: [{ codec: "eac3", maxChannels: 6 }],
    },
  });
  expect(s.deviceProfile).toMatchObject({
    hls: { fmp4: true },
    video: [{ bitDepths: [8], ranges: ["sdr"], interlaced: false }],
    webvtt: true,
    ass: false,
    network: "unknown",
  });
  expect(playback.SessionInput.safeParse({ itemId: "it_x", deviceProfile: {} }).success).toBe(false);
});
