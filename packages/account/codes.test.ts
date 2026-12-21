import { expect, test } from "bun:test";
import type { Schemas } from "@catodi/client";
import { codeSignIn, linkAddress } from "./codes.ts";

const started = (n: number) => ({
  code: `1234567${n}`,
  pollToken: `p${n}`,
  verificationUrl: "http://x/link",
  expiresAt: "",
  intervalS: 1,
});
const signedIn = { token: "t" } as unknown as Schemas["SignedIn"];

test("expired code is replaced, a failed poll retried, approval returns the session", async () => {
  const states: (Schemas["DeviceCodeState"] | Error)[] = [
    { state: "pending" },
    new Error("wifi"),
    { state: "expired" },
    { state: "approved", signedIn },
  ];
  let n = 0;
  const shown: string[] = [];
  const res = await codeSignIn(
    {
      start: async () => started(++n) as Schemas["DeviceCodeStarted"],
      poll: async () => {
        const s = states.shift() as Schemas["DeviceCodeState"] | Error;
        if (s instanceof Error) throw s;
        return s;
      },
    },
    (s) => shown.push(s.code),
    async () => {},
    () => true,
  );
  expect(res).toBe(signedIn);
  expect(shown).toEqual(["12345671", "12345672"]);
});

test("denied, and leaving the screen stops the loop", async () => {
  const api = {
    start: async () => started(1) as Schemas["DeviceCodeStarted"],
    poll: async () => ({ state: "denied" as const }),
  };
  expect(
    await codeSignIn(
      api,
      () => {},
      async () => {},
      () => true,
    ),
  ).toBe("denied");
  expect(
    await codeSignIn(
      api,
      () => {},
      async () => {},
      () => false,
    ),
  ).toBeNull();
});

test("an approving device reads the waiting code typed, spaced or from the scanned QR, and nothing else", async () => {
  const { codeIn } = await import("./links.ts");
  expect(codeIn("1234 5678")).toBe("12345678");
  expect(codeIn(" 1234-5678 ")).toBe("12345678");
  // The QR of every client (CodeSignIn, tv-web) carries the approve page with the code; /link is the typed fallback.
  expect(codeIn("https://music.home:8097/approve-tv?code=87654321")).toBe("87654321");
  expect(codeIn("http://10.0.0.5:7787/link?code=1234%205678")).toBe("12345678");
  for (const bad of [
    "1234567",
    "123456789",
    "https://h/approve-tv?code=1234",
    "https://h/join#t=abc",
    "https://h/other?code=12345678",
    "catodi://approve-tv?code=12345678",
    "",
  ])
    expect(codeIn(bad)).toBeNull();
});

test("the typed address is the verification URL without its query", () => {
  expect(linkAddress("http://cat.local:7787/approve-tv?code=12345678")).toBe("http://cat.local:7787/approve-tv");
  expect(linkAddress("https://music.home/approve-tv")).toBe("https://music.home/approve-tv");
});
