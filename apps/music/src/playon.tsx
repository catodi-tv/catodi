// "Wiedergabe auf" (player v1 spec, mobile-rooms; boards PlayOnDesk, PhoneRooms): the output pill opens the Rooms &
// Volume sheet, a bottom sheet on the phone and a popover on desktop. On top, where it plays now: the speaker with its
// live volume and "Auf diesem Handy fortsetzen". Then the person's devices that are here (one tap hands over) and the
// household's speakers ("Weitere Räume"): a tap casts and the row says "Verbinde…" until it settles; a room where
// someone else plays has an "Anhängen" pill (their queue, through the server). Casting (UPnP control) is the phone
// app's job: a speaker is selectable when this device found it on its own network (lan.ts, the phone's SSDP search on
// opening); a browser never does, so there the speakers are shown only, with a note saying so.
// On iPhone and iPad casting is AirPlay only (D33): the sheet keeps the person's devices and one AirPlay row that opens
// the system picker (no UPnP speakers, no search); the pill is the only way in.

import { useEvents } from "@catodi/account-ui/events";
import {
  Button,
  color,
  Focusable,
  Icon,
  type MenuAt,
  type PressState,
  radius,
  space,
  stateFill,
  type,
} from "@catodi/ui-core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { requireNativeView, requireOptionalNativeModule } from "expo";
import { type ComponentRef, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Dimensions,
  Platform,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type ViewStyle,
} from "react-native";
import { errorKey, isWeb, music } from "./api.ts";
import { menuUp, roomState, switching, takeBackKey } from "./bar.ts";
import { t, when } from "./i18n.ts";
import { lan } from "./lan.ts";
import { findHere } from "./lan-native.ts";
import { usePlayer } from "./player.tsx";
import {
  askOutcome,
  deviceIcon,
  deviceSub,
  type Renderer,
  type RoomPresence,
  roomLine,
  type TakeOver,
  targets,
  thisDeviceKey,
  toAdd,
} from "./rooms.ts";
import { Sheet, VolumeSlider } from "./sheet.tsx";
import { useToast } from "./shell.tsx";

/** iPhone and iPad cast with AirPlay only (D33): the sheet lists no UPnP speakers. */
const airPlayOnly = Platform.OS === "ios";

/** "This phone", "This tablet" or "This browser" (Android has no tablet flag: a tablet's short side is 600+). */
function useTablet() {
  const { width, height } = useWindowDimensions();
  return Math.min(width, height) >= 600;
}

/**
 * The system AirPlay picker (modules/catodi-airplay, AVRoutePickerView): iPhone and iPad builds that have the module.
 * It routes the app's audio session, so expo-audio plays on through AirPlay, lock screen controls included.
 */
const NativeAirPlay =
  Platform.OS === "ios" && !Platform.isTV && requireOptionalNativeModule("CatodiAirPlay")
    ? requireNativeView<{
        tint: string;
        activeTint: string;
        accessibilityLabel?: string;
        accessibilityElementsHidden?: boolean;
        style: ViewStyle;
      }>("CatodiAirPlay", "CatodiAirPlayView")
    : null;

/** The output pill (`out`): where it plays, the room's name in amber; opens the Rooms sheet. */
export function PlayOnChip({
  style,
  compact = false,
  bar = false,
}: {
  style?: ViewStyle;
  compact?: boolean;
  /** In the player bar: the popover opens above the bar's top edge, not the pill's (play-on-desk). */
  bar?: boolean;
}) {
  const p = usePlayer();
  const thisDevice = t(thisDeviceKey(Platform.OS, useTablet()));
  const ref = useRef<ComponentRef<typeof View>>(null);
  const [at, setAt] = useState<MenuAt | null>(null);
  const room = p.casting?.name ?? null;
  const other =
    p.activeDeviceId && p.activeDeviceId !== p.deviceId ? p.devices.find((d) => d.id === p.activeDeviceId) : null;
  const away = !!(room || other);
  const chip = (
    <View ref={ref} collapsable={false}>
      <Focusable
        accessibilityRole="button"
        aria-haspopup="dialog"
        aria-label={away ? t("musicPlaysOnLabel", { name: room ?? other?.name ?? "" }) : t("musicThisDeviceLabel")}
        onPress={() =>
          ref.current?.measureInWindow((x, y, w, h) =>
            setAt({ x: x + w, y: y + h + 4, up: menuUp(y, h, bar, Dimensions.get("window").width), from: "button" }),
          )
        }
        style={(s: PressState) => [
          styles.out,
          compact && styles.outCompact,
          away && styles.outAway,
          { backgroundColor: stateFill(color.ink3, color.cream, s) },
          style,
        ]}
      >
        <Icon
          name={room ? "cast" : deviceIcon(other ? other.platform : Platform.OS)}
          size={16}
          tint={away ? color.amber : color.cream}
        />
        {compact ? null : (
          <Text style={[type.caption, styles.outText, { color: away ? color.amber : color.cream }]} numberOfLines={1}>
            {room ?? other?.name ?? thisDevice}
          </Text>
        )}
      </Focusable>
    </View>
  );
  return (
    <>
      {chip}
      <Rooms at={at} onClose={() => setAt(null)} />
    </>
  );
}

/**
 * The speaker's own volume, live while dragged. `casting.volume` is cast-remote.ts's wrapper on every platform: one
 * `set` in flight, only the newest waiting value next (and Android's volume panel in step). The slider snaps to what
 * the speaker reports for the newest value only, so it never jumps back mid-drag; a change from elsewhere (the
 * hardware keys, the system panel) moves it too, except while the finger is down.
 */
function SpeakerVolume() {
  const p = usePlayer();
  const v = p.casting?.volume ?? null;
  const [value, setValue] = useState<number | null>(null);
  const held = useRef(false);
  useEffect(() => {
    setValue(null);
    v?.read()
      .then((r) => setValue(r.volume))
      .catch(() => {});
    return v?.onLevel((r) => {
      if (!held.current) setValue(r.volume);
    });
  }, [v]);
  const newest = useRef<Promise<unknown> | null>(null);
  if (!v || value === null) return null;
  return (
    <View style={styles.volRow}>
      <Icon name="sound" size={16} tint={color.sand} />
      <VolumeSlider
        label={t("musicSpeakerVolume")}
        value={value}
        onHold={(down) => {
          held.current = down;
        }}
        onChange={(x) => {
          setValue(x);
          const sent = v.set(x);
          newest.current = sent;
          sent.then((r) => newest.current === sent && setValue(r.volume)).catch(() => {});
        }}
      />
      <Text style={styles.pct}>{`${value} %`}</Text>
    </View>
  );
}

function Rooms({ at, onClose }: { at: MenuAt | null; onClose: () => void }) {
  return (
    <Sheet
      label={t("musicPlayOn")}
      at={at}
      onClose={onClose}
      head={
        <View style={styles.head}>
          <Text role="heading" aria-level={2} style={[type.t3, styles.grow]}>
            {t("musicPlayOn")}
          </Text>
          <Button label={t("close")} icon="close" iconOnly variant="ghost" onPress={onClose} />
        </View>
      }
    >
      {at ? <RoomsBody /> : null}
    </Sheet>
  );
}

function RoomsBody() {
  const toast = useToast();
  const p = usePlayer();
  // Rooms are per profile, like the queue: a kids profile on the same person is someone else here.
  const profileId = p.profileId ?? "";
  const tablet = useTablet();
  const thisDevice = t(thisDeviceKey(Platform.OS, tablet));
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const mark = useMemo(() => switching(setBusy), []);
  const renderers = useQuery({
    queryKey: ["renderers"],
    queryFn: () => music<{ items: Renderer[] }>("GET", "/api/v1/music/renderers"),
  });
  // On a phone, opening the sheet looks for speakers on its network; the list shows at once and refreshes after.
  useEffect(() => {
    void findHere()
      .then((searched) => {
        if (searched) void qc.invalidateQueries({ queryKey: ["renderers"] });
      })
      .catch(() => {});
  }, [qc]);
  const rooms = useQuery({
    queryKey: ["rooms"],
    queryFn: () => music<{ items: RoomPresence[] }>("GET", "/api/v1/music/rooms"),
  });
  useEvents(["music-rooms.changed"], () => qc.invalidateQueries({ queryKey: ["rooms"] }));
  /** Someone else's music there: ask first and wait for the answer (the server counts silence as yes). */
  const cast = async (r: Renderer, choice: "replace" | "addToQueue" = "replace") => {
    try {
      const q = await music<TakeOver | undefined>("POST", "/api/v1/music/take-overs", {
        rendererId: r.id,
        choice,
        trackIds:
          choice === "addToQueue"
            ? toAdd(
                p.queue.items.map((i) => i.track.id),
                p.queue.at,
              )
            : [],
      });
      if (q) {
        toast(t("musicAskingFor", { name: q.to.name }));
        let outcome = askOutcome([q], q.id, Date.now());
        while (outcome === "waiting") {
          await new Promise((done) => setTimeout(done, 1500));
          const mine = await music<{ items: TakeOver[] }>("GET", "/api/v1/music/take-overs");
          outcome = askOutcome(mine.items, q.id, Date.now());
        }
        if (outcome === "refused") return toast(t("musicTakeOverRefused", { name: q.to.name }));
        // Added to their queue: their phone adds the songs, ours keeps playing.
        if (choice === "addToQueue") return toast(t("musicAddedToTheirQueue", { name: q.to.name }));
      }
      if (!(await p.castTo(r.id))) toast(t("musicCastFailed"), true);
    } catch (e) {
      // A server that does not answer (MUSIC-29): said in the sheet (sheet.tsx shows toasts over it), nothing switched.
      toast(t(errorKey(e)), true);
    }
  };
  const list = targets(p.devices, p.deviceId, p.activeDeviceId, !!p.casting);
  const here = new Map((rooms.data?.items ?? []).map((r) => [r.rendererId, r]));
  const speakers = renderers.data?.items ?? [];
  const current = p.casting ? speakers.find((r) => r.id === p.casting?.id) : undefined;
  const others = airPlayOnly ? [] : speakers.filter((r) => r.id !== p.casting?.id);
  return (
    <>
      {p.casting ? (
        <View style={styles.now}>
          <View style={styles.row}>
            <Icon name="cast" tint={color.amber} />
            <View style={styles.grow}>
              <Text style={[type.label, { color: color.amber }]} numberOfLines={1}>
                {current?.room ?? p.casting.name}
              </Text>
              <Text style={type.meta}>{t("musicIsPlaying")}</Text>
            </View>
          </View>
          <SpeakerVolume />
          <Focusable
            accessibilityRole="button"
            onPress={() => void mark("here", () => p.takeBack())}
            style={(s: PressState) => [styles.takeBack, { backgroundColor: stateFill(color.ink2, color.cream, s) }]}
          >
            {busy === "here" ? (
              <ActivityIndicator size="small" color={color.amber} />
            ) : (
              <Icon name="device" size={16} />
            )}
            <Text style={[type.caption, styles.bold]} numberOfLines={1}>
              {t(takeBackKey(Platform.OS, tablet))}
            </Text>
          </Focusable>
        </View>
      ) : null}
      <Text style={styles.over}>{t("musicYourDevices")}</Text>
      {list.map((d) => {
        // Two devices of one name (MUS-13): the line adds when each signed in.
        const sub = `${t(deviceSub(d, p.playing))}${d.twin && d.signedInAt ? ` · ${t("musicSignedInWhen", { when: when(d.signedInAt) })}` : ""}`;
        return (
          <Focusable
            key={d.id}
            role="radio"
            aria-checked={d.active}
            aria-label={`${d.mine ? thisDevice : d.name}, ${sub}`}
            onPress={() => (p.casting && d.mine ? void mark("here", () => p.takeBack()) : p.playOn(d.id))}
            style={(s: PressState) => [
              styles.room,
              { backgroundColor: stateFill(d.active ? color.glowFill : color.ink1, color.cream, s) },
            ]}
          >
            <Icon name={deviceIcon(d.platform)} size={16} tint={d.active ? color.amber : color.sand} />
            <View style={styles.grow}>
              <Text style={type.label} numberOfLines={1}>
                {d.mine ? thisDevice : d.name}
              </Text>
              <Text style={type.meta}>{sub}</Text>
            </View>
            {d.active ? <Icon name="check" size={16} tint={color.amber} /> : null}
          </Focusable>
        );
      })}
      {others.length ? <Text style={styles.over}>{t(p.casting ? "musicOtherRooms" : "musicRooms")}</Text> : null}
      {others.map((r) => {
        const presence = here.get(r.id);
        const state = roomState(r, presence, {
          profileId,
          castingId: p.casting?.id ?? null,
          switching: busy,
          reachableHere: !!lan.get(r.id),
          playing: !!p.current,
        });
        const line = roomLine(r, presence, profileId);
        const tap = state === "free" || (state === "theirs" && !!lan.get(r.id));
        return (
          <View key={r.id} style={[styles.room, { backgroundColor: color.ink1 }, state === "shown" && styles.dim]}>
            <Focusable
              accessibilityRole="button"
              aria-disabled={!tap}
              onPress={() => (tap ? void mark(r.id, () => cast(r)) : undefined)}
              style={styles.roomTap}
            >
              {state === "connecting" ? (
                <ActivityIndicator size="small" color={color.amber} />
              ) : (
                <Icon name="cast" size={16} tint={color.sand} />
              )}
              <View style={styles.grow}>
                <Text style={type.label} numberOfLines={1}>
                  {r.room ?? r.name}
                </Text>
                <Text style={[type.meta, state === "connecting" && { color: color.amber }]} numberOfLines={1}>
                  {state === "connecting" ? t("musicConnecting") : t(line.key, line.vars)}
                </Text>
              </View>
            </Focusable>
            {state === "theirs" ? (
              <Focusable
                accessibilityRole="button"
                aria-label={t("musicAddToTheirQueue", { name: presence?.startedBy.name ?? "" })}
                onPress={() => void cast(r, "addToQueue")}
                style={(s: PressState) => [styles.join, { backgroundColor: stateFill(color.ink3, color.cream, s) }]}
              >
                <Text style={[type.caption, styles.bold]} numberOfLines={1}>
                  {t("musicJoin")}
                </Text>
              </Focusable>
            ) : null}
          </View>
        );
      })}
      <AirPlayRow />
      {/* Which speakers appear, and why none may (MUS-18): casting runs on the device (D29). */}
      {airPlayOnly ? null : (
        <Text style={[type.meta, styles.note]}>{t(isWeb ? "musicRoomsCastNote" : "musicRoomsFoundHere")}</Text>
      )}
    </>
  );
}

/**
 * The AirPlay row (iPhone, iPad): an invisible route picker covers the whole row, so a tap anywhere opens the system
 * picker (on its own button directly, elsewhere the module passes the tap on to that button). The label and a visible
 * picker glyph (amber while AirPlay is on) sit on top and let touches through.
 */
function AirPlayRow() {
  if (!NativeAirPlay) return null;
  return (
    <View style={[styles.room, { backgroundColor: color.ink1 }]}>
      <NativeAirPlay
        accessibilityLabel={t("playerAirPlay")}
        tint="#00000000"
        activeTint="#00000000"
        style={StyleSheet.absoluteFill}
      />
      <View pointerEvents="none" style={styles.roomTap}>
        <View style={styles.airplayGlyph}>
          <NativeAirPlay
            accessibilityElementsHidden
            tint={color.sand}
            activeTint={color.amber}
            style={StyleSheet.absoluteFill}
          />
        </View>
        <View style={styles.grow}>
          <Text style={type.label} numberOfLines={1}>
            {t("playerAirPlay")}
          </Text>
          <Text style={type.meta} numberOfLines={1}>
            {t("musicAirPlaySub")}
          </Text>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  grow: { flex: 1, minWidth: 0 },
  out: {
    minHeight: 44,
    maxWidth: 220,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
    borderRadius: 9999,
    boxShadow: `inset 0 0 0 1.5px ${color.line}`,
  },
  outCompact: { width: 44, paddingHorizontal: 0, justifyContent: "center" },
  outAway: { boxShadow: `inset 0 0 0 1.5px ${color.amber}` },
  outText: { fontWeight: "700", flexShrink: 1 },
  head: { flexDirection: "row", alignItems: "center", gap: space[2] },
  now: {
    gap: space[3],
    padding: space[3],
    borderRadius: radius.md,
    backgroundColor: color.ink3,
    boxShadow: `inset 0 0 0 1.5px ${color.amber}`,
  },
  row: { flexDirection: "row", alignItems: "center", gap: space[3] },
  volRow: { flexDirection: "row", alignItems: "center", gap: space[3] },
  pct: { ...type.caption, color: color.cream, fontVariant: ["tabular-nums"], minWidth: 40, textAlign: "right" },
  takeBack: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: space[2],
    paddingHorizontal: space[3],
    borderRadius: 9999,
    boxShadow: `inset 0 0 0 1.5px ${color.line}`,
  },
  bold: { fontWeight: "700", color: color.cream },
  // Plain Text over a plain ScrollView (sheet.tsx): the colour stays on every platform.
  over: { ...type.overline, color: color.sand, marginTop: space[2] },
  room: {
    minHeight: 56,
    flexDirection: "row",
    alignItems: "center",
    gap: space[3],
    paddingHorizontal: space[3],
    borderRadius: radius.sm,
  },
  roomTap: { flex: 1, minWidth: 0, minHeight: 56, flexDirection: "row", alignItems: "center", gap: space[3] },
  dim: { opacity: 0.6 },
  airplayGlyph: { width: 24, height: 24 },
  join: { minHeight: 32, paddingHorizontal: space[3], justifyContent: "center", borderRadius: 9999 },
  note: { marginTop: space[2] },
});
