import { afterEach, expect, test } from "bun:test";
import { type FakeRenderer, startFakeRenderer } from "@catodi/fake-renderer";
import { describe } from "../discovery";
import { type Fetch, UpnpError } from "../index";
import { VOLUME_STEP } from "../types.ts";
import { createVolume } from ".";

const fakes: FakeRenderer[] = [];
afterEach(async () => {
  for (const r of fakes.splice(0)) await r.stop();
});
const f: Fetch = (url, init) => fetch(url, init);
async function setup(profile: "sonos" | "generic" = "sonos") {
  const fake = await startFakeRenderer({ profile });
  fakes.push(fake);
  const d = await describe(fake.location, { fetch: f });
  const v = createVolume(d, { fetch: f });
  if (!v) throw new Error("no RenderingControl");
  return { fake, v, d };
}
const rcCalls = (fake: FakeRenderer) => fake.calls.filter((c) => c.service === "RenderingControl");

test("Sonos: the plain RenderingControl (not the group one), InstanceID 0, Channel Master, an integer", async () => {
  const { fake, v } = await setup("sonos");
  expect(await v.set(37.6)).toEqual({ volume: 38, muted: false });
  expect(fake.state().volume).toBe(38);
  const set = rcCalls(fake).find((c) => c.action === "SetVolume");
  expect(set?.args).toEqual({ InstanceID: "0", Channel: "Master", DesiredVolume: "38" });
});

test("set clamps to 0-100 and answers what the device reports", async () => {
  const { fake, v } = await setup();
  expect((await v.set(140)).volume).toBe(100);
  expect((await v.set(-5)).volume).toBe(0);
  expect(fake.state().volume).toBe(0);
});

test("a step moves one VOLUME_STEP from what the device has now, never more", async () => {
  const { fake, v, d } = await setup();
  await v.set(50);
  // Someone turned it on the device itself (or another phone): the step starts from there.
  await createVolume(d, { fetch: f })?.set(20);
  expect((await v.step(1)).volume).toBe(20 + VOLUME_STEP);
  expect((await v.step(-1)).volume).toBe(20);
  for (let i = 0; i < 3; i++) await v.step(-1);
  expect(fake.state().volume).toBe(Math.max(0, 20 - 3 * VOLUME_STEP));
  await v.set(99);
  expect((await v.step(1)).volume).toBe(100);
});

test("mute round trip", async () => {
  const { fake, v } = await setup();
  await v.setMuted(true);
  expect(fake.state().muted).toBe(true);
  expect((await v.read()).muted).toBe(true);
  await v.setMuted(false);
  expect((await v.read()).muted).toBe(false);
});

test("no RenderingControl: null; a device that is gone: UpnpError", async () => {
  const { v, d, fake } = await setup();
  expect(
    createVolume(
      { ...d, services: d.services.filter((s) => !s.serviceType.includes("RenderingControl")) },
      { fetch: f },
    ),
  ).toBeNull();
  await fake.stop();
  fakes.length = 0;
  await expect(v.read()).rejects.toBeInstanceOf(UpnpError);
});
