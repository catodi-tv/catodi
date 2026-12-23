// Player parts of the fix round (README "Build defaults" 4, 5 and 11): the −/+ Stepper (audio offset), the Scrubber
// with its hover time and trickplay slot, and the playback error state. Screens pass words; the maths is rules.ts.
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Image, StyleSheet, Text, View, type ViewStyle } from "react-native";
import { Icon } from "./icon.tsx";
import type { IconName } from "./icons.ts";
import { color, shadow, stateFill } from "./palette.ts";
import { Button, Focusable, finePointer, glass, type PressState, TIP_DELAY, tvLit } from "./parts.tsx";
import {
  centreOn,
  chapterAt,
  chapterParts,
  KEY_PEEK_MS,
  keySeek,
  OFFSET,
  scrubAt,
  sheetLoader,
  stepValue,
  TRICK,
  trickFit,
} from "./rules.ts";
import { decorative, isTV, isWeb, mono, radius, size, space, type } from "./tokens.ts";

const web = (props: Record<string, unknown>) => (isWeb ? (props as object) : {});

/** A held − or + repeats after this long, then every `REPEAT` ms. */
const HOLD = 400;
const REPEAT = 80;

/**
 * The −/+ Stepper with its value between (README build default 4): steps of `step` within ±`max`, a long press
 * repeats, ← / → and ↓ / ↑ step on the focused group. `format` writes the value ("+150 ms"), `hint` the zero
 * ("synchron"). "Zurücksetzen" (`reset`) shows only when the value is not 0; its place is kept, so nothing moves.
 */
export function Stepper({
  label,
  value,
  onChange,
  format,
  hint,
  less,
  more,
  reset,
  step = OFFSET.step,
  max = OFFSET.max,
  focus = false,
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
  format: (value: number) => string;
  /** Said under 0 ("synchron"). */
  hint?: string;
  /** The buttons' names ("50 ms früher", "50 ms später"). */
  less: string;
  more: string;
  reset: string;
  step?: number;
  max?: number;
  /** TV: the remote's focus goes to − (+ at the floor) when it opens, alone in its panel (ATV-8). */
  focus?: boolean;
}) {
  const now = useRef(value);
  now.current = value;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stop = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const bump = (dir: 1 | -1) => {
    const next = stepValue(now.current, dir, step, max);
    now.current = next;
    onChange(next);
  };
  const hold = (dir: 1 | -1) => {
    stop();
    const again = () => {
      bump(dir);
      timer.current = setTimeout(again, REPEAT);
    };
    timer.current = setTimeout(again, HOLD);
  };
  const keys = web({
    onKeyDown: (e: KeyboardEvent) => {
      const dir =
        e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : 0;
      if (!dir || (e.target as HTMLElement).tagName === "INPUT") return;
      e.preventDefault();
      bump(dir);
    },
  });
  const side = (dir: 1 | -1) => (
    <Focusable
      accessibilityRole="button"
      aria-label={dir < 0 ? less : more}
      disabled={dir < 0 ? value <= -max : value >= max}
      onPress={() => bump(dir)}
      onPressIn={() => hold(dir)}
      onPressOut={stop}
      hasTVPreferredFocus={focus && dir === (value <= -max ? 1 : -1)}
      style={(s: PressState) => [
        styles.stepBtn,
        { backgroundColor: tvLit(s) ? color.amber : stateFill(color.ink3, color.cream, s) },
      ]}
    >
      {(s: PressState) => (
        <Text style={[styles.stepSign, tvLit(s) && { color: color.onAmber }]}>{dir < 0 ? "−" : "+"}</Text>
      )}
    </Focusable>
  );
  const zero = value === 0;
  return (
    <View style={styles.stepper}>
      <View role="group" aria-label={label} style={styles.stepRow} {...keys}>
        {side(-1)}
        <View
          accessibilityRole="adjustable"
          aria-label={label}
          aria-valuemin={-max}
          aria-valuemax={max}
          aria-valuenow={value}
          aria-valuetext={zero && hint ? `${format(0)}, ${hint}` : format(value)}
          aria-live="polite"
          style={styles.stepValue}
        >
          <Text style={styles.stepText}>{format(value)}</Text>
          <Text style={[type.meta, { opacity: zero && hint ? 1 : 0 }]} aria-hidden={!zero}>
            {hint ?? " "}
          </Text>
        </View>
        {side(1)}
      </View>
      <View style={{ opacity: zero ? 0 : 1 }} pointerEvents={zero ? "none" : "auto"} aria-hidden={zero}>
        <Button label={reset} variant="ghost" onPress={() => onChange(0)} disabled={zero} />
      </View>
    </View>
  );
}

/** A trickplay tile: its sheet, where the tile sits in it and how big tiles and the sheet are. */
export type TrickTile = { uri: string; x: number; y: number; w: number; h: number; sheetW: number; sheetH: number };

/** Trickplay sheets loaded so far (rules.ts `sheetLoader`), shared by every scrubber. */
const sheetReady = sheetLoader((uri) => Image.prefetch(uri));

const HIT = isTV ? 56 : 24;
const THUMB = isTV ? 24 : 16;
const RING = THUMB + 2;

/**
 * The Scrubber (README build default 5): a hit area always 24px tall (TV 56); inside it the bar is 4px at rest and
 * 8px under the pointer or while dragging (a scale, so nothing around it moves), with a 16px `glow` thumb, the
 * buffered part in cream 25% and 2px gaps at chapter starts. Above the pointer: the time in `mono` on a
 * `glass-layer` pill and, above that, the 160×90 trickplay slot, which collapses when `tile` has no frame. Drag or
 * tap to seek; ← / → 10 s, Shift 60 s; a slider for screen readers.
 */
export function Scrubber({
  label,
  pos,
  duration,
  buffered = 0,
  chapters = [],
  onSeek,
  onScrub,
  clock,
  tile,
  forceHover,
  thick = false,
  thumb = "always",
  preferFocus = false,
  onFocusChange,
}: {
  label: string;
  pos: number;
  duration: number;
  buffered?: number;
  /** The file's chapters: starts in ms (the gaps) and names (above the pointer). */
  chapters?: readonly { startMs: number; title?: string }[];
  onSeek: (ms: number) => void;
  /** A finger (or the pointer's button) is down on the bar, then lets go: the player keeps its controls up. */
  onScrub?: (on: boolean) => void;
  /** Writes a time ("1:14:02"). */
  clock: (ms: number) => string;
  /** The trickplay frame for a time, or null when there are no sprites. */
  tile?: (ms: number) => TrickTile | null;
  /** Show the peek at this time without a pointer: the gallery, and the player's own keys (← / → away from the bar). */
  forceHover?: number;
  /** The 6px bar of the phone's Now playing (player-v1-spec `size.scrub`). */
  thick?: boolean;
  /** `active`: the thumb only under the pointer, while dragging or with the keyboard's focus (Music's bars, player-v1-spec); the video player always shows it. */
  thumb?: "always" | "active";
  /** TV: the focus goes here when the bar comes up (a seek brought it, ATV-7). */
  preferFocus?: boolean;
  /** TV: the bar took or lost the remote's focus; the player's arrows seek while it has it. */
  onFocusChange?: (on: boolean) => void;
}) {
  const [w, setW] = useState(0);
  const [focused, setFocused] = useState(false);
  const [hoverX, setHoverX] = useState<number | null>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const [keyAt, setKeyAt] = useState<number | null>(null);
  const [, setSheets] = useState(0);
  const keyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const left = useRef(0);
  // Android sends no blur when the focused bar goes with the controls, so its going away says so: else the player's
  // arrows went on seeking while they moved between the buttons (TV feedback, 23 Dec 2026).
  const focusChange = useRef(onFocusChange);
  focusChange.current = onFocusChange;
  useEffect(
    () => () => {
      if (keyTimer.current) clearTimeout(keyTimer.current);
      focusChange.current?.(false);
    },
    [],
  );
  const at = (x: number) => scrubAt(x, w, duration);
  const part = (ms: number) => (duration > 0 ? Math.min(1, Math.max(0, ms / duration)) : 0);
  const shown = drag ?? pos;
  const peekMs = drag ?? (hoverX !== null ? at(hoverX) : (keyAt ?? forceHover));
  const lit = peekMs !== undefined;
  // A key (or the player) moved the position: a ring marks where it goes, the fill stays where it is (DeskPlayerScrub).
  const target = drag === null && hoverX === null && peekMs !== undefined;
  const peekX = peekMs !== undefined ? part(peekMs) * w : 0;
  const tileAt = peekMs !== undefined && tile ? tile(peekMs) : null;
  // The time alone until the frame's sheet loaded, never an empty frame; the frame pops in once it is there.
  const frame = tileAt && sheetReady(tileAt.uri, () => setSheets((n) => n + 1)) ? tileAt : null;
  const fit = frame ? trickFit(frame) : null;
  const peekChapter = peekMs !== undefined ? chapterAt(chapters, peekMs) : undefined;
  const chapterTitle = peekChapter ? peekChapter.title : undefined;
  const pointer = finePointer()
    ? web({
        onPointerMove: (e: PointerEvent) =>
          setHoverX(e.clientX - (e.currentTarget as HTMLElement).getBoundingClientRect().left),
        onPointerLeave: () => setHoverX(null),
      })
    : {};
  const seconds = (ms: number) => Math.round(ms / 1000);
  return (
    <View
      accessibilityRole="adjustable"
      role="slider"
      focusable
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={seconds(duration)}
      aria-valuenow={seconds(pos)}
      aria-valuetext={`${clock(pos)} / ${clock(duration)}`}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={(e) => onSeek(pos + (e.nativeEvent.actionName === "increment" ? 30_000 : -10_000))}
      {...web({
        onKeyDown: (e: KeyboardEvent) => {
          if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
          e.preventDefault();
          const to = keySeek(pos, duration, e.key === "ArrowRight" ? 1 : -1, e.shiftKey);
          onSeek(to);
          setKeyAt(to);
          if (keyTimer.current) clearTimeout(keyTimer.current);
          keyTimer.current = setTimeout(() => setKeyAt(null), KEY_PEEK_MS);
        },
      })}
      {...pointer}
      {...(isTV
        ? {
            hasTVPreferredFocus: preferFocus,
            onFocus: () => (setFocused(true), onFocusChange?.(true)),
            onBlur: () => (setFocused(false), onFocusChange?.(false)),
          }
        : thumb === "active"
          ? web({
              onFocus: (e: { target?: HTMLElement }) => setFocused(!!e.target?.matches?.(":focus-visible")),
              onBlur: () => setFocused(false),
            })
          : {})}
      onLayout={(e) => setW(e.nativeEvent.layout.width)}
      onStartShouldSetResponder={() => duration > 0}
      // A drag keeps the bar: the scrolling page around it (Music's Now playing) must not take the touch mid-drag.
      onResponderTerminationRequest={() => false}
      onResponderGrant={(e) => {
        onScrub?.(true);
        // On Android a move's locationX is relative to the view under the finger: past the bar's ends it read as a
        // far-off place. The page position minus the bar's left edge (taken at the touch) holds everywhere.
        left.current = e.nativeEvent.pageX - e.nativeEvent.locationX;
        setDrag(at(e.nativeEvent.locationX));
      }}
      onResponderMove={(e) => setDrag(at(e.nativeEvent.pageX - left.current))}
      onResponderRelease={(e) => {
        onSeek(at(e.nativeEvent.pageX - left.current));
        setDrag(null);
        onScrub?.(false);
      }}
      onResponderTerminate={() => {
        setDrag(null);
        onScrub?.(false);
      }}
      style={styles.scrub}
    >
      {lit && w > 0 ? (
        <View pointerEvents="none" style={[styles.peek, { left: centreOn(peekX, TRICK.width, w) }]}>
          {frame && fit ? (
            <View style={[styles.trick, { height: fit.height }]}>
              {isWeb ? (
                // A CSS background on the slot itself, so the page never holds a sheet-sized picture.
                <div
                  style={{
                    width: "100%",
                    height: "100%",
                    backgroundImage: `url(${JSON.stringify(frame.uri)})`,
                    backgroundSize: `${frame.sheetW * fit.scale}px ${frame.sheetH * fit.scale}px`,
                    backgroundPosition: `${fit.left}px ${fit.top}px`,
                  }}
                />
              ) : (
                <Image
                  source={{ uri: frame.uri }}
                  {...decorative}
                  style={{
                    position: "absolute",
                    left: fit.left,
                    top: fit.top,
                    width: frame.sheetW * fit.scale,
                    height: frame.sheetH * fit.scale,
                  }}
                />
              )}
            </View>
          ) : null}
          <View style={[styles.pill, glass("layer")]}>
            {chapterTitle ? (
              <Text numberOfLines={1} style={styles.chapterName}>
                {chapterTitle}
              </Text>
            ) : null}
            <Text style={styles.pillText}>{clock(peekMs ?? 0)}</Text>
          </View>
        </View>
      ) : null}
      <View
        pointerEvents="none"
        style={[styles.bar, thick && styles.barThick, (lit || (isTV && focused)) && styles.barLit]}
      >
        {chapterParts(
          chapters.map((c) => c.startMs),
          duration,
        ).map(([from, to], i) => (
          <View
            // biome-ignore lint/suspicious/noArrayIndexKey: chapter parts in order
            key={i}
            style={[styles.part, { left: `${from * 100}%`, width: `${(to - from) * 100}%`, paddingLeft: i ? 2 : 0 }]}
          >
            <View style={styles.partTrack}>
              <View style={[styles.fill, styles.buffered, { width: fillIn(part(buffered), from, to) }]} />
              <View style={[styles.fill, styles.played, { width: fillIn(part(shown), from, to) }]} />
            </View>
          </View>
        ))}
      </View>
      {thumb === "always" || lit || focused ? (
        <View
          pointerEvents="none"
          style={[styles.thumb, { left: part(shown) * w - THUMB / 2 }, isTV && focused && styles.thumbTv]}
        />
      ) : null}
      {target ? <View pointerEvents="none" style={[styles.ring, { left: peekX - RING / 2 }]} /> : null}
    </View>
  );
}

/** An icon with a number on it (the ±10 buttons' arrows); without `badge` just the icon. */
export function SeekGlyph({
  icon,
  badge,
  size: px = 20,
  tint,
}: {
  icon: IconName;
  badge?: string;
  size?: number;
  tint?: string;
}) {
  return (
    <View style={{ width: px, height: px, alignItems: "center", justifyContent: "center" }}>
      <Icon name={icon} size={px} tint={tint} />
      {badge ? (
        <View pointerEvents="none" style={styles.badge}>
          <Text style={[styles.badgeText, px > 24 && { fontSize: 11, lineHeight: 13 }]}>{badge}</Text>
        </View>
      ) : null}
    </View>
  );
}

/**
 * An icon button of the player's bottom bar and head (W13.3, V11, V12): the glass look of `Button` with a tooltip
 * ABOVE it (the bar sits at the foot of the page, so one below is cut off), only for a fine pointer or the keyboard,
 * gone on blur, on press and when the pointer leaves. `badge` is a number drawn on the icon (the ±10 buttons);
 * `text` draws a short word in a frame instead of the icon (the Quality badge, "FHD");
 * `end` aligns the tooltip to the button's right edge (buttons at the right of the bar). `onPress` gets the button's
 * right edge in page pixels (web), so a menu can open under its button.
 */
export function BarButton({
  label,
  icon,
  onPress,
  badge,
  text,
  below = false,
  end = false,
  tip = true,
  disabled,
  focus,
}: {
  label: string;
  icon: IconName;
  onPress: (anchorRight?: number) => void;
  /** TV: takes the remote's focus when this turns true (back from the menu it opened). */
  focus?: boolean;
  badge?: string;
  text?: string;
  /** The tooltip goes under the button (the head, at the top of the page). */
  below?: boolean;
  end?: boolean;
  tip?: boolean;
  disabled?: boolean;
}) {
  const [on, setOn] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const show = (go: boolean, wait = TIP_DELAY) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (go) timer.current = setTimeout(() => setOn(true), wait);
    else setOn(false);
  };
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const tips = isWeb && !isTV;
  const hover = tips && finePointer();
  return (
    <Focusable
      accessibilityRole="button"
      aria-label={label}
      disabled={disabled}
      hasTVPreferredFocus={focus}
      onPress={(e: unknown) => {
        show(false);
        const el = isWeb ? (e as { currentTarget?: HTMLElement } | undefined)?.currentTarget : undefined;
        onPress(el?.getBoundingClientRect?.().right);
      }}
      onHoverIn={hover && tip ? () => show(true) : undefined}
      onHoverOut={hover ? () => show(false) : undefined}
      onFocus={
        tips && tip
          ? (e: unknown) => (e as { target?: HTMLElement }).target?.matches?.(":focus-visible") && show(true, 0)
          : undefined
      }
      onBlur={tips ? () => show(false) : undefined}
      style={(s: PressState) => [
        styles.barBtn,
        // A word ("Auto") is wider than a glyph: the round button becomes a pill around it.
        text ? styles.barBtnText : null,
        { backgroundColor: tvLit(s) ? color.amber : stateFill(color.glass, color.cream, s) },
      ]}
    >
      {(s: PressState) => (
        <>
          {text ? (
            <Text style={[styles.res, isTV && styles.resTv, tvLit(s) && styles.resLit]}>{text}</Text>
          ) : (
            <SeekGlyph
              icon={icon}
              badge={badge}
              size={isTV ? 30 : badge ? 24 : 20}
              tint={tvLit(s) ? color.onAmber : undefined}
            />
          )}
          {on ? (
            <View
              pointerEvents="none"
              aria-hidden
              style={[styles.barTip, below ? styles.barTipBelow : null, end ? { right: 0 } : { left: 0 }]}
            >
              <Text numberOfLines={1} style={styles.barTipText}>
                {label}
              </Text>
            </View>
          ) : null}
        </>
      )}
    </Focusable>
  );
}

/** How much of the chapter part [from, to] lies before `at`, as a CSS width. */
const fillIn = (at: number, from: number, to: number) =>
  `${Math.max(0, Math.min(1, (at - from) / (to - from || 1))) * 100}%` as const;

/**
 * The playback error state (README build default 11), over the last frame dimmed with `veil`: the message, what
 * still works, the buttons (`actions`: "Erneut versuchen" first, one per other copy, "Problem melden", "Zurück"),
 * the note that the admin already sees the report, and a closed "Details" fold-out with the code and technical lines
 * in `mono` plus "Details kopieren". Fills its parent.
 */
export function PlaybackError({
  title,
  body,
  actions,
  note,
  details,
}: {
  title: string;
  body?: string;
  actions: ReactNode;
  /** "Dein Admin sieht den Fehler bereits." */
  note?: string;
  details?: { label: string; lines: readonly string[]; copy?: { label: string; onPress: () => void } };
}) {
  const [open, setOpen] = useState(false);
  return (
    <View style={styles.error}>
      <View role="alert" style={styles.errorBox}>
        <Text role="heading" aria-level={1} style={[isTV ? type.tvTitle : type.t2, styles.center]}>
          {title}
        </Text>
        {body ? (
          <Text style={[isTV ? type.tvBody : type.body, styles.center, { color: color.sand }]}>{body}</Text>
        ) : null}
        <View style={styles.errorActions}>{actions}</View>
        {note ? <Text style={[type.meta, styles.center]}>{note}</Text> : null}
        {details ? (
          <View style={styles.details}>
            <Focusable
              accessibilityRole="button"
              aria-expanded={open}
              onPress={() => setOpen(!open)}
              style={(s: PressState) => [styles.foldHead, { backgroundColor: stateFill("transparent", color.sand, s) }]}
            >
              <Text style={[type.label, { color: color.sand }]}>{details.label}</Text>
              <View style={{ transform: [{ rotate: open ? "90deg" : "0deg" }] }}>
                <Icon name="next" tint={color.sand} />
              </View>
            </Focusable>
            {open ? (
              <View style={styles.foldBody}>
                {details.lines.map((l, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: lines in order
                  <Text key={i} selectable style={[type.mono, { color: color.sand }]}>
                    {l}
                  </Text>
                ))}
                {details.copy ? (
                  <Button label={details.copy.label} icon="copy" variant="outline" onPress={details.copy.onPress} />
                ) : null}
              </View>
            ) : null}
          </View>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  stepper: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: space[2] },
  stepRow: { flexDirection: "row", alignItems: "center", gap: space[2] },
  stepBtn: {
    width: isTV ? size.tvButton : size.touch,
    height: isTV ? size.tvButton : size.touch,
    borderRadius: radius.pill,
    alignItems: "center",
    justifyContent: "center",
  },
  stepSign: { ...type.t2, lineHeight: 24, textAlign: "center" },
  // Wide enough for "−2000 ms", so the buttons never move as the value changes.
  stepValue: { minWidth: isTV ? 168 : 104, alignItems: "center" },
  stepText: { fontFamily: mono, fontSize: isTV ? 26 : 17, lineHeight: isTV ? 34 : 24, color: color.cream },
  barBtn: {
    width: isTV ? size.tvButton : size.touch,
    height: isTV ? size.tvButton : size.touch,
    borderRadius: radius.pill,
    alignItems: "center",
    justifyContent: "center",
  },
  barBtnText: { width: "auto", minWidth: isTV ? size.tvButton : size.touch, paddingHorizontal: isTV ? 12 : 8 },
  badge: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, alignItems: "center", justifyContent: "center" },
  res: {
    fontFamily: mono,
    fontSize: 11,
    lineHeight: 14,
    fontWeight: "700",
    letterSpacing: 0.4,
    color: color.cream,
    paddingHorizontal: 3,
    borderWidth: 1.5,
    borderColor: color.cream,
    borderRadius: 4,
  },
  resLit: { color: color.onAmber, borderColor: color.onAmber },
  resTv: { fontSize: 16, lineHeight: 20, paddingHorizontal: 5, borderWidth: 2, borderRadius: 6 },
  badgeText: { fontFamily: mono, fontSize: 9, lineHeight: 11, fontWeight: "700", color: color.cream, marginTop: 2 },
  barTip: {
    position: "absolute",
    bottom: "100%",
    marginBottom: 8,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radius.sm,
    backgroundColor: color.ink2,
    boxShadow: shadow.float,
  },
  barTipBelow: { bottom: undefined, top: "100%", marginBottom: 0, marginTop: 8 },
  barTipText: { ...type.meta, color: color.cream, ...(isWeb ? ({ whiteSpace: "nowrap" } as object) : {}) },
  scrub: { height: HIT, justifyContent: "center", borderRadius: HIT / 2 },
  bar: {
    height: isTV ? 8 : 4,
    ...(isWeb ? ({ transitionProperty: "transform", transitionDuration: "120ms" } as ViewStyle) : {}),
  },
  barThick: { height: 6 },
  barLit: { transform: [{ scaleY: 2 }] },
  part: { position: "absolute", top: 0, bottom: 0 },
  partTrack: { flex: 1, borderRadius: 2, overflow: "hidden", backgroundColor: color.track },
  fill: { position: "absolute", left: 0, top: 0, bottom: 0 },
  buffered: { backgroundColor: color.buffered },
  played: { backgroundColor: color.amber },
  thumb: {
    position: "absolute",
    width: THUMB,
    height: THUMB,
    borderRadius: THUMB / 2,
    backgroundColor: color.amber,
    top: (HIT - THUMB) / 2,
  },
  // The remote's focus on the bar (ATV-7: it showed none): a larger thumb in a cream ring (amber on amber is lost).
  thumbTv: { boxShadow: `0 0 0 4px ${color.cream}`, transform: [{ scale: 1.25 }] },
  ring: {
    position: "absolute",
    width: RING,
    height: RING,
    borderRadius: RING / 2,
    top: (HIT - RING) / 2,
    boxShadow: `inset 0 0 0 3px ${color.cream}`,
  },
  peek: { position: "absolute", bottom: HIT, width: TRICK.width, alignItems: "center", gap: space[2] },
  trick: { width: TRICK.width, overflow: "hidden", borderRadius: radius.sm, backgroundColor: color.ink1 },
  pill: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: radius.pill, alignItems: "center" },
  chapterName: { maxWidth: TRICK.width - 20, fontSize: 12, lineHeight: 16, color: color.sand },
  pillText: { fontFamily: mono, fontSize: 13, lineHeight: 18, color: color.cream, fontVariant: ["tabular-nums"] },
  error: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: color.veil,
    alignItems: "center",
    justifyContent: "center",
    padding: isTV ? 96 : space[6],
  },
  errorBox: { maxWidth: isTV ? 960 : 560, alignItems: "center", gap: space[4] },
  errorActions: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: space[isTV ? 6 : 3] },
  center: { textAlign: "center" },
  details: { alignSelf: "stretch", gap: space[2] },
  foldHead: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "center",
    gap: space[1],
    minHeight: size.touch,
    paddingHorizontal: space[3],
    borderRadius: radius.pill,
  },
  foldBody: { gap: space[1], padding: space[4], borderRadius: radius.md, backgroundColor: color.ink2 },
});
