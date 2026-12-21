// The plain types the UPnP package shares with Catodi Music's contract (packages/contract/music/playback.ts holds
// the zod schemas of the same shapes for the server's routes). Pure TypeScript: this package has no dependencies.

/** What the server can stream: the file as it is, or a transcode. */
export type StreamFormat = "original" | "opus" | "aac" | "mp3" | "flac";

/** UPnP AVTransport states as the app uses them; "transitioning" also covers a stuck vendor state. */
export type TransportState = "stopped" | "playing" | "paused" | "transitioning" | "noMedia" | "error";

/** What the device profile found out, as much as the rooms sheet needs. */
export type DeviceCapabilities = {
  /** Profile id of the quirks table: "sonos", "lg-webos", "generic". */
  profile: string;
  /** MIME types it says it plays (ConnectionManager GetProtocolInfo), lower case, without parameters. */
  mimeTypes: string[];
  /** Highest sample rate it plays as is; above it the stream is resampled to 48 kHz. null = unknown. */
  maxSampleRate: number | null;
  /** SetNextAVTransportURI works (gapless); else the next track starts after a gap. */
  gapless: boolean;
  /** It refuses HTTPS stream URLs (UPnP 716): a relay serves plain HTTP to it. */
  needsRelay: boolean;
  /** RenderingControl volume works. */
  volume: boolean;
};

/** Volume and mute of one output as the app shows them. */
export type DeviceVolume = {
  deviceId: string;
  supported: boolean;
  volume: number | null;
  muted: boolean | null;
  at: number;
};

export type DeviceHealthState =
  | "ok"
  | "off"
  | "refusesControl"
  | "cannotReachServer"
  | "otherNetwork"
  | "asleep"
  | "unknown";

export type DeviceHealth = {
  deviceId: string;
  state: DeviceHealthState;
  /** A stable code with the detail ("upnp_716", "http_403", "timeout", …); null when "ok". */
  code: string | null;
  canWake: boolean;
  checkedAt: number;
};

/** The file on disk, as far as choosing a stream needs it. */
export type AudioQuality = {
  /** Lower-case codec name: flac, mp3, aac, opus, alac, … */
  codec: string;
  lossless: boolean;
  bitDepth: number | null;
  sampleRate: number;
  bitrateKbps: number | null;
  channels: number;
};

/** Steps the hardware buttons and the slider's arrows move a device by; never more than one step per press. */
export const VOLUME_STEP = 1;
