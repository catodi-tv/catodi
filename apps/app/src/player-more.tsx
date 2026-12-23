// Small parts of the web/phone player (W14.1): the "Mehr" menu (DeskPlayerMore), the always-visible volume bar
// (DeskPlayerScrub: "Lautstärke steht immer neben dem Lautsprecher") and a clock that ticks.
import {
  Chip,
  Chips,
  color,
  Focusable,
  glass,
  Icon,
  type IconName,
  isTV,
  isWeb,
  type PressState,
  radius,
  shadow,
  space,
  stateFill,
  type,
} from "@catodi/ui-core";
import { useEffect, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { SPEEDS, speedLabel, stepVolume } from "./player.ts";

/** The wall clock, re-read every `everyMs` (the header's time and "endet um" move on while a title is paused). */
export function useNow(everyMs = 15_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs]);
  return now;
}

type Row = { label: string; sub?: string; icon?: IconName; kbd?: string; onPress: () => void };

/**
 * The "Mehr" menu: the speed chips on top (gilt für diesen Titel, not kept), then what is rarely needed: picture in
 * picture, another device, why it plays this way, report a problem.
 * Quality is the bar's badge (owner, 7 Dec). A row is absent where it cannot work (picture in picture without browser support, another device without a
 * receiver, no report for a guest).
 */
export function MoreMenu(p: {
  label: string;
  speedLabel: string;
  speedNote: string;
  lang: string;
  rate: number;
  onRate: (rate: number) => void;
  rows: readonly Row[];
}) {
  const row = (r: Row) => (
    <Focusable
      key={r.label}
      role="menuitem"
      aria-label={[r.label, r.sub].filter(Boolean).join(", ")}
      onPress={r.onPress}
      focusInside
      style={(s: PressState) => [
        styles.row,
        { backgroundColor: stateFill("transparent", color.cream, s) },
        isTV && s.focused && styles.rowTv,
      ]}
    >
      {r.icon ? <Icon name={r.icon} tint={color.sand} /> : null}
      <View style={styles.grow}>
        <Text style={type.button}>{r.label}</Text>
        {r.sub ? <Text style={type.meta}>{r.sub}</Text> : null}
      </View>
      {r.kbd ? <Text style={styles.kbd}>{r.kbd}</Text> : null}
    </Focusable>
  );
  return (
    <View role="menu" aria-label={p.label} style={[styles.menu, glass("layer")]}>
      <Text style={[type.overline, styles.head]}>{p.speedLabel}</Text>
      <View style={styles.chips}>
        <Chips label={p.speedLabel}>
          {SPEEDS.map((r) => (
            <Chip
              key={r}
              label={speedLabel(r, p.lang)}
              on={p.rate === r}
              onPress={() => p.onRate(r)}
              focus={isTV && p.rate === r}
            />
          ))}
        </Chips>
      </View>
      <Text style={[type.meta, styles.note]}>{p.speedNote}</Text>
      <View style={styles.hair} />
      {p.rows.map(row)}
    </View>
  );
}

const TRACK = 96;

/**
 * The volume bar beside the speaker: 96 × 4, cream on 30 % cream, always there (V10; nothing moves on hover).
 * A drag or tap sets it; ← / → and ↑ / ↓ step 10 % while it has the focus. `volume` is 0–1, 0 while muted.
 */
export function VolumeBar({
  label,
  volume,
  onChange,
}: {
  label: string;
  volume: number;
  onChange: (v: number) => void;
}) {
  const at = (x: number) => Math.max(0, Math.min(1, Math.round((x / TRACK) * 20) / 20));
  // The bar's left edge on the page, taken at the touch: on Android a move's locationX is relative to the view under
  // the finger, so a drag past the bar's ends read as a far-off value.
  const left = useRef(0);
  return (
    <View
      accessibilityRole="adjustable"
      role="slider"
      focusable
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(volume * 100)}
      data-testid="volume"
      {...(isWeb
        ? ({
            onKeyDown: (e: KeyboardEvent) => {
              const by =
                e.key === "ArrowRight" || e.key === "ArrowUp"
                  ? 0.1
                  : e.key === "ArrowLeft" || e.key === "ArrowDown"
                    ? -0.1
                    : 0;
              if (!by) return;
              e.preventDefault();
              e.stopPropagation();
              onChange(stepVolume(volume, by));
            },
          } as object)
        : {})}
      onStartShouldSetResponder={() => true}
      onResponderGrant={(e) => {
        left.current = e.nativeEvent.pageX - e.nativeEvent.locationX;
        onChange(at(e.nativeEvent.locationX));
      }}
      onResponderMove={(e) => onChange(at(e.nativeEvent.pageX - left.current))}
      style={styles.vol}
    >
      <View pointerEvents="none" style={styles.volTrack}>
        <View style={[styles.volFill, { width: `${volume * 100}%` }]} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  grow: { flex: 1, minWidth: 0 },
  menu: { borderRadius: radius.lg, padding: 10, boxShadow: shadow.float, gap: 2 },
  head: { color: color.sand, paddingHorizontal: 14, paddingTop: space[2], paddingBottom: space[1] },
  chips: { paddingHorizontal: 4 },
  note: { paddingHorizontal: 14, paddingTop: space[1], paddingBottom: space[2] },
  hair: { height: 1, marginVertical: 4, marginHorizontal: 14, backgroundColor: color.line },
  rowTv: { backgroundColor: color.ink3, boxShadow: `inset 0 0 0 4px ${color.amber}` },
  row: {
    minHeight: isTV ? 72 : 48,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    gap: space[3],
    borderRadius: 12,
  },
  kbd: {
    minWidth: 24,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    boxShadow: `inset 0 0 0 1.5px ${color.line}`,
    textAlign: "center",
    fontSize: 12,
    lineHeight: 18,
    color: color.sand,
  },
  vol: { width: TRACK, height: 24, justifyContent: "center", borderRadius: 12 },
  volTrack: { height: 4, borderRadius: 2, overflow: "hidden", backgroundColor: "rgba(246,236,221,0.3)" },
  volFill: { height: 4, backgroundColor: color.cream },
});
