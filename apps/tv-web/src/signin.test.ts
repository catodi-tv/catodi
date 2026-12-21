import { expect, test } from "bun:test";
import type { S } from "./api.ts";
import { codeSignIn, device, formatCode, linkAddress } from "./signin.ts";

const started = (code: string): S["DeviceCodeStarted"] => ({
  code,
  pollToken: `ctk_d_${code}_xxxxxxxxxxxx`,
  verificationUrl: `http://cat.local:7787/link?code=${code}`,
  expiresAt: "2026-11-24T10:10:00.000Z",
  intervalS: 5,
});
const signedIn = { token: "ctk_s_tv", me: {} } as S["SignedIn"];

/** A fake server answering polls from a script; records what the TV showed and how long it slept. */
function fake(answers: (S["DeviceCodeState"] | Error)[]) {
  const shown: string[] = [];
  const slept: number[] = [];
  const polled: string[] = [];
  let n = 0;
  const api = {
    start: () => Promise.resolve(started(String(11111111 * ++n))),
    poll: (t: string) => {
      polled.push(t);
      const a = answers.shift();
      return a instanceof Error || !a ? Promise.reject(a || new Error("no more answers")) : Promise.resolve(a);
    },
  };
  const run = (live = () => true) =>
    codeSignIn(
      api,
      (s) => shown.push(s.code),
      (ms) => {
        slept.push(ms);
        return Promise.resolve();
      },
      live,
    );
  return { run, shown, slept, polled };
}

test("polls every intervalS until approved, past pending and a failed poll", async () => {
  const f = fake([{ state: "pending" }, new Error("wifi"), { state: "approved", signedIn }]);
  expect(await f.run()).toBe(signedIn);
  expect(f.shown).toEqual(["11111111"]);
  expect(f.slept).toEqual([5000, 5000, 5000]);
});

test("an expired code is replaced and the new one is polled", async () => {
  const f = fake([{ state: "expired" }, { state: "approved", signedIn }]);
  expect(await f.run()).toBe(signedIn);
  expect(f.shown).toEqual(["11111111", "22222222"]);
  expect(f.polled).toEqual(["ctk_d_11111111_xxxxxxxxxxxx", "ctk_d_22222222_xxxxxxxxxxxx"]);
});

test("a declined code ends the flow", async () => {
  expect(await fake([{ state: "pending" }, { state: "denied" }]).run()).toBe("denied");
});

test("stops polling once the screen is gone", async () => {
  let live = true;
  const f = fake([{ state: "pending" }]);
  const done = f.run(() => live);
  live = false;
  expect(await done).toBeNull();
  expect(f.polled).toEqual([]);
});

test("formats the code, the link address and the device", () => {
  expect(formatCode("12345678")).toBe("1234 5678");
  expect(linkAddress("http://cat.local:7787/link?code=12345678")).toBe("http://cat.local:7787/link");
  const lg = "Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 Chrome/79.0.3945.79 Safari/537.36 WebAppManager";
  expect(device(lg, "0.1.0")).toEqual({ name: "LG TV", platform: "webos", appVersion: "0.1.0" });
  expect(device("Mozilla/5.0 (SMART-TV; LINUX; Tizen 6.0)", "1").platform).toBe("tizen");
  expect(device("Mozilla/5.0 (X11; Linux x86_64) Chrome/140", "1").platform).toBe("other");
});

test("the TV keeps a valid key and makes a new one for junk; a default is this TV's row of a profile still there", async () => {
  const { deviceKey, defaultProfile } = await import("./signin.ts");
  expect(deviceKey("kept-key-0123456789", Math.random)).toEqual({ key: "kept-key-0123456789", made: false });
  const made = deviceKey("bad key", () => 0.5);
  expect(made.made).toBe(true);
  expect(made.key).toMatch(/^[A-Za-z0-9_-]{24}$/);
  expect(deviceKey(undefined, () => 0.99999).key).toHaveLength(24);
  const p = (id: string, hasPin = false) => ({ id, name: id, hasPin }) as S["Profile"];
  const d = (device: string, profileId: string) => ({ device, profileId }) as S["DeviceDefault"];
  const profiles = [p("pr_a"), p("pr_b", true)];
  expect(defaultProfile(profiles, [d("other", "pr_a"), d("mine", "pr_b")], "mine")?.id).toBe("pr_b");
  expect(defaultProfile(profiles, [d("other", "pr_a")], "mine")).toBeNull();
  expect(defaultProfile(profiles, [d("mine", "pr_gone")], "mine")).toBeNull();
});
