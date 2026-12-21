// A fake DLNA/UPnP renderer for tests and local runs: never a real device. One profile flag makes it behave like
// the devices measured in spikes/cast:
//   sonos    description at /xml/device_description.xml, AVTransport in an embedded MediaRenderer,
//            SetNextAVTransportURI, GENA events (standard UPnP only: no brand queue, plan §3)
//   lg       description at /, a new port on every reboot(), HTTPS URIs refused with UPnP 716, a slow first Play
//            (TRANSITIONING for `slowStartMs`), SetAVTransportURI only when STOPPED (else 701), a Stop that takes
//            `stopMs`, and jam(): the next Play sticks in LG_TRANSITIONING and every call but Stop answers 701
//   generic  a plain MediaRenderer with SetNextAVTransportURI and events
// Time is real (tests pass short `trackMs`/`slowStartMs`). Run it alone:
//   bun tools/fake-renderer/index.ts [--profile sonos|lg|generic] [--port 4150] [--host 127.0.0.1] [--track-ms 30000]

export type FakeProfile = "sonos" | "lg" | "generic";
export type FakeOptions = {
  profile?: FakeProfile;
  hostname?: string;
  /** The host the description URL names when it differs from the bind address (a container binds 0.0.0.0). */
  advertise?: string;
  /** 0 = any free port (default). */
  port?: number;
  /** Track length when the DIDL has no duration (default 180 000). */
  trackMs?: number;
  /** LG: how long Play stays TRANSITIONING (default 8000 on lg, else 0). */
  slowStartMs?: number;
  /** LG: how long Stop takes (default 500 on lg, else 0). */
  stopMs?: number;
  /**
   * URIs whose stream the device loses while paused (a transcode: no length, no byte ranges). A Play after a pause on
   * one starts the next URI, or stops without one, as the real Sonos Move did after a 10 s pause (5 Dec 2026).
   */
  lostWhilePaused?: (uri: string) => boolean;
};
export type FakeCall = { service: string; action: string; args: Record<string, string> };
export type FakeTrack = { uri: string; meta: string; title: string | null; durationMs: number };
export type FakeState = {
  transport: string;
  track: FakeTrack | null;
  next: FakeTrack | null;
  positionMs: number;
  volume: number;
  muted: boolean;
};
export type FakeRenderer = {
  readonly profile: FakeProfile;
  readonly udn: string;
  /** The MediaRenderer's UDN: the root's, or for Sonos its embedded renderer's (`…_MR`), which a search reply names. */
  readonly rendererUdn: string;
  /** The description URL; changes with reboot(). */
  readonly location: string;
  readonly calls: FakeCall[];
  /** "start <uri>" when a track starts, "<STATE>" on every transport change: the gapless check reads it. */
  readonly history: string[];
  state(): FakeState;
  /** Someone pressed a button on the device itself. */
  press(action: "play" | "pause" | "stop"): void;
  /** Another app or the TV's own input took over. */
  playForeign(title: string): void;
  /** LG: the next Play gets stuck in LG_TRANSITIONING until a Stop. */
  jam(): void;
  /** Restart: state cleared, subscriptions dropped; the LG comes back on another port. */
  reboot(): Promise<void>;
  stop(): Promise<void>;
};

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
const unesc = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
const val = (xml: string, name: string) =>
  unesc(new RegExp(`<(?:\\w+:)?${name}>([\\s\\S]*?)</(?:\\w+:)?${name}>`).exec(xml)?.[1] ?? "");
const hms = (ms: number) => {
  const s = Math.floor(Math.max(0, ms) / 1000);
  return `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};
const parseHms = (t: string) => {
  const m = /^(\d+):(\d+):(\d+)/.exec(t);
  return m ? ((Number(m[1]) * 60 + Number(m[2])) * 60 + Number(m[3])) * 1000 : null;
};

const SINKS: Record<FakeProfile, string> = {
  sonos: "http-get:*:audio/flac:*,http-get:*:audio/mpeg:*,http-get:*:audio/mp4:*,http-get:*:audio/x-wav:*",
  lg: "http-get:*:audio/mpeg:*,http-get:*:audio/flac:*,http-get:*:audio/mp4:*,http-get:*:audio/wav:*,http-get:*:video/mp4:*",
  generic: "http-get:*:audio/mpeg:*,http-get:*:audio/flac:*",
};

type Svc = "AVTransport" | "RenderingControl" | "ConnectionManager";

export async function startFakeRenderer(o: FakeOptions = {}): Promise<FakeRenderer> {
  const profile = o.profile ?? "generic";
  const lg = profile === "lg";
  const sonos = profile === "sonos";
  const trackMs = o.trackMs ?? 180_000;
  const slowStartMs = o.slowStartMs ?? (lg ? 8000 : 0);
  const stopMs = o.stopMs ?? (lg ? 500 : 0);
  const hostname = o.hostname ?? "127.0.0.1";
  const udn = sonos
    ? "RINCON_000E58FA4E0001400"
    : `${lg ? "4c6b5f3e" : "9e1f0c2a"}-fake-4d2a-9b1e-${crypto.randomUUID().slice(0, 12)}`;
  const descPath = sonos ? "/xml/device_description.xml" : lg ? "/" : "/description.xml";
  const svcPath = (s: Svc, kind: "control" | "event") =>
    sonos ? `/MediaRenderer/${s}/${kind === "control" ? "Control" : "Event"}` : `/${s}/${udn}/${kind}.xml`;

  const calls: FakeCall[] = [];
  const history: string[] = [];
  const subs = new Map<string, { callback: string; seq: number }>();
  let s: FakeState;
  let posAt = 0; // when positionMs was last set while playing
  let jammed = false;
  let jamNext = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const reset = () => {
    clearTimeout(timer);
    s = {
      transport: "NO_MEDIA_PRESENT",
      track: null,
      next: null,
      positionMs: 0,
      volume: 20,
      muted: false,
    };
    jammed = jamNext = false;
  };
  reset();

  const position = () => (s.transport === "PLAYING" ? s.positionMs + Date.now() - posAt : s.positionMs);
  const freeze = () => {
    s.positionMs = position();
    posAt = Date.now();
  };
  const notify = () => {
    const last =
      `<Event xmlns="urn:schemas-upnp-org:metadata-1-0/AVT/"><InstanceID val="0">` +
      `<TransportState val="${s.transport}"/><CurrentTrackURI val="${esc(s.track?.uri ?? "")}"/>` +
      `<CurrentTrackMetaData val="${esc(s.track?.meta ?? "")}"/><CurrentTrackDuration val="${hms(s.track?.durationMs ?? 0)}"/>` +
      "</InstanceID></Event>";
    const body = `<?xml version="1.0"?><e:propertyset xmlns:e="urn:schemas-upnp-org:event-1-0"><e:property><LastChange>${esc(last)}</LastChange></e:property></e:propertyset>`;
    for (const [sid, sub] of subs) {
      const headers = {
        "Content-Type": 'text/xml; charset="utf-8"',
        NT: "upnp:event",
        NTS: "upnp:propchange",
        SID: sid,
        SEQ: String(sub.seq++),
      };
      fetch(sub.callback, { method: "NOTIFY", headers, body }).catch(() => {});
    }
  };
  const setTransport = (t: string) => {
    freeze();
    if (t === s.transport) return;
    s.transport = t;
    history.push(t);
    schedule();
    notify();
  };
  const startTrack = (t: FakeTrack | null) => {
    s.track = t;
    s.positionMs = 0;
    posAt = Date.now();
    if (t) history.push(`start ${t.uri}`);
  };
  /** Plans the end of the playing track: the SetNext URI (gapless), or STOPPED. */
  function schedule() {
    clearTimeout(timer);
    if (s.transport !== "PLAYING" || !s.track) return;
    timer = setTimeout(
      () => {
        if (s.next) {
          startTrack(s.next);
          s.next = null;
        } else {
          startTrack(s.track);
          setTransport("STOPPED");
          return;
        }
        schedule();
        notify();
      },
      Math.max(0, s.track.durationMs - position()),
    );
  }
  const track = (uri: string, meta: string): FakeTrack => {
    const didl = unesc(meta);
    const dur = /\sduration="([^"]+)"/.exec(didl)?.[1];
    return { uri, meta, title: val(meta, "dc:title") || null, durationMs: (dur && parseHms(dur)) || trackMs };
  };

  class Fault extends Error {
    constructor(readonly code: number) {
      super(String(code));
    }
  }
  const avt = (action: string, a: Record<string, string>): Record<string, string | number> => {
    const control = !action.startsWith("Get");
    if (jammed && control && action !== "Stop") throw new Fault(701);
    switch (action) {
      case "SetAVTransportURI": {
        const uri = a.CurrentURI ?? "";
        if (lg && uri.startsWith("https:")) throw new Fault(716);
        if (lg && !["STOPPED", "NO_MEDIA_PRESENT"].includes(s.transport)) throw new Fault(701);
        startTrack(track(uri, a.CurrentURIMetaData ?? ""));
        s.next = null;
        setTransport("STOPPED");
        return {};
      }
      case "SetNextAVTransportURI": {
        const uri = a.NextURI ?? "";
        if (lg && uri.startsWith("https:")) throw new Fault(716);
        s.next = uri ? track(uri, a.NextURIMetaData ?? "") : null;
        return {};
      }
      case "Play": {
        if (!s.track) throw new Fault(701);
        if (s.transport === "PLAYING") return {};
        if (s.transport === "PAUSED_PLAYBACK" && o.lostWhilePaused?.(s.track.uri)) {
          // The end of the lost stream is the end of the track.
          if (!s.next) {
            startTrack(s.track);
            setTransport("STOPPED");
            return {};
          }
          startTrack(s.next);
          s.next = null;
        }
        if (jamNext) {
          jamNext = false;
          jammed = true;
          setTransport("LG_TRANSITIONING");
          return {};
        }
        if (slowStartMs > 0 && s.transport === "STOPPED") {
          setTransport("TRANSITIONING");
          setTimeout(() => s.transport === "TRANSITIONING" && !jammed && setTransport("PLAYING"), slowStartMs);
        } else setTransport("PLAYING");
        return {};
      }
      case "Pause":
        if (s.transport !== "PLAYING") throw new Fault(701);
        setTransport("PAUSED_PLAYBACK");
        return {};
      case "Stop": {
        jammed = false;
        if (!s.track) throw new Fault(701);
        s.positionMs = 0;
        if (stopMs > 0) {
          setTransport("TRANSITIONING");
          setTimeout(() => {
            s.positionMs = 0;
            setTransport("STOPPED");
          }, stopMs);
        } else {
          setTransport("STOPPED");
          s.positionMs = 0;
        }
        return {};
      }
      case "Seek": {
        if (a.Unit === "REL_TIME") {
          const ms = parseHms(a.Target ?? "");
          if (ms === null || !s.track) throw new Fault(711);
          s.positionMs = Math.min(ms, s.track.durationMs);
          posAt = Date.now();
        } else throw new Fault(710);
        schedule();
        notify();
        return {};
      }
      case "GetTransportInfo":
        return { CurrentTransportState: s.transport, CurrentTransportStatus: "OK", CurrentSpeed: 1 };
      case "GetPositionInfo": {
        return {
          Track: s.track ? 1 : 0,
          TrackDuration: hms(s.track?.durationMs ?? 0),
          TrackMetaData: s.track?.meta ?? "",
          TrackURI: s.track?.uri ?? "",
          RelTime: hms(position()),
          AbsTime: "NOT_IMPLEMENTED",
          RelCount: 2147483647,
          AbsCount: 2147483647,
        };
      }
      case "GetMediaInfo":
        return {
          NrTracks: s.track ? 1 : 0,
          MediaDuration: hms(s.track?.durationMs ?? 0),
          CurrentURI: s.track?.uri ?? "",
          CurrentURIMetaData: s.track?.meta ?? "",
          NextURI: s.next?.uri ?? "",
          NextURIMetaData: s.next?.meta ?? "",
        };
      default:
        throw new Fault(401);
    }
  };
  const rc = (action: string, a: Record<string, string>): Record<string, string | number> => {
    // Strict like a real renderer: InstanceID 0, Channel Master, whole numbers 0-100; anything else is 402 Invalid Args.
    if (a.InstanceID !== "0" || a.Channel !== "Master") throw new Fault(402);
    if (action === "SetVolume" && !(/^\d+$/.test(a.DesiredVolume ?? "") && Number(a.DesiredVolume) <= 100))
      throw new Fault(402);
    if (action === "SetMute" && !/^[01]$/.test(a.DesiredMute ?? "")) throw new Fault(402);
    switch (action) {
      case "GetVolume":
        return { CurrentVolume: s.volume };
      case "SetVolume":
        s.volume = Math.max(0, Math.min(100, Number(a.DesiredVolume)));
        return {};
      case "GetMute":
        return { CurrentMute: s.muted ? 1 : 0 };
      case "SetMute":
        s.muted = a.DesiredMute === "1";
        return {};
      default:
        throw new Fault(401);
    }
  };
  const cm = (action: string): Record<string, string | number> => {
    if (action === "GetProtocolInfo") return { Source: "", Sink: SINKS[profile] };
    throw new Fault(401);
  };

  const serviceXml = (svc: Svc) =>
    `<service><serviceType>urn:schemas-upnp-org:service:${svc}:1</serviceType><serviceId>urn:upnp-org:serviceId:${svc}</serviceId>` +
    `<controlURL>${svcPath(svc, "control")}</controlURL><eventSubURL>${svcPath(svc, "event")}</eventSubURL>` +
    `<SCPDURL>/xml/${svc}1.xml</SCPDURL></service>`;
  const services = `<serviceList>${(["AVTransport", "RenderingControl", "ConnectionManager"] as Svc[]).map(serviceXml).join("")}</serviceList>`;
  // A Sonos lists a group volume before the plain one; it is not routed here, so a client that picks it fails.
  const GROUP_RC =
    "<service><serviceType>urn:schemas-upnp-org:service:GroupRenderingControl:1</serviceType><serviceId>urn:upnp-org:serviceId:GroupRenderingControl</serviceId>" +
    "<controlURL>/MediaRenderer/GroupRenderingControl/Control</controlURL><eventSubURL>/MediaRenderer/GroupRenderingControl/Event</eventSubURL><SCPDURL>/xml/GroupRenderingControl1.xml</SCPDURL></service>";
  const icons =
    "<iconList><icon><mimetype>image/png</mimetype><width>48</width><height>48</height><depth>24</depth><url>/img/icon-48.png</url></icon>" +
    "<icon><mimetype>image/png</mimetype><width>120</width><height>120</height><depth>24</depth><url>/img/icon-120.png</url></icon></iconList>";
  const description = () =>
    '<?xml version="1.0" encoding="utf-8"?><root xmlns="urn:schemas-upnp-org:device-1-0"><specVersion><major>1</major><minor>0</minor></specVersion><device>' +
    (sonos
      ? "<deviceType>urn:schemas-upnp-org:device:ZonePlayer:1</deviceType><friendlyName>127.0.0.1 - Sonos Move (fake)</friendlyName>" +
        `<manufacturer>Sonos, Inc.</manufacturer><modelName>Sonos Move</modelName><UDN>uuid:${udn}</UDN>${icons}<deviceList>` +
        `<device><deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType><friendlyName>Fake - Sonos Move Media Renderer</friendlyName><UDN>uuid:${udn}_MR</UDN>${services.replace("<serviceList>", `<serviceList>${GROUP_RC}`)}</device>` +
        "</deviceList>"
      : `<deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType><friendlyName>${lg ? "[LG] webOS TV OLED55C1 (fake)" : "Fake Renderer"}</friendlyName>` +
        `<manufacturer>${lg ? "LG Electronics" : "Catodi"}</manufacturer><modelName>${lg ? "OLED55C1" : "Fake"}</modelName><UDN>uuid:${udn}</UDN>${icons}${services}`) +
    "</device></root>";

  const routes = new Map<string, Svc>();
  const events = new Map<string, Svc>();
  for (const svc of ["AVTransport", "RenderingControl", "ConnectionManager"] as Svc[]) {
    routes.set(svcPath(svc, "control"), svc);
    events.set(svcPath(svc, "event"), svc);
  }

  const handle = async (req: Request): Promise<Response> => {
    const path = new URL(req.url).pathname;
    if (req.method === "GET" && path === descPath)
      return new Response(description(), { headers: { "Content-Type": "text/xml" } });
    const svc = routes.get(path);
    if (req.method === "POST" && svc) {
      const action = /#(\w+)"?$/.exec(req.headers.get("soapaction") ?? "")?.[1] ?? "";
      const body = await req.text();
      const inner = new RegExp(`<u:${action}[^>]*>([\\s\\S]*?)</u:${action}>`).exec(body)?.[1] ?? "";
      const args: Record<string, string> = {};
      for (const m of inner.matchAll(/<(\w+)>([\s\S]*?)<\/\1>|<(\w+)\/>/g))
        args[(m[1] ?? m[3]) as string] = unesc(m[2] ?? "");
      calls.push({ service: svc, action, args });
      try {
        const out =
          svc === "AVTransport" ? avt(action, args) : svc === "RenderingControl" ? rc(action, args) : cm(action);
        const xml = Object.entries(out)
          .map(([k, v]) => `<${k}>${esc(String(v))}</${k}>`)
          .join("");
        return soapReply(
          `<u:${action}Response xmlns:u="urn:schemas-upnp-org:service:${svc}:1">${xml}</u:${action}Response>`,
          200,
        );
      } catch (e) {
        if (!(e instanceof Fault)) throw e;
        return soapReply(
          '<s:Fault><faultcode>s:Client</faultcode><faultstring>UPnPError</faultstring><detail><UPnPError xmlns="urn:schemas-upnp-org:control-1-0">' +
            `<errorCode>${e.code}</errorCode><errorDescription>fake error ${e.code}</errorDescription></UPnPError></detail></s:Fault>`,
          500,
        );
      }
    }
    if (events.get(path) === "AVTransport") {
      const sidIn = req.headers.get("sid");
      if (req.method === "UNSUBSCRIBE") return new Response(null, { status: sidIn && subs.delete(sidIn) ? 200 : 412 });
      if (req.method === "SUBSCRIBE") {
        const timeout = req.headers.get("timeout") ?? "Second-1800";
        if (sidIn)
          return new Response(null, { status: subs.has(sidIn) ? 200 : 412, headers: { SID: sidIn, TIMEOUT: timeout } });
        const callback = /<([^>]+)>/.exec(req.headers.get("callback") ?? "")?.[1];
        if (!callback || req.headers.get("nt") !== "upnp:event") return new Response(null, { status: 412 });
        const sid = `uuid:${crypto.randomUUID()}`;
        subs.set(sid, { callback, seq: 0 });
        setTimeout(notify, 20); // the initial event, after the reply
        return new Response(null, { headers: { SID: sid, TIMEOUT: timeout } });
      }
    }
    return new Response("not found", { status: 404 });
  };
  const soapReply = (inner: string, status: number) =>
    new Response(
      `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body>${inner}</s:Body></s:Envelope>`,
      { status, headers: { "Content-Type": 'text/xml; charset="utf-8"' } },
    );

  let server = Bun.serve({ hostname, port: o.port ?? 0, fetch: handle });
  return {
    profile,
    udn,
    rendererUdn: sonos ? `${udn}_MR` : udn,
    get location() {
      return `http://${o.advertise ?? hostname}:${server.port}${descPath}`;
    },
    calls,
    history,
    state: () => ({ ...s, positionMs: position() }),
    press(action) {
      if (action === "play" && s.track) setTransport("PLAYING");
      if (action === "pause" && s.transport === "PLAYING") setTransport("PAUSED_PLAYBACK");
      if (action === "stop" && s.track) setTransport("STOPPED");
    },
    playForeign(title) {
      s.next = null;
      const meta = `<DIDL-Lite><item id="foreign-1"><dc:title>${esc(title)}</dc:title></item></DIDL-Lite>`;
      startTrack({ uri: "x-foreign://input", meta, title, durationMs: trackMs });
      s.transport = "";
      setTransport("PLAYING");
    },
    jam() {
      jamNext = true;
    },
    async reboot() {
      const old = server.port;
      await server.stop(true);
      reset();
      subs.clear();
      // The LG listens on another port after each boot; the others keep theirs.
      server = Bun.serve({ hostname, port: lg ? 0 : old, fetch: handle });
      if (lg && server.port === old) {
        await server.stop(true);
        server = Bun.serve({ hostname, port: 0, fetch: handle });
      }
    },
    async stop() {
      reset();
      subs.clear();
      await server.stop(true);
    },
  };
}

/**
 * The test stand-in for the native module's GENA listener (`startEvents`): an `EventSink` on 127.0.0.1 that hands
 * every NOTIFY to its listeners.
 */
export function startEventSink(): {
  sink: { callbackUrl: string; listen(onEvent: (sid: string, body: string) => void): () => void };
  received: { sid: string; body: string }[];
  stop(): Promise<void>;
} {
  const listeners = new Set<(sid: string, body: string) => void>();
  const received: { sid: string; body: string }[] = [];
  const token = crypto.randomUUID();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      if (req.method !== "NOTIFY" || new URL(req.url).pathname !== `/upnp/${token}`)
        return new Response(null, { status: 404 });
      const sid = req.headers.get("sid") ?? "";
      const body = await req.text();
      received.push({ sid, body });
      for (const l of listeners) l(sid, body);
      return new Response(null);
    },
  });
  return {
    sink: {
      callbackUrl: `http://127.0.0.1:${server.port}/upnp/${token}`,
      listen(onEvent) {
        listeners.add(onEvent);
        return () => listeners.delete(onEvent);
      },
    },
    received,
    stop: () => server.stop(true),
  };
}

if (import.meta.main) {
  const arg = (name: string) => {
    const i = process.argv.indexOf(`--${name}`);
    return i > 0 ? process.argv[i + 1] : undefined;
  };
  const fake = await startFakeRenderer({
    profile: (arg("profile") as FakeProfile | undefined) ?? "generic",
    port: Number(arg("port") ?? 0),
    hostname: arg("host"),
    trackMs: arg("track-ms") ? Number(arg("track-ms")) : undefined,
  });
  console.log(`fake ${fake.profile} renderer: ${fake.location}`);
  let seen = 0;
  setInterval(() => {
    for (const c of fake.calls.slice(seen)) console.log(`${c.service}#${c.action}`);
    seen = fake.calls.length;
  }, 500);
}
