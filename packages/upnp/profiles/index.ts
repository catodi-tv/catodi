// Device profiles (W5.4): which quirks a renderer has and what it plays, and original-or-transcode per file.
// Seeded from spikes/cast and research §3: Sonos (port 1400, FLAC/ALAC at most 24-bit/48 kHz, no Opus);
// LG webOS (DLNA port changes at boot, HTTPS refused with UPnP 716, first Play 20 s+, stuck in LG_TRANSITIONING).
// Everything a brand needs is data in this file (plan §3: no device-specific code): the quirks and capabilities
// (PROFILES), which description gets which row (MATCH) and where such devices are found (DISCOVERY). The code
// here and everywhere else reads the fields and never asks which brand it is.

import type { ChooseStream, DeviceDescription, DeviceProfile, ProfileFor, Quirks } from "../index";
import type { StreamFormat } from "../types.ts";

const BASE: Quirks = {
  stopBeforeLoad: false,
  firstPlayTimeoutMs: 15_000,
  stuckTransitioningMs: 0,
  portChangesAtBoot: false,
  refusesHttps: false,
  alacInMp4: false,
  dlnaFlags: null,
};

const profile = (id: string, quirks: Partial<Quirks>, caps: Partial<DeviceProfile["capabilities"]>): DeviceProfile => {
  const q = { ...BASE, ...quirks };
  return {
    id,
    quirks: q,
    capabilities: {
      profile: id,
      mimeTypes: ["audio/mpeg"],
      // Not measured on unknown devices: 48 kHz is what every renderer we know plays.
      maxSampleRate: 48_000,
      // Only where SetNextAVTransportURI is known to work; elsewhere setNext is a no-op and the next track loads.
      gapless: false,
      needsRelay: q.refusesHttps,
      volume: true,
      ...caps,
    },
  };
};

/** The quirks table. `mimeTypes` here is the fallback when the device does not answer GetProtocolInfo. */
export const PROFILES: readonly DeviceProfile[] = [
  profile(
    "sonos",
    { alacInMp4: true, firstPlayTimeoutMs: 10_000 },
    { gapless: true, mimeTypes: ["audio/flac", "audio/mpeg", "audio/mp4", "audio/aac", "audio/x-wav", "audio/ogg"] },
  ),
  profile(
    "lg-webos",
    // A normal first Play takes up to ~20 s (spike b4), so "stuck" must be longer than that, and the deadline must
    // leave room for one Stop + load + Play after it.
    {
      stopBeforeLoad: true,
      firstPlayTimeoutMs: 60_000,
      stuckTransitioningMs: 25_000,
      portChangesAtBoot: true,
      refusesHttps: true,
    },
    // ponytail: gapless off and 48 kHz are guesses (never measured on the C1); try SetNext and a 24/96 file there.
    { mimeTypes: ["audio/mpeg", "audio/flac", "audio/mp4", "audio/wav"], gapless: false },
  ),
  profile("generic", {}, {}),
];

const byId = (id: string) => PROFILES.find((p) => p.id === id) as DeviceProfile;

/** Which description gets which row of the table; the first match wins, anything else is "generic". */
const MATCH: readonly { id: string; manufacturer: RegExp; udnPrefix?: string }[] = [
  { id: "sonos", manufacturer: /sonos/i, udnPrefix: "rincon_" },
  { id: "lg-webos", manufacturer: /^LG\b/i },
];

function match(d: DeviceDescription): DeviceProfile {
  const m = MATCH.find((r) => r.manufacturer.test(d.manufacturer) || (!!r.udnPrefix && d.udn.startsWith(r.udnPrefix)));
  return byId(m?.id ?? "generic");
}

/**
 * Where the renderers of the table are found (spikes/cast/ssdp-module), as data for the app's discovery: the SSDP
 * device types to search for, the ports that tell a renderer's host apart when multicast does not get through, and
 * ports whose description sits at a fixed path (any other open port is asked at "/").
 */
export const DISCOVERY = {
  searchTargets: ["urn:schemas-upnp-org:device:MediaRenderer:1", "urn:schemas-upnp-org:device:ZonePlayer:1"],
  scanPorts: [1400, 3000],
  descriptions: [{ port: 1400, path: "/xml/device_description.xml" }],
} as const;

/** Audio MIME types of a GetProtocolInfo sink list: http-get entries, lower case, no parameters, deduplicated. */
export function sinkMimeTypes(sink: string): string[] {
  const out = new Set<string>();
  for (const entry of sink.split(",")) {
    const [proto, , mime] = entry.trim().split(":");
    const m = (mime ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
    if (proto === "http-get" && m.length <= 80 && (m.startsWith("audio/") || m === "application/ogg")) out.add(m);
  }
  return [...out].slice(0, 64);
}

export const profileFor: ProfileFor = (description, sinkProtocolInfo) => {
  const p = match(description);
  const mimeTypes = sinkMimeTypes(sinkProtocolInfo);
  return mimeTypes.length ? { ...p, capabilities: { ...p.capabilities, mimeTypes } } : p;
};

// What a device must list to play a codec (`AudioQuality.codec`, server/src/scan/read.ts). Opus only on an explicit
// audio/opus: Sonos and iOS list audio/ogg for Vorbis but do not play Opus (spikes, URL shape).
const CODEC_MIMES: Record<string, string[]> = {
  flac: ["audio/flac", "audio/x-flac"],
  mp3: ["audio/mpeg", "audio/mp3", "audio/mpeg3"],
  aac: ["audio/aac", "audio/aacp", "audio/mp4", "audio/x-m4a", "audio/m4a"],
  alac: ["audio/alac", "audio/x-alac"],
  opus: ["audio/opus"],
  vorbis: ["audio/ogg", "application/ogg", "audio/x-ogg", "audio/vorbis"],
  pcm: ["audio/wav", "audio/x-wav", "audio/wave", "audio/vnd.wave"],
};
// "pcm" is WAV or AIFF (read.ts codecName) and AudioQuality has no container, so the original goes only to a device
// that lists both; anything else gets a lossless FLAC transcode.
// ponytail: add the container to AudioQuality if WAV ever needs to pass through to a WAV-only device.
const AIFF = ["audio/aiff", "audio/x-aiff"];

// Transcode targets, best first.
const TARGETS: StreamFormat[] = ["flac", "aac", "opus", "mp3"];

const has = (mimeTypes: string[], list: string[]) => list.some((m) => mimeTypes.includes(m));
function plays(profile: DeviceProfile, codec: string): boolean {
  const { mimeTypes } = profile.capabilities;
  if (codec === "alac" && profile.quirks.alacInMp4 && mimeTypes.includes("audio/mp4")) return true;
  if (codec === "pcm" && !has(mimeTypes, AIFF)) return false;
  return has(mimeTypes, CODEC_MIMES[codec] ?? []);
}

export const chooseStream: ChooseStream = (profile, file) => {
  const { maxSampleRate } = profile.capabilities;
  const relay = profile.quirks.refusesHttps;
  const tooFast = maxSampleRate !== null && file.sampleRate > maxSampleRate;
  if (!tooFast && plays(profile, file.codec)) return { format: "original", maxSampleRate: null, relay };
  // A lossy source never becomes FLAC; mp3 is the one format every DLNA renderer must play.
  const format = TARGETS.find((f) => (file.lossless || f !== "flac") && plays(profile, f)) ?? "mp3";
  return { format, maxSampleRate: tooFast ? maxSampleRate : null, relay };
};
