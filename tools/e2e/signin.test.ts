import { expect, test } from "bun:test";
import { hotp, stepAt } from "@catodi/identity";
import { nextCode } from "./signin.ts";

test("nextCode: a step newer than the last spent one, inside the ±1 window", async () => {
  const key = new Uint8Array(20).fill(7);
  const at = 1_800_000_000_000;
  const t = stepAt(at);
  expect(await nextCode(key, -1, () => at)).toEqual({ code: hotp(key, t - 1), step: t - 1 });
  expect((await nextCode(key, t - 1, () => at)).step).toBe(t);
  expect((await nextCode(key, t, () => at)).step).toBe(t + 1);
  // The last one spent was t + 1: wait until the clock reaches it, then t + 2.
  let clock = at;
  const ticking = () => (clock += 15_000);
  expect((await nextCode(key, t + 1, ticking)).step).toBe(t + 2);
});
