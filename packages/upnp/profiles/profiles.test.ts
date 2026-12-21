import { afterEach, expect, test } from "bun:test";
import { type FakeProfile, type FakeRenderer, startFakeRenderer } from "@catodi/fake-renderer";
import { findService } from "../discovery";
import {
  chooseStream,
  type DeviceDescription,
  describe,
  type Fetch,
  PROFILES,
  profileFor,
  type SourceFile,
} from "../index";
import { soap } from "../soap";
import { sinkMimeTypes } from ".";

const f: Fetch = (url, init) => fetch(url, init);
const fakes: FakeRenderer[] = [];
afterEach(async () => {
  for (const r of fakes.splice(0)) await r.stop();
});

const desc = (o: Partial<DeviceDescription>): DeviceDescription => ({
  udn: "x",
  friendlyName: "Device",
  manufacturer: "Acme",
  modelName: null,
  deviceType: "urn:schemas-upnp-org:device:MediaRenderer:1",
  location: "http://192.168.1.20:49152/description.xml",
  iconUrl: null,
  services: [],
  ...o,
});
const SONOS = profileFor(desc({ manufacturer: "Sonos, Inc.", udn: "rincon_000e58fa4e0001400" }), "");
const LG = profileFor(desc({ manufacturer: "LG Electronics" }), "");
const GENERIC = profileFor(desc({}), "http-get:*:audio/flac:*,http-get:*:audio/mpeg:*");
const OPEN = { ...GENERIC, capabilities: { ...GENERIC.capabilities, maxSampleRate: null } };

const file = (codec: string, sampleRate: number, bitDepth: number | null = 24): SourceFile => ({
  codec,
  lossless: ["flac", "alac", "pcm"].includes(codec),
  bitDepth,
  sampleRate,
  bitrateKbps: null,
  channels: 2,
});
const HIRES = file("flac", 96_000);

test("profiles: ids, quirks from the spikes, relay mirrors refusesHttps", () => {
  expect(PROFILES.map((p) => p.id)).toEqual(["sonos", "lg-webos", "generic"]);
  for (const p of PROFILES) {
    expect(p.capabilities.profile).toBe(p.id);
    expect(p.capabilities.needsRelay).toBe(p.quirks.refusesHttps);
  }
  expect(SONOS.quirks).toMatchObject({ alacInMp4: true, refusesHttps: false, stopBeforeLoad: false });
  expect(SONOS.capabilities).toMatchObject({ maxSampleRate: 48_000, gapless: true });
  expect(LG.quirks).toMatchObject({ refusesHttps: true, stopBeforeLoad: true, portChangesAtBoot: true });
  // A normal slow start (20 s+) must not count as stuck, and a retry must still fit before the deadline.
  expect(LG.quirks.stuckTransitioningMs).toBeGreaterThan(20_000);
  expect(LG.quirks.firstPlayTimeoutMs).toBeGreaterThan(LG.quirks.stuckTransitioningMs + 20_000);
  expect(GENERIC.id).toBe("generic");
  // Nobody checked SetNextAVTransportURI on an unknown device: no gapless promise there.
  expect(GENERIC.capabilities.gapless).toBe(false);
});

test("sink list: audio only, lower case, no parameters, deduplicated", () => {
  expect(
    sinkMimeTypes(
      "http-get:*:audio/FLAC:*, http-get:*:audio/mpeg:DLNA.ORG_PN=MP3,http-get:*:audio/mpeg:*,http-get:*:video/mp4:*," +
        "rtsp-rtp-udp:*:audio/L16:*,http-get:*:audio/L16;rate=44100;channels=2:*,http-get:*:application/ogg:*,junk",
    ),
  ).toEqual(["audio/flac", "audio/mpeg", "audio/l16", "application/ogg"]);
  // No answer to GetProtocolInfo: the profile's own list.
  expect(SONOS.capabilities.mimeTypes).toContain("audio/flac");
  expect(GENERIC.capabilities.mimeTypes).toEqual(["audio/flac", "audio/mpeg"]);
});

test("decision table per profile", () => {
  const rows: [string, typeof SONOS, SourceFile, { format: string; maxSampleRate: number | null; relay: boolean }][] = [
    // Done when: a 24/96 file plays on the Sonos as 24/48 …
    ["sonos 24/96 flac", SONOS, HIRES, { format: "flac", maxSampleRate: 48_000, relay: false }],
    ["sonos 16/44 flac", SONOS, file("flac", 44_100, 16), { format: "original", maxSampleRate: null, relay: false }],
    ["sonos 24/48 flac", SONOS, file("flac", 48_000), { format: "original", maxSampleRate: null, relay: false }],
    ["sonos mp3", SONOS, file("mp3", 44_100, null), { format: "original", maxSampleRate: null, relay: false }],
    ["sonos aac", SONOS, file("aac", 44_100, null), { format: "original", maxSampleRate: null, relay: false }],
    // Sonos lists audio/ogg for Vorbis but plays no Opus.
    ["sonos opus", SONOS, file("opus", 48_000, null), { format: "aac", maxSampleRate: null, relay: false }],
    // Sonos plays ALAC (listed as audio/mp4) as the original up to 48 kHz.
    ["sonos 16/44 alac", SONOS, file("alac", 44_100, 16), { format: "original", maxSampleRate: null, relay: false }],
    ["sonos 24/192 alac", SONOS, file("alac", 192_000), { format: "flac", maxSampleRate: 48_000, relay: false }],
    ["lg 16/44 flac", LG, file("flac", 44_100, 16), { format: "original", maxSampleRate: null, relay: true }],
    ["lg 24/96 flac", LG, HIRES, { format: "flac", maxSampleRate: 48_000, relay: true }],
    // pcm may be AIFF: no original to a device that lists only WAV.
    ["lg pcm", LG, file("pcm", 44_100, 16), { format: "flac", maxSampleRate: null, relay: true }],
    [
      "wav+aiff pcm",
      { ...GENERIC, capabilities: { ...GENERIC.capabilities, mimeTypes: ["audio/wav", "audio/aiff"] } },
      file("pcm", 44_100, 16),
      { format: "original", maxSampleRate: null, relay: false },
    ],
    ["lg wma", LG, file("wma", 44_100, null), { format: "aac", maxSampleRate: null, relay: true }],
    ["generic 24/96 flac", GENERIC, HIRES, { format: "flac", maxSampleRate: 48_000, relay: false }],
    // … and as the original wherever there is no limit (the web player asks /stream for "original" directly).
    ["no limit 24/96 flac", OPEN, HIRES, { format: "original", maxSampleRate: null, relay: false }],
    // A lossy source never becomes FLAC; nothing listed falls back to mp3.
    ["generic aac", GENERIC, file("aac", 44_100, null), { format: "mp3", maxSampleRate: null, relay: false }],
    [
      "empty list",
      { ...GENERIC, capabilities: { ...GENERIC.capabilities, mimeTypes: [] } },
      file("flac", 44_100, 16),
      { format: "mp3", maxSampleRate: null, relay: false },
    ],
  ];
  for (const [name, p, src, want] of rows) {
    const got: Record<string, unknown> = { name, ...chooseStream(p, src) };
    expect(got).toEqual({ name, ...want });
  }
});

test("profileFor against the fake renderer: description + GetProtocolInfo", async () => {
  const want: Record<FakeProfile, string> = { sonos: "sonos", lg: "lg-webos", generic: "generic" };
  for (const kind of ["sonos", "lg", "generic"] as FakeProfile[]) {
    const fake = await startFakeRenderer({ profile: kind });
    fakes.push(fake);
    const d = await describe(fake.location, { fetch: f });
    const cm = findService(d, "ConnectionManager");
    if (!cm) throw new Error("no ConnectionManager");
    const { Sink } = await soap(f, cm, "GetProtocolInfo");
    const p = profileFor(d, Sink ?? "");
    expect(p.id).toBe(want[kind]);
    expect(p.capabilities.mimeTypes).toContain("audio/flac");
    expect(p.capabilities.mimeTypes).not.toContain("video/mp4");
    if (kind === "sonos") expect(chooseStream(p, file("alac", 44_100, 16)).format).toBe("original");
  }
});
