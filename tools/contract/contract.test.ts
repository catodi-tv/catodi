import { expect, test } from "bun:test";
import { stale } from "./index.ts";

test("openapi.json and the client types match the routes (run `bun run contract`)", async () => {
  expect(await stale()).toEqual([]);
});
