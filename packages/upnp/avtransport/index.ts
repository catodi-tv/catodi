// AVTransport control of one renderer: load, gapless next, transport, state reads, live state (GENA events, polling
// as the fallback). Standard AVTransport only, no brand queue (plan §3). Device quirks come from the profile (W5.4); the LG ones are measured in
// spikes/cast (Stop and wait for STOPPED before a new URI, 20 s+ first Play, stuck LG_TRANSITIONING → 701 until a
// Stop, HTTPS refused with 716 → relay).

import { didl, readDidl } from "../didl";
import { findService } from "../discovery";
import { subscribe, unsubscribe } from "../events";
import type {
  CreateRenderer,
  DeviceDescription,
  Renderer,
  RendererOptions,
  RendererState,
  ServiceInfo,
  Timers,
  TrackMeta,
  TransportState,
} from "../index";
import { globalTimers, UpnpError } from "../index";
import { formatTime, parseTime, type SoapArgs, soap } from "../soap";

/** Poll step while waiting for a device to settle. */
const STEP_MS = 250;
/** How long Stop may take to reach STOPPED. */
const STOP_WAIT_MS = 5000;
/** Kept URL → item id pairs (a queue's worth; oldest dropped first). */
const KNOWN_MAX = 1000;
/** With events on, a slow backup read every `pollMs` × this (14 s by default) catches NOTIFYs that stopped arriving. */
const BACKUP_FACTOR = 7;

export function mapTransport(state: string | undefined, status?: string): TransportState {
  if (status === "ERROR_OCCURRED") return "error";
  switch (state) {
    case "PLAYING":
      return "playing";
    case "PAUSED_PLAYBACK":
    case "PAUSED_RECORDING":
      return "paused";
    case "STOPPED":
      return "stopped";
    case "NO_MEDIA_PRESENT":
      return "noMedia";
    default:
      // TRANSITIONING, and a vendor's own spelling of it ("<VENDOR>_TRANSITIONING").
      return state?.endsWith("TRANSITIONING") ? "transitioning" : "error";
  }
}

export const createRenderer: CreateRenderer = (description, opts) => new UpnpRenderer(description, opts);

class UpnpRenderer implements Renderer {
  private readonly av: ServiceInfo;
  /** Stream URL (ours or the relay's) → queue item id, so a state read can name the item even when the device rewrote the DIDL. */
  private readonly known = new Map<string, string>();
  private readonly ids = new Set<string>();
  /** The relay URL handed out as "next" (gapless), until the device moves on to it and it becomes "current". */
  private relayNext: { https: string; url: string } | null = null;

  constructor(
    readonly description: DeviceDescription,
    private readonly opts: RendererOptions,
  ) {
    const av = findService(description, "AVTransport");
    if (!av) throw new UpnpError("bad_reply", "no AVTransport service");
    this.av = av;
  }

  get profile() {
    return this.opts.profile;
  }
  private get quirks() {
    return this.opts.profile.quirks;
  }
  private get timers(): Timers {
    return this.opts.timers ?? globalTimers;
  }
  private sleep(ms: number) {
    return new Promise<void>((r) => this.timers.setTimeout(r, ms));
  }

  private call(action: string, args: SoapArgs = {}, timeoutMs?: number) {
    return soap(this.opts.fetch, this.av, action, { InstanceID: 0, ...args }, { timeoutMs, timers: this.opts.timers });
  }

  private remember(url: string, itemId: string) {
    this.known.delete(url);
    this.known.set(url, itemId);
    this.ids.add(itemId);
    if (this.known.size > KNOWN_MAX) {
      const [oldUrl, oldId] = this.known.entries().next().value as [string, string];
      this.known.delete(oldUrl);
      if (![...this.known.values()].includes(oldId)) this.ids.delete(oldId);
    }
  }

  /** The URL the device gets: through the phone relay when it refuses HTTPS. */
  private async streamUrl(meta: TrackMeta, slot: "current" | "next"): Promise<string> {
    let url = meta.url;
    if (this.quirks.refusesHttps && url.startsWith("https:")) {
      url = await this.wrap(url, slot);
      this.relayNext = slot === "next" ? { https: meta.url, url } : null;
    }
    this.remember(url, meta.itemId);
    return url;
  }

  private wrap(https: string, slot: "current" | "next"): Promise<string> {
    if (!this.opts.relay) throw new UpnpError("upnp_716", "device refuses HTTPS and no relay is available");
    return this.opts.relay.wrap(https, {
      deviceId: this.description.udn,
      deviceIp: new URL(this.description.location).hostname,
      slot,
    });
  }

  /**
   * The device moved on to the relayed next track (gapless): make it the relay's "current", so the next setNext does
   * not evict the URL that now plays. Kept for a retry when the relay fails.
   */
  private async promote(playingUri: string): Promise<void> {
    const next = this.relayNext;
    if (!next || playingUri !== next.url) return;
    await this.wrap(next.https, "current");
    if (this.relayNext === next) this.relayNext = null;
  }

  private metadata(meta: TrackMeta, url: string) {
    return didl({ ...meta, url }, { dlnaFlags: this.quirks.dlnaFlags ?? undefined });
  }

  private async transportState(): Promise<string> {
    return (await this.call("GetTransportInfo")).CurrentTransportState ?? "";
  }

  /** Stop, then wait until the device says STOPPED (or has no media). */
  private async stopAndWait(): Promise<void> {
    const deadline = Date.now() + STOP_WAIT_MS;
    for (let i = 0; Date.now() < deadline; i++) {
      // Re-send Stop every second: a stuck LG ignores the first one now and then.
      if (i % 4 === 0) await this.call("Stop").catch(() => {});
      const s = await this.transportState();
      if (s === "STOPPED" || s === "NO_MEDIA_PRESENT") return;
      await this.sleep(STEP_MS);
    }
    throw new UpnpError("timeout", "device did not stop");
  }

  /**
   * Runs `fn`; on 701 while the device is transitioning (the profile allows recovery) waits up to
   * `stuckTransitioningMs` for it to settle, and only if it stays stuck (the LG) Stops, waits and runs `fn` once more.
   * A 701 in any other state is a plain refusal and is rethrown. Only load and play use this: a Stop there costs
   * nothing, while for pause, seek or setNext it would stop the music the person is listening to.
   */
  private async recovering<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      const { stuckTransitioningMs } = this.quirks;
      if (!(e instanceof UpnpError) || e.code !== "upnp_701" || stuckTransitioningMs <= 0) throw e;
      const deadline = Date.now() + stuckTransitioningMs;
      for (let first = true; ; first = false) {
        if (mapTransport(await this.transportState()) !== "transitioning") {
          if (first) throw e;
          return fn(); // it settled by itself: no Stop needed
        }
        if (Date.now() >= deadline) break;
        await this.sleep(STEP_MS);
      }
      await this.stopAndWait();
      return fn();
    }
  }

  /**
   * Play and wait for PLAYING. Transitioning longer than `stuckTransitioningMs` runs `restart` once (Stop, load
   * again, Play); past `firstPlayTimeoutMs` it fails with "timeout".
   */
  private async playAndWait(restart: () => Promise<void>): Promise<void> {
    const { firstPlayTimeoutMs, stuckTransitioningMs } = this.quirks;
    const deadline = Date.now() + firstPlayTimeoutMs;
    let retried = false;
    await this.recovering(() => this.call("Play", { Speed: 1 }, firstPlayTimeoutMs));
    let since = Date.now();
    while (Date.now() < deadline) {
      const info = await this.call("GetTransportInfo");
      const state = mapTransport(info.CurrentTransportState, info.CurrentTransportStatus);
      if (state === "playing") return;
      if (state === "error") throw new UpnpError("upnp_716", "the device could not play the stream");
      if (state !== "transitioning") since = Date.now();
      else if (!retried && stuckTransitioningMs > 0 && Date.now() - since >= stuckTransitioningMs) {
        retried = true;
        await this.stopAndWait();
        await restart();
        await this.call("Play", { Speed: 1 }, firstPlayTimeoutMs);
        since = Date.now();
      }
      await this.sleep(STEP_MS);
    }
    throw new UpnpError("timeout", "the device did not start playing");
  }

  async load(meta: TrackMeta, o: { play?: boolean; positionMs?: number } = {}): Promise<void> {
    const url = await this.streamUrl(meta, "current");
    const set = () =>
      this.call("SetAVTransportURI", { CurrentURI: url, CurrentURIMetaData: this.metadata(meta, url) }).then(() => {});
    if (this.quirks.stopBeforeLoad) await this.stopAndWait();
    await this.recovering(set);
    if (!o.play) return;
    await this.playAndWait(set);
    if (o.positionMs) await this.seek(o.positionMs);
  }

  async setNext(meta: TrackMeta | null): Promise<void> {
    if (!this.profile.capabilities.gapless) return;
    if (!meta) {
      await this.call("SetNextAVTransportURI", { NextURI: "", NextURIMetaData: "" });
      return;
    }
    if (this.relayNext) await this.promote((await this.call("GetPositionInfo")).TrackURI ?? "");
    const url = await this.streamUrl(meta, "next");
    await this.call("SetNextAVTransportURI", { NextURI: url, NextURIMetaData: this.metadata(meta, url) });
  }

  async play() {
    await this.recovering(() => this.call("Play", { Speed: 1 }));
  }
  async pause() {
    await this.call("Pause");
  }
  async stop() {
    await this.call("Stop");
  }
  async seek(positionMs: number) {
    await this.call("Seek", { Unit: "REL_TIME", Target: formatTime(positionMs) });
  }

  adopt(itemIds: Iterable<string>) {
    for (const id of itemIds) this.ids.add(id);
  }

  async read(): Promise<RendererState> {
    const at = Date.now();
    const [info, pos] = await Promise.all([this.call("GetTransportInfo"), this.call("GetPositionInfo")]);
    const meta = readDidl(pos.TrackMetaData ?? "");
    const uri = pos.TrackURI ?? "";
    await this.promote(uri).catch(() => {});
    const itemId = this.known.get(uri) ?? (meta.itemId && this.ids.has(meta.itemId) ? meta.itemId : null);
    return {
      transport: mapTransport(info.CurrentTransportState, info.CurrentTransportStatus),
      itemId,
      foreignTitle: itemId || !uri ? null : (meta.title ?? null),
      uri,
      positionMs: parseTime(pos.RelTime) ?? 0,
      durationMs: parseTime(pos.TrackDuration) || null,
      at,
    };
  }

  watch(onState: (s: RendererState) => void, onError: (e: UpnpError) => void): () => void {
    let stopped = false;
    const { setTimeout, clearTimeout } = this.timers;
    let pollTimer: unknown;
    let renewTimer: unknown;
    let unlisten: (() => void) | undefined;
    let sid: string | null = null;
    let backupTimer: unknown;
    let reading = false;
    let again = false;
    /** Transport and item of the last state handed out, and when the last NOTIFY came. */
    let last = "";
    let lastEventAt = 0;
    const { events, fetch, pollMs = 2000 } = this.opts;
    const eventUrl = this.av.eventSubUrl;

    const emit = async () => {
      if (reading) {
        again = true;
        return;
      }
      reading = true;
      try {
        do {
          again = false;
          const s = await this.read();
          if (stopped) break;
          last = `${s.transport}|${s.itemId}`;
          onState(s);
        } while (again && !stopped);
      } catch (e) {
        if (!stopped) onError(e instanceof UpnpError ? e : new UpnpError("unreachable"));
      } finally {
        reading = false;
      }
    };
    const poll = () => {
      if (stopped) return;
      void emit().finally(() => {
        if (!stopped) pollTimer = setTimeout(poll, pollMs);
      });
    };
    const fallBack = () => {
      unlisten?.();
      unlisten = undefined;
      clearTimeout(renewTimer);
      clearTimeout(backupTimer);
      if (sid && events) void unsubscribe(fetch, eventUrl, sid).catch(() => {});
      sid = null;
      if (!stopped && pollTimer === undefined) poll();
    };
    // A renderer accepts any CALLBACK and renews happily even when its NOTIFYs never reach the phone (a new IP, a
    // blocked port): a slow backup read that finds a change no NOTIFY announced switches to polling.
    const backup = () => {
      backupTimer = setTimeout(async () => {
        if (stopped || !sid) return;
        const before = last;
        await emit();
        if (stopped || !sid) return;
        if (last !== before && Date.now() - lastEventAt > pollMs) fallBack();
        else backup();
      }, pollMs * BACKUP_FACTOR);
    };
    const renewIn = (timeoutS: number) => {
      renewTimer = setTimeout(
        async () => {
          if (stopped || !sid || !events) return;
          try {
            const sub = await subscribe(fetch, eventUrl, { callbackUrl: events.callbackUrl, sid }).catch(() =>
              // 412: the device forgot us (it rebooted); subscribe afresh.
              subscribe(fetch, eventUrl, { callbackUrl: events.callbackUrl }),
            );
            if (stopped) {
              void unsubscribe(fetch, eventUrl, sub.sid).catch(() => {});
              return;
            }
            sid = sub.sid;
            renewIn(sub.timeoutS);
            void emit();
          } catch {
            if (!stopped) fallBack();
          }
        },
        (timeoutS / 2) * 1000,
      );
    };

    if (events && eventUrl) {
      unlisten = events.listen((eventSid, _body) => {
        if (stopped || eventSid !== sid) return;
        lastEventAt = Date.now();
        void emit();
      });
      subscribe(fetch, eventUrl, { callbackUrl: events.callbackUrl })
        .then((sub) => {
          if (stopped) {
            void unsubscribe(fetch, eventUrl, sub.sid).catch(() => {});
            return;
          }
          sid = sub.sid;
          renewIn(sub.timeoutS);
          backup();
          // The initial NOTIFY may have come before we knew the sid: read once now.
          void emit();
        })
        .catch(fallBack);
    } else poll();

    return () => {
      stopped = true;
      clearTimeout(pollTimer);
      clearTimeout(renewTimer);
      clearTimeout(backupTimer);
      unlisten?.();
      if (sid) void unsubscribe(fetch, eventUrl, sid).catch(() => {});
    };
  }
}
