import { expect, test } from "bun:test";
import { pinDigit } from "./pin.ts";

test("number keys of the remote, the keyboard and the number pad give their digit", () => {
  expect(pinDigit(48)).toBe("0");
  expect(pinDigit(57)).toBe("9");
  expect(pinDigit(96)).toBe("0");
  expect(pinDigit(105)).toBe("9");
  expect(pinDigit(13)).toBeNull();
  expect(pinDigit(47)).toBeNull();
  expect(pinDigit(58)).toBeNull();
  expect(pinDigit(0, "7")).toBe("7");
  expect(pinDigit(0, "a")).toBeNull();
  expect(pinDigit(65, "7")).toBeNull();
});
