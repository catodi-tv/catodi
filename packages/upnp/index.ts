// Public API of @catodi/upnp: the wave-5 contract (orchestrator-owned). W5.3 (outputs), W5.4 (profiles) and
// W5.13 (relay) code against these types. Implementations live in the owners' folders (README.md) and are
// exported here by appending ONE line each, under the owner's marker below; never edit another owner's lines.
//
// Names the owners export (each must have exactly the type given here):
//   W5.2: `parseSsdp: ParseSsdp`, `describe: Describe`, `didl: MakeDidl`, `createRenderer: CreateRenderer`,
//         `UpnpError` (the class below is the one to throw).
//   W5.4: `profileFor: ProfileFor`, `chooseStream: ChooseStream`, `PROFILES: readonly DeviceProfile[]`.
//   W5.13 implements `StreamRelay` in app/src/player/outputs/relay.ts (it needs the native module); this package
//   only calls it.
//   Wave 6: W6.1 `createVolume: CreateVolume` (src/volume/), W6.3 `diagnose: Diagnose`, `magicPacket: MagicPacket` (src/diagnose.ts).
//   No brand-specific protocol in this package (plan §3): only AVTransport, RenderingControl and ConnectionManager.
import type {
  AudioQuality,
  DeviceCapabilities,
  DeviceHealth,
  DeviceVolume,
  StreamFormat,
  TransportState,
} from "./types.ts";

export type { DeviceCapabilities, DeviceHealth, DeviceVolume, StreamFormat, TransportState };

// ------------------------------------------------------------------------------------------------ transport

/** The part of `fetch` this package uses. LAN URLs only; every call has a timeout through `signal`. */
export type Fetch = (
  url: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
    redirect?: "manual";
  },
) => Promise<{ status: number; headers: { get(name: string): string | null }; text(): Promise<string> }>;

/**
 * A SOAP fault or a transport failure. `code`: "upnp_<n>" for a UPnP error code (701, 716, …), "http_<status>",
 * "timeout", "unreachable", "bad_reply", "other_device" (the description has no device with the asked UDN).
 */
export class UpnpError extends Error {
  constructor(
    readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
    this.name = "UpnpError";
  }
}

// ------------------------------------------------------------------------------------------------ discovery (W5.2)

/** One SSDP reply or NOTIFY, parsed. Only accepted when `location`'s host is the sender and a private address. */
export type SsdpFound = {
  /** UDN without "uuid:", lower case: the `CastDeviceId`. */
  udn: string;
  location: string;
  server: string;
  /** ST or NT. */
  target: string;
  from: string;
  /** NOTIFY ssdp:byebye. */
  byebye: boolean;
};
/** null for anything that is not a usable reply (too long, no LOCATION or USN, LOCATION pointing elsewhere). */
export type ParseSsdp = (from: string, text: string) => SsdpFound | null;

export type ServiceInfo = {
  serviceType: string;
  serviceId: string;
  /** Absolute URLs, resolved against the description's base. */
  controlUrl: string;
  eventSubUrl: string;
  scpdUrl: string;
};

export type DeviceDescription = {
  udn: string;
  friendlyName: string;
  manufacturer: string;
  modelName: string | null;
  deviceType: string;
  /** The description URL it was read from; its host and port are the device's address now (the LG's port changes at boot). */
  location: string;
  /** Largest PNG/JPEG icon, absolute; null without one. */
  iconUrl: string | null;
  /** Of the device and its embedded devices (Sonos puts AVTransport into an embedded MediaRenderer). */
  services: ServiceInfo[];
};
/** Reads the description at `location` (3 s timeout, size cap). Throws `UpnpError`. */
/** `udn`: the device of that UDN in the description (root or embedded), as an SSDP reply named it. */
export type Describe = (
  location: string,
  opts: { fetch: Fetch; signal?: AbortSignal; udn?: string },
) => Promise<DeviceDescription>;

// ------------------------------------------------------------------------------------------------ metadata (W5.2)

/** What a renderer shows and what it fetches. URLs are absolute; `url` is the cast URL (or the relay's). */
export type TrackMeta = {
  /** The queue item id; becomes the DIDL item id, so a state read can say which item plays. */
  itemId: string;
  url: string;
  mimeType: string;
  title: string;
  artist: string | null;
  album: string | null;
  artUrl: string | null;
  durationMs: number | null;
  trackNumber: number | null;
};
/** DIDL-Lite of one item, XML-escaped, with `protocolInfo` "http-get:*:<mime>:*" (DLNA flags from the profile when given). */
export type MakeDidl = (meta: TrackMeta, opts?: { dlnaFlags?: string }) => string;

// ------------------------------------------------------------------------------------------------ renderer (W5.2)

/** A device's state as read from events, or by polling when events do not arrive. */
export type RendererState = {
  transport: TransportState;
  /** The DIDL item id of what plays when it is one of ours, else null (then `foreignTitle` may be set). */
  itemId: string | null;
  foreignTitle: string | null;
  /** The URL it plays (TrackURI), "" for none. */
  uri: string;
  positionMs: number;
  durationMs: number | null;
  /** Ms since the epoch when the read began: a read begun before a command may not show it yet. */
  at: number;
};

/**
 * Where GENA events arrive: the native module's small HTTP listener (`startEvents`).
 * Without it (web, tests without the fake) the renderer polls.
 */
export type EventSink = {
  /** `http://<phone LAN ip>:<port>/upnp/<token>`: the CALLBACK the renderer subscribes with. */
  callbackUrl: string;
  /** Called with every NOTIFY body for a subscription id; answers a function that stops listening. */
  listen(onEvent: (sid: string, body: string) => void): () => void;
};

/**
 * The phone relay (W5.13) for devices whose profile says `refusesHttps`: the renderer passes every stream URL
 * through `wrap` before handing it to such a device. Implemented in the app (it needs the native module).
 */
export type StreamRelay = {
  /**
   * A plain-HTTP LAN URL on the phone that serves `httpsUrl` to `deviceIp` only. "current" and "next" each replace
   * the previous one in their slot. Wrapping an `httpsUrl` that is already served (the next track the device moved
   * on to) moves it to `slot` and answers the same URL.
   */
  wrap(httpsUrl: string, opts: { deviceId: string; deviceIp: string; slot: "current" | "next" }): Promise<string>;
  /** The cast to this device ended: stop serving it (and the listener when no device is left). */
  release(deviceId: string): Promise<void>;
};

export type RendererOptions = {
  fetch: Fetch;
  /** From `profileFor` (W5.4): timeouts, Stop-before-SetURI, the relay need, … */
  profile: DeviceProfile;
  events?: EventSink;
  relay?: StreamRelay;
  /** Poll interval when there are no events (default 2000; "a pause on the speaker shows within 2 s"). */
  pollMs?: number;
  /**
   * The clock for every wait, poll and SOAP timeout (default the globals). React Native on Android drives its timers by
   * screen frames, which stop with the screen off: the Music app passes timers that do not (src/cast-native.ts).
   */
  timers?: Timers;
};

/** A setTimeout/clearTimeout pair, called unbound (plain functions, no `this`). */
export type Timers = {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(id: unknown): void;
};
export const globalTimers: Timers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
};

/** Control of one renderer. Every call throws `UpnpError`; quirks (LG: Stop and wait for STOPPED, 20 s first Play, recover from LG_TRANSITIONING) are handled inside from the profile. */
export type Renderer = {
  readonly description: DeviceDescription;
  readonly profile: DeviceProfile;
  /** SetAVTransportURI (+ Play when `play`, then a Seek to `positionMs`). */
  load(meta: TrackMeta, opts?: { play?: boolean; positionMs?: number }): Promise<void>;
  /** SetNextAVTransportURI for gapless; null clears it. A no-op when `profile.capabilities.gapless` is false. */
  setNext(meta: TrackMeta | null): Promise<void>;
  play(): Promise<void>;
  pause(): Promise<void>;
  stop(): Promise<void>;
  seek(positionMs: number): Promise<void>;
  /** Reads the state now (GetTransportInfo + GetPositionInfo). */
  read(): Promise<RendererState>;
  /**
   * Item ids this controller handed the device before it restarted (its queue): a read names them as ours by their
   * DIDL id, as it does the ones it loaded itself.
   */
  adopt(itemIds: Iterable<string>): void;
  /** Live state: events through `events`, else polling. Answers the function that stops it (and unsubscribes). */
  watch(onState: (s: RendererState) => void, onError: (e: UpnpError) => void): () => void;
  /**
   * Only an OS output whose receiver holds a queue of its own (the Cast SDK, W6.4): takes the items after the
   * current one, so it plays on while the app's JS sleeps. UPnP renderers have none: the native feed (W6.10) keeps
   * them going with standard SetNext. No brand queue (plan §3).
   */
  feed?(ahead: TrackMeta[]): Promise<void>;
};
export type CreateRenderer = (description: DeviceDescription, opts: RendererOptions) => Renderer;

// ------------------------------------------------------------------------------------------------ profiles (W5.4)

/** Per-device behaviour, seeded from spikes/cast (Sonos on 1400; LG: port changes at boot, refuses HTTPS, stuck LG_TRANSITIONING). */
export type Quirks = {
  /** Stop and wait for STOPPED before SetAVTransportURI (LG). */
  stopBeforeLoad: boolean;
  /** How long the first Play after a load may take before it counts as failed (LG: 20 s+). */
  firstPlayTimeoutMs: number;
  /** Send Stop and retry once when the device answers 701 or stays "transitioning" longer than this (LG_TRANSITIONING); 0 = never. */
  stuckTransitioningMs: number;
  /** Re-find the description port before every session instead of trusting the last one (LG). */
  portChangesAtBoot: boolean;
  /** HTTPS URLs fail with UPnP 716 (LG): use the relay. */
  refusesHttps: boolean;
  /** Lists ALAC under audio/mp4 (an .m4a) instead of an ALAC type of its own: the original still plays there. */
  alacInMp4: boolean;
  /** DLNA.ORG flags for `protocolInfo`, or null for "*". */
  dlnaFlags: string | null;
};

export type DeviceProfile = {
  /** "sonos", "lg-webos", "generic", … : `DeviceCapabilities.profile`. */
  id: string;
  quirks: Quirks;
  capabilities: DeviceCapabilities;
};

/**
 * The profile of a device from its description and `GetProtocolInfo` sink list (comma-separated as the device
 * sends it). Unknown devices get "generic" with what they report.
 */
export type ProfileFor = (description: DeviceDescription, sinkProtocolInfo: string) => DeviceProfile;

/** What the file is: `Track.quality`. */
export type SourceFile = AudioQuality;

/**
 * Original or transcode for this device (a 24/96 FLAC on a Sonos: FLAC at 48 kHz). Feeds `CastStreamRequest`
 * `format` and `maxSampleRate`; `relay` mirrors `quirks.refusesHttps`.
 */
export type StreamDecision = { format: StreamFormat; maxSampleRate: number | null; relay: boolean };
export type ChooseStream = (profile: DeviceProfile, file: SourceFile) => StreamDecision;

// ------------------------------------------------------------------------------------------------ volume (W6.1)

/**
 * RenderingControl volume and mute (InstanceID 0, Channel Master, 0-100) of one renderer. `set` clamps to 0-100
 * and answers what the device reports afterwards, so the slider snaps to it. Throws `UpnpError`.
 */
export type VolumeControl = {
  read(): Promise<{ volume: number; muted: boolean }>;
  set(volume: number): Promise<{ volume: number; muted: boolean }>;
  /** One `VOLUME_STEP` up or down from what the device reports now (hardware keys): never more per press. */
  step(direction: 1 | -1): Promise<{ volume: number; muted: boolean }>;
  setMuted(muted: boolean): Promise<void>;
};
/** null when the description has no RenderingControl service. */
export type CreateVolume = (description: DeviceDescription, opts: { fetch: Fetch }) => VolumeControl | null;

// ------------------------------------------------------------------------------------------------ health (W6.3)

/**
 * Checks one remembered device with standard calls only: its description at `location` (null = no address known),
 * `GetTransportInfo`, and, with `testUrl`, whether it takes a URL (`SetAVTransportURI` on an idle device only,
 * then `Stop`; never while it plays). `wakeMac` only feeds `canWake`. Never throws: failures are the answer.
 */
export type Diagnose = (
  device: { id: string; location: string | null; wakeMac: string | null },
  opts: { fetch: Fetch; testUrl?: string; onWifi: boolean; signal?: AbortSignal },
) => Promise<DeviceHealth>;
/** The 102-byte Wake-on-LAN magic packet for a MAC ("aa:bb:…"), base64, for the module's `sendUdp(…, 9, …, true)`. */
export type MagicPacket = (mac: string) => string;

// ------------------------------------------------------------------------------------------------ exports
// W5.2 appends its export lines here.
export { createRenderer } from "./avtransport";
// W6.3 appends its export lines here.
export { diagnose, magicPacket } from "./diagnose";
export { didl } from "./didl";
export { describe, findService, parseSsdp } from "./discovery";
// W5.4 appends its export lines here.
export { chooseStream, DISCOVERY, PROFILES, profileFor } from "./profiles";
// Catodi (W7.2): the raw SOAP call, for GetProtocolInfo before profileFor.
export { soap } from "./soap";
// One press, one step: the volume keys and the cast remote's tests use the same step.
export { VOLUME_STEP } from "./types.ts";
// W6.1 appends its export lines here.
export { createVolume } from "./volume";
