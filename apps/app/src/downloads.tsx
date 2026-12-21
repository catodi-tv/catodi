// Offline downloads in the app (products/video/downloads/spec.md "The app"): the records on this device, the sheet
// on a title, the runner that brings ready downloads onto the device and the play-state queue sent once online.
// The pure parts are in src/offline.ts; the files go through src/device.ts (native) or src/device.web.ts (OPFS).
import type { Schemas } from "@catodi/client";
import { Button, Check, Choice, Notice, type } from "@catodi/ui-core";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Text } from "react-native";
import { api, authHeaders, call, errorKey, isWeb, serverBase } from "./api.ts";
import { device } from "./device";
import { t } from "./i18n.ts";
import { artUrl, langName } from "./library.ts";
import { Sheet } from "./listparts.tsx";
import {
  broughtIn,
  bytesText,
  clockOffset,
  defaultAudio,
  defaultPreset,
  flushPlays,
  keepsPosition,
  mine,
  ours,
  type Play,
  type Preset,
  playStore,
  queuePlay,
  type Saved,
  startFrom,
  type Who,
  whoOf,
} from "./offline.ts";
import { useScope } from "./query.tsx";
import { useSession } from "./session.tsx";
import type { DownloadLive } from "./title.ts";

export type Download = Schemas["Download"];

const RECORDS = "catodi.downloads";
/** What the person asked for on this device, until the file is here: names for the list while it prepares. */
export type Asked = {
  titleId: string;
  name: string;
  titleName: string;
  poster: string | null;
  preset?: Preset;
  /** Who asked, on which server (missing on records written before W8.6: they count for everyone). */
  server?: string;
  personId?: string;
  profileId?: string;
  /** The person paused it: the runner leaves it until Resume. */
  paused?: boolean;
  /** Why bringing it here failed (an error code); the runner leaves it until Retry. */
  error?: string;
};
type Records = {
  saved: Record<string, Saved>;
  asked: Record<string, Asked>;
  /** Who was in last (missing once signed out): offline without a session, a kids profile still sees only its own. */
  last?: Who;
};

// --- The records on this device, one store every screen reads --------------------------------------------------------

let records: Records = { saved: {}, asked: {} };
/** Not kept: how much of each file came, and the server's state of each download (the runner's last look). */
let live: DownloadLive = { progress: {}, remote: {} };
let snapshot: Records & DownloadLive = { ...records, ...live };
let loaded: Promise<void> | null = null;
const listeners = new Set<() => void>();
// A new snapshot on every change, live parts included: a progress tick that kept the old one rendered nothing, so the
// button sat on its first percentage while a file came (APP-68).
const emit = () => {
  snapshot = { ...records, ...live };
  for (const l of listeners) l();
};
const setLive = (fn: (l: DownloadLive) => DownloadLive) => {
  live = fn(live);
  emit();
};
export const recordStore = {
  get: () => snapshot,
  subscribe(l: () => void) {
    listeners.add(l);
    void load();
    return () => listeners.delete(l);
  },
};
function load() {
  loaded ??= device.kv
    .get(RECORDS)
    .then((raw) => {
      if (raw) records = { saved: {}, asked: {}, ...(JSON.parse(raw) as Partial<Records>) };
      emit();
    })
    .catch(() => {});
  return loaded;
}
async function change(fn: (r: Records) => Records) {
  await load();
  records = fn(records);
  emit();
  await device.kv.set(RECORDS, JSON.stringify(records));
}
export const useRecords = () => useSyncExternalStore(recordStore.subscribe, recordStore.get, recordStore.get);

/** Whose downloads show: the session's profile's; offline without a session everyone's (null), unless a kids profile was in last. */
export function useWho(): Who | null {
  const { me } = useSession();
  const { last } = useRecords();
  return me ? whoOf(me) : last?.kids ? last : null;
}

/** This profile's downloads on this device, newest first (`useWho`). */
export const useMySaved = (): Saved[] => mine(useRecords().saved, serverBase(), useWho());

export async function forget(id: string) {
  stops.get(id)?.abort();
  // The record first: a transfer still ending sees it gone and leaves no files (`bring`).
  await change((r) => {
    const { [id]: _, ...saved } = r.saved;
    const { [id]: __, ...asked } = r.asked;
    return { ...r, saved, asked };
  });
  await device.remove(id);
}

// --- Play state made offline --------------------------------------------------------------------------------------

const plays = playStore(device.kv);

/** Keeps the place on the download and overwrites the item's queued entry; `at` is the server's clock as measured at download time. */
export async function queueOffline(s: Saved, who: Who | null, positionMs: number, watched: boolean) {
  const now = records.saved[s.id] ?? s;
  const position = { ms: Math.round(positionMs), at: Date.now() + s.offsetMs, watched };
  if (!keepsPosition(now, position)) return;
  const p: Play = { positionMs: position.ms, at: position.at, watched, versionId: s.versionId };
  const profileId = s.profileId ?? who?.profileId;
  await plays.edit((q) => queuePlay(q, { server: s.server, personId: s.personId, profileId, itemId: s.itemId }, p));
  await change((r) => {
    const kept = r.saved[s.id];
    return kept ? { ...r, saved: { ...r.saved, [s.id]: { ...kept, position } } } : r;
  });
}

/** Where Play starts a download: by the server's state too when it answers within 2 s (`startFrom`). */
export async function playStart(s: Saved): Promise<number> {
  const state = await Promise.race([
    call(api().GET("/api/v1/me/play-states/{it}", { params: { path: { it: s.itemId } } })).catch(() => null),
    new Promise<null>((r) => setTimeout(r, 2000, null)),
  ]);
  // The record as it is now: a position saved while the server was asked counts.
  return startFrom(records.saved[s.id] ?? s, state);
}

/** Sends the queue of this server and profile, oldest first (video.state keeps the newer write). */
export async function syncPlays(who: Who) {
  await plays.send((q) =>
    flushPlays(q, serverBase(), who, async (it, p) => {
      const r = await api().PUT("/api/v1/me/play-states/{it}", {
        params: { path: { it } },
        body: { positionMs: p.positionMs, versionId: p.versionId, at: new Date(p.at).toISOString() },
      });
      return r.response.status;
    }),
  );
}

// --- Bringing ready downloads onto the device ------------------------------------------------------------------

const busy = new Set<string>();
/** The running transfers' stop handles (pause, cancel). */
const stops = new Map<string, AbortController>();
export const savingProgress = (id: string) => live.progress[id] ?? null;
/** Sets a file's share that came; renders only when the whole percentage moves. */
function setProgress(id: string, share: number | null) {
  const was = live.progress[id];
  if (share !== null && was !== undefined && Math.floor(was * 100) === Math.floor(share * 100)) return;
  setLive((l) => {
    const { [id]: _, ...progress } = l.progress;
    return { ...l, progress: share === null ? progress : { ...progress, [id]: share } };
  });
}
const setAsked = (id: string, patch: Partial<Asked>) =>
  change((r) => {
    const a = r.asked[id];
    return a ? { ...r, asked: { ...r.asked, [id]: { ...a, ...patch } } } : r;
  });

async function get(url: string): Promise<Response> {
  const r = await fetch(artUrl(url, serverBase()), { headers: authHeaders() });
  if (!r.ok) throw new Error(`download.http-${r.status}`);
  return r;
}
const dataUrl = (b: Blob) =>
  new Promise<string>((ok, no) => {
    const fr = new FileReader();
    fr.onload = () => ok(String(fr.result));
    fr.onerror = () => no(fr.error);
    fr.readAsDataURL(b);
  });

/** File, subtitles, both screens and the poster; then the sizes are checked and the server forgets the download. */
async function bring(d: Download, asked: Asked, who: Who) {
  const file = d.file;
  if (!file || busy.has(d.id)) return;
  busy.add(d.id);
  const stop = new AbortController();
  stops.set(d.id, stop);
  setProgress(d.id, 0);
  try {
    const sent = Date.now();
    const head = await api().GET("/api/v1/downloads/{dl}", { params: { path: { dl: d.id } } });
    const offsetMs = clockOffset(head.response.headers.get("date"), sent, Date.now());
    if (stop.signal.aborted) return;
    const base: Saved = {
      id: d.id,
      server: serverBase(),
      personId: who.personId,
      profileId: asked.profileId ?? who.profileId,
      itemId: d.itemId,
      titleId: asked.titleId,
      versionId: d.versionId,
      name: asked.name,
      titleName: asked.titleName,
      overview: null,
      runtimeMs: null,
      container: file.container,
      bytes: file.bytes,
      etag: file.etag,
      audio: d.audio,
      subtitles: d.subtitles.map((s) => ({ lang: s.lang, forced: s.forced })),
      offsetMs,
      state: "downloading",
      have: 0,
      screens: {},
      poster: false,
      savedAt: Date.now(),
    };
    await change((r) => ({ ...r, saved: { ...r.saved, [d.id]: { ...base, ...r.saved[d.id], state: "downloading" } } }));
    const have = await device.fetchFile(d.id, "video", file.url, {
      total: file.bytes,
      etag: file.etag,
      onProgress: (n) => setProgress(d.id, file.bytes ? n / file.bytes : 0),
      signal: stop.signal,
    });
    if (have !== file.bytes) throw new Error("download.size-mismatch");
    for (const [n, s] of d.subtitles.entries())
      await device.writeText(d.id, `sub${n}.vtt`, await (await get(s.url)).text());
    const [title, player] = await Promise.all([
      call(api().GET("/api/v1/screens/title/{ti}", { params: { path: { ti: asked.titleId } } })).catch(() => undefined),
      call(api().GET("/api/v1/screens/player/{it}", { params: { path: { it: d.itemId } } })).catch(() => undefined),
    ]);
    const poster = title?.title.poster?.url ?? asked.poster;
    if (poster) await device.writeText(d.id, "poster", await dataUrl(await (await get(poster)).blob())).catch(() => {});
    await change((r) =>
      broughtIn(r, {
        ...base,
        have,
        overview: title?.title.overview ?? null,
        runtimeMs:
          player?.item.runtimeMs ??
          title?.title.runtimeMs ??
          title?.copies.flatMap((c) => c.versions).find((v) => v.id === d.versionId)?.durationMs ??
          null,
        screens: { title, player },
        poster: !!poster,
        state: "saved",
      }),
    );
    // Saved and checked: the server may forget it (its prepared file goes once nobody holds it).
    await call(api().DELETE("/api/v1/downloads/{dl}", { params: { path: { dl: d.id } } })).catch(() => {});
  } catch (e) {
    // Paused or cancelled: not a failure. Anything else stops here with its reason, until Retry.
    if (!stop.signal.aborted) await setAsked(d.id, { error: e instanceof Error ? e.message : "network" });
  } finally {
    // Cancelled meanwhile: what was written after the cancel goes too.
    if (!records.saved[d.id]) await device.remove(d.id).catch(() => {});
    busy.delete(d.id);
    stops.delete(d.id);
    setProgress(d.id, null);
  }
}

/** Pause: the transfer stops and keeps what came; the server's preparing goes on. */
export async function pauseDownload(id: string) {
  await setAsked(id, { paused: true });
  stops.get(id)?.abort();
}

/** Resume or retry: the runner takes it up again; a download that failed on the server is asked for again. */
export async function resumeDownload(id: string) {
  await setAsked(id, { paused: false, error: undefined });
  if (live.remote[id]?.state !== "failed") return;
  const d = await call(api().GET("/api/v1/downloads/{dl}", { params: { path: { dl: id } } }));
  await call(
    api().POST("/api/v1/downloads", {
      body: {
        items: [d.itemId],
        copyId: d.copyId,
        preset: d.preset,
        audio: d.audio.flatMap((a) => a.lang ?? []).slice(0, 4),
        subtitles: d.subtitles.flatMap((s) => s.lang ?? []).slice(0, 4),
      },
    }),
  );
  setLive((l) => ({ ...l, remote: { ...l.remote, [id]: { state: "queued", progress: null } } }));
}

/** Cancel: the transfer stops, the server forgets it and this device drops what came. */
export async function cancelDownload(id: string) {
  stops.get(id)?.abort();
  await call(api().DELETE("/api/v1/downloads/{dl}", { params: { path: { dl: id } } })).catch(() => {});
  await forget(id);
}

const rememberWho = async (key: string | null) => {
  await load();
  if (JSON.stringify(records.last) !== (key ?? undefined))
    await change((r) => ({ ...r, last: key ? JSON.parse(key) : undefined }));
};

/**
 * Mounted once while someone is signed in: every 5 s while this device waits for downloads, it reads them, brings
 * the ready ones onto the device, and sends the offline play-state queue.
 */
export function DownloadRunner() {
  const { me, status } = useSession();
  const r = useRecords();
  const who = useWho();
  // Only this profile's: another one's may be a title this one may not fetch.
  const waiting = Object.entries(r.asked)
    .filter(([id, a]) => ours(a, serverBase(), who) && r.saved[id]?.state !== "saved" && !a.paused && !a.error)
    .map(([id]) => id);
  // One string per profile, so the effects below start again only when it changes.
  const whoKey = status === "ready" && me ? JSON.stringify(whoOf(me)) : null;
  useEffect(() => {
    if (status === "ready") void rememberWho(whoKey);
  }, [status, whoKey]);
  // Plays made offline go out when the person is in, when the device is online again and every minute until the
  // queue is empty (an entry that failed waits its own backoff, packages/account/outbox.ts).
  useEffect(() => {
    if (!whoKey) return;
    const send = () => void syncPlays(JSON.parse(whoKey)).catch(() => {});
    send();
    globalThis.addEventListener?.("online", send);
    const timer = setInterval(send, 60_000);
    return () => {
      globalThis.removeEventListener?.("online", send);
      clearInterval(timer);
    };
  }, [whoKey]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: restarts when the waiting set changes
  useEffect(() => {
    if (!whoKey || !waiting.length) return;
    const who = JSON.parse(whoKey) as Who;
    let stop = false;
    const tick = async () => {
      const list = await call(api().GET("/api/v1/downloads")).catch(() => null);
      if (!list || stop) return;
      setLive((l) => ({
        ...l,
        remote: Object.fromEntries(list.items.map((d) => [d.id, { state: d.state, progress: d.progress }])),
      }));
      for (const d of list.items) {
        const asked = records.asked[d.id];
        if (asked && waiting.includes(d.id) && !asked.paused && !asked.error && d.state === "ready")
          void bring(d, asked, who);
      }
      // Asked here, not saved, and the server no longer has it (pruned after 7 days, removed elsewhere): failed.
      const there = new Set(list.items.map((d) => d.id));
      for (const id of waiting)
        if (!there.has(id) && !busy.has(id) && records.asked[id]?.personId === who.personId)
          await setAsked(id, { error: "download.not-found" });
    };
    void tick();
    const timer = setInterval(() => !stop && void tick(), 5000);
    return () => {
      stop = true;
      clearInterval(timer);
    };
  }, [whoKey, waiting.join(",")]);
  return null;
}

// --- Asking for a title's download, and the sheet that picks how ------------------------------------------------

export const PRESET_KEYS = {
  original: "dlPresetOriginal",
  lower: "dlPresetLower",
  hd: "dlPresetHd",
  sd: "dlPresetSd",
} as const;

/** A movie (its copy in the picked language) or a season (its episodes on disk), as the title page offers it. */
export type DownloadOffer = {
  titleId: string;
  titleName: string;
  poster: string | null;
  items: { id: string; name: string }[];
  copyId?: string;
  copyLang: string | null;
  originalLang: string | null;
  audioLangs: string[];
};

/** Whether this person may download (the download flag; admins always). */
export const mayDownload = (me: ReturnType<typeof useSession>["me"]) =>
  !!me && (me.role === "admin" || me.flags.download);

/** Asks the server for the offer's downloads and records them on this device, so the runner brings them here. */
export async function askDownload(
  p: DownloadOffer,
  who: Who,
  pick: { preset: Preset; audio: string[]; subtitles: string[] },
) {
  const r = await call(
    api().POST("/api/v1/downloads", {
      body: {
        items: p.items.map((i) => i.id),
        ...(p.copyId && p.items.length === 1 ? { copyId: p.copyId } : {}),
        preset: pick.preset,
        audio: pick.audio.length ? pick.audio : p.audioLangs.slice(0, 1),
        subtitles: pick.subtitles,
      },
    }),
  );
  await change((rec) => ({
    ...rec,
    asked: {
      ...rec.asked,
      ...Object.fromEntries(
        r.items.map((d) => [
          d.id,
          {
            titleId: p.titleId,
            titleName: p.titleName,
            name: p.items.find((i) => i.id === d.itemId)?.name ?? p.titleName,
            poster: p.poster,
            preset: pick.preset,
            server: serverBase(),
            personId: who.personId,
            profileId: who.profileId,
          },
        ]),
      ),
    },
  }));
  setLive((l) => ({
    ...l,
    remote: {
      ...l.remote,
      ...Object.fromEntries(r.items.map((d) => [d.id, { state: d.state, progress: d.progress }])),
    },
  }));
}

/**
 * The quality choice the Download button opens: the presets the server offers for these files (Original, Original
 * at a lower bitrate, HD, SD; what makes no sense for them is left out), each with its estimated size, then the
 * sound languages (one on the web, which cannot switch sound tracks) and subtitles.
 */
export function DownloadSheet({ offer: p, onClose }: { offer: DownloadOffer; onClose: () => void }) {
  const { me } = useSession();
  const scope = useScope();
  const options = useQuery({
    queryKey: [...scope, "download-options", p.items.map((i) => i.id).join(","), p.copyId ?? ""],
    queryFn: () =>
      call(
        api().GET("/api/v1/downloads/options", {
          params: {
            query: {
              items: p.items.map((i) => i.id).join(","),
              ...(p.copyId && p.items.length === 1 ? { copyId: p.copyId } : {}),
            },
          },
        }),
      ),
  });
  const offered = options.data?.options ?? [];
  // The server's text subtitles of these files: the title's language rows named languages the files lack (AND-7).
  const subtitleLangs = options.data?.subtitles ?? [];
  const [picked, setPreset] = useState<Preset | null>(null);
  const preset = picked ?? defaultPreset(offered.map((o) => o.preset));
  const [audio, setAudio] = useState<string[]>(() => defaultAudio(p.copyLang, p.originalLang, isWeb));
  const [subs, setSubs] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const toggle = (list: string[], l: string, on: boolean) => (on ? [...list, l] : list.filter((x) => x !== l));
  const send = async () => {
    if (!preset || !me) return;
    setSending(true);
    setError(null);
    try {
      await askDownload(p, whoOf(me), { preset, audio, subtitles: subs });
      onClose();
    } catch (e) {
      setError(t(errorKey(e)));
    } finally {
      setSending(false);
    }
  };
  return (
    <Sheet title={t("dlTitle")} onClose={onClose}>
      {preset ? (
        <Choice<Preset>
          label={t("dlPreset")}
          value={preset}
          onChange={setPreset}
          options={offered.map((o) => ({
            value: o.preset,
            label: o.bytes
              ? `${t(PRESET_KEYS[o.preset])} · ${t("dlAbout", { size: bytesText(o.bytes) })}`
              : t(PRESET_KEYS[o.preset]),
          }))}
        />
      ) : null}
      {preset && preset !== "original" ? (
        isWeb ? (
          <Choice<string>
            label={t("dlAudio")}
            value={audio[0] ?? ""}
            onChange={(l) => setAudio([l])}
            options={p.audioLangs.map((l) => ({ value: l, label: langName(l) }))}
          />
        ) : (
          <>
            <Text style={type.meta}>{t("dlAudio")}</Text>
            {p.audioLangs.map((l) => (
              <Check
                key={l}
                label={langName(l)}
                checked={audio.includes(l)}
                onChange={(on) => setAudio(toggle(audio, l, on))}
              />
            ))}
          </>
        )
      ) : null}
      {subtitleLangs.length ? <Text style={type.meta}>{t("dlSubtitles")}</Text> : null}
      {subtitleLangs.map((l) => (
        <Check key={l} label={langName(l)} checked={subs.includes(l)} onChange={(on) => setSubs(toggle(subs, l, on))} />
      ))}
      <Button
        label={t("dlStart")}
        icon="down"
        onPress={send}
        primary
        large
        disabled={sending || !preset || (preset !== "original" && !audio.length)}
      />
      <Notice text={error ?? (options.error ? t(errorKey(options.error)) : null)} danger />
    </Sheet>
  );
}
