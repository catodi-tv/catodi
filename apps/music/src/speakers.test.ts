import { expect, test } from "bun:test";
import { startFakeRenderer } from "@catodi/fake-renderer";
import { describe as describeDevice, type Fetch, profileFor } from "@catodi/upnp";
import type { Renderer } from "./rooms.ts";
import { checkAgain, type Report, speakerStatus } from "./speakers.ts";

const r: Renderer = {
  id: "uuid-1",
  name: "Küche",
  room: "Küche",
  model: null,
  reachable: true,
  reason: null,
  lastSeenAt: null,
  capabilities: null,
  wakeMac: null,
  favourite: false,
  isDefault: false,
};

test("what a phone reported becomes a plain line; an off speaker with a MAC is asleep and can be woken", () => {
  expect(speakerStatus(r)).toEqual({ key: "musicSpeakerOk", canWake: false });
  const off = { ...r, reachable: false, reason: "offline" as const };
  expect(speakerStatus(off)).toEqual({ key: "musicSpeakerOff", canWake: false });
  expect(speakerStatus({ ...off, wakeMac: "aa:bb:cc:00:11:22" })).toEqual({ key: "musicSpeakerAsleep", canWake: true });
  expect(speakerStatus({ ...off, reason: "refused" }).key).toBe("musicSpeakerRefuses");
  expect(speakerStatus({ ...off, reason: "cannotReachServer" }).key).toBe("musicSpeakerNoServer");
  expect(speakerStatus({ ...off, reason: "otherNetwork" }).key).toBe("musicSpeakerOtherNetwork");
  expect(speakerStatus({ ...off, reason: null }).key).toBe("musicSpeakerUnknown");
});

test("a fresh check on this device wins over the report", () => {
  expect(speakerStatus({ ...r, reachable: false, reason: "offline" }, "ok").key).toBe("musicSpeakerOk");
});

test("check again asks the speakers this device reaches and reports; the others keep what they had", async () => {
  const fake = await startFakeRenderer({ profile: "generic", trackMs: 3000 });
  try {
    const f: Fetch = (url, init) => fetch(url, init);
    const description = await describeDevice(fake.location, { fetch: f });
    const profile = profileFor(description, "");
    const mine = { ...r, id: description.udn, reachable: false, reason: "offline" as const };
    const far = { ...r, id: "elsewhere", reachable: false, reason: "offline" as const };
    const reports: [string, Report][] = [];
    const got = await checkAgain([mine, far], {
      lanOf: (id) => (id === mine.id ? { description, profile, fetch: f } : undefined),
      report: async (id, b) => void reports.push([id, b]),
    });
    expect([...got]).toEqual([[mine.id, "ok"]]);
    expect(reports).toHaveLength(1);
    expect(reports[0]?.[1]).toMatchObject({ reachable: true, reason: null });
    // Switched off: the same check reports it unreachable.
    await fake.stop();
    const again = await checkAgain([mine], {
      lanOf: () => ({ description, profile, fetch: f }),
      report: async (id, b) => void reports.push([id, b]),
    });
    expect(again.get(mine.id)).toBe("off");
    expect(reports[1]?.[1]).toMatchObject({ reachable: false, reason: "offline" });
  } finally {
    await fake.stop().catch(() => {});
  }
});
