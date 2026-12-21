import { expect, test } from "bun:test";
import { ipFromStatus } from "./discover.ts";

test("reads the TV's address from a webOS getStatus reply", () => {
  const msg = JSON.stringify({
    returnValue: true,
    wired: { state: "disconnected" },
    wifi: { state: "connected", ipAddress: "192.168.1.44" },
  });
  expect(ipFromStatus(msg)).toBe("192.168.1.44");
  expect(ipFromStatus("{}")).toBeUndefined();
  expect(ipFromStatus("not json")).toBeUndefined();
});
