// A panel over the page for the queue and the Rooms sheet (player v1 spec): below 768 (or opened by touch) a bottom
// sheet with a handle on the veil, on desktop a popover under the button that opened it. Esc, the veil or a tap
// outside close it. The content scrolls inside; the headings are plain Text in a plain ScrollView (no sticky
// headers, which lose their style on Android, controls.tsx Menu). Also the live volume slider both use.
import { color, glass, isWeb, type MenuAt, Modal, menuPlace, radius, space } from "@catodi/ui-core";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import { Gesture, GestureDetector, GestureHandlerRootView } from "react-native-gesture-handler";
import Animated, {
  runOnJS,
  scrollTo,
  useAnimatedRef,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { sliderValue } from "./bar.ts";
import { t } from "./i18n.ts";
import { sheetSnap } from "./route.ts";

/** The bottom sheet's resting height before it is pulled up (then `expanded`), as parts of the window. */
const rest = 0.6;
const expanded = 0.9;

/**
 * The bottom sheet's drag, on the UI thread (gesture-handler + reanimated). `y` is its offset down from fully
 * expanded; `points` are expanded (0), default and closed. The head always drags it; the scroll drags it only while
 * it is not expanded (its list stays put meanwhile) or, expanded, from the list's top downwards. Every end, cancelled
 * or not, settles on a point (`sheetSnap`); the closed one calls `onClose`.
 */
function useSheetDrag(onClose: () => void) {
  const y = useSharedValue(100000);
  const points = useSharedValue<[number, number, number]>([0, 0, 0]);
  const top = useSharedValue(0); // the list's scroll offset
  const keep = useSharedValue(0); // where the list stays while the sheet moves
  const close = useRef(onClose);
  close.current = onClose;
  const closed = () => close.current();
  const list = useAnimatedRef<Animated.ScrollView>();
  const settle = (vy: number) => {
    "worklet";
    const p = points.value;
    const to = sheetSnap(y.value, vy, p);
    if (to < p[2]) y.value = withSpring(to, { velocity: vy, damping: 40, stiffness: 400, overshootClamping: true });
    else y.value = withTiming(to, { duration: 160 }, (done) => done && runOnJS(closed)());
  };
  const last = useSharedValue(0); // the drag's translation at the previous update
  const moved = useSharedValue(false);
  const pan = (head: boolean) =>
    Gesture.Pan()
      .activeOffsetY([-10, 10])
      .failOffsetX([-16, 16])
      .onStart(() => {
        last.value = 0;
        moved.value = false;
      })
      .onUpdate((e) => {
        const d = e.translationY - last.value;
        last.value = e.translationY;
        // Expanded, the list scrolls first: up, or down while it is not at its top.
        if (!head && y.value <= 0 && (d < 0 || top.value > 0)) return;
        y.value = Math.min(points.value[2], Math.max(0, y.value + d));
        moved.value = true;
      })
      .onFinalize((e) => {
        if (moved.value || !points.value.includes(y.value)) settle(moved.value ? e.velocityY : 0);
      });
  const [gestures] = useState(() => {
    const native = Gesture.Native();
    return { head: pan(true), body: pan(false).simultaneousWithExternalGesture(native), native };
  });
  const onScroll = useAnimatedScrollHandler((e) => {
    if (y.value <= 0) {
      top.value = e.contentOffset.y;
      keep.value = e.contentOffset.y;
    } else if (e.contentOffset.y !== keep.value) scrollTo(list, 0, keep.value, false);
  });
  const style = useAnimatedStyle(() => ({ transform: [{ translateY: y.value }] }));
  /** The panel's natural height `h` (capped at expanded) in a window `win` tall: rest there, opening from below. */
  const place = (h: number, win: number) => {
    const at = h - Math.min(h, win * rest);
    const first = points.value[2] === 0;
    points.value = [0, at, h];
    if (first) y.value = h;
    if (first || y.value > 0) y.value = withTiming(at, { duration: 200 });
  };
  const reset = () => {
    points.value = [0, 0, 0];
    y.value = 100000;
    top.value = 0;
    keep.value = 0;
  };
  return { ...gestures, list, onScroll, style, place, reset };
}
export function Sheet({
  label,
  at,
  onClose,
  width = 380,
  head,
  overlay,
  children,
}: {
  label: string;
  /** Where the desktop popover hangs; null is closed. */
  at: MenuAt | null;
  onClose: () => void;
  width?: number;
  /** Stays above the scroll (title, close). */
  head?: ReactNode;
  /** Floats over the panel (a toast that must not sit under the modal). */
  overlay?: ReactNode;
  children: ReactNode;
}) {
  const win = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [height, setHeight] = useState(0);
  const open = !!at;
  const drag = useSheetDrag(onClose);
  const sheet = !!at && (win.width < 768 || at.from === "touch");
  useEffect(() => {
    if (!isWeb || !open) return;
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || document.querySelector('[role="menu"]')) return;
      e.preventDefault();
      onClose();
    };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [open, onClose]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: place reads shared values only
  useEffect(() => {
    if (!sheet) drag.reset();
    else if (height) drag.place(height, win.height);
  }, [sheet, height, win.height]);
  if (!at) return null;
  const place = menuPlace(at, { w: width, h: height }, { w: win.width, h: win.height }, space[4]);
  const scroll = (
    <Animated.ScrollView
      ref={drag.list}
      style={styles.scroll}
      contentContainerStyle={styles.body}
      scrollEventThrottle={16}
      onScroll={drag.onScroll}
    >
      {children}
    </Animated.ScrollView>
  );
  return (
    <Modal transparent visible onRequestClose={onClose} animationType="none" {...({ "aria-label": label } as object)}>
      <GestureHandlerRootView style={styles.root}>
        <Pressable
          accessible={false}
          focusable={false}
          tabIndex={-1}
          onPress={onClose}
          style={[StyleSheet.absoluteFill, sheet && { backgroundColor: color.veil }]}
        />
        <Animated.View
          role="dialog"
          aria-label={label}
          onLayout={(e) => setHeight(e.nativeEvent.layout.height)}
          style={[
            styles.panel,
            glass("layer"),
            sheet
              ? [styles.sheet, { paddingBottom: space[4] + insets.bottom }]
              : [styles.pop, { width, left: place.left, top: place.top, opacity: height ? 1 : 0 }],
            { maxHeight: sheet ? win.height * expanded : Math.min(win.height - 2 * space[4], 640) },
            sheet && drag.style,
          ]}
        >
          {sheet ? (
            <>
              <GestureDetector gesture={drag.head}>
                <View style={styles.top}>
                  <Pressable accessibilityRole="button" aria-label={t("close")} onPress={onClose} style={styles.grab}>
                    <View style={styles.handle} />
                  </Pressable>
                  {head}
                </View>
              </GestureDetector>
              <GestureDetector gesture={drag.body}>
                <GestureDetector gesture={drag.native}>{scroll}</GestureDetector>
              </GestureDetector>
            </>
          ) : (
            <>
              <View style={styles.top}>{head}</View>
              {scroll}
            </>
          )}
        </Animated.View>
        {overlay}
      </GestureHandlerRootView>
    </Modal>
  );
}

/**
 * A volume slider that changes while it is dragged (the Scrubber seeks only on release): 0..100, ← / → by 5. The
 * caller coalesces what it sends (the speaker: cast-remote.ts `volume.set`).
 */
export function VolumeSlider({
  label,
  value,
  onChange,
  onHold,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  /** The finger goes down (true) or lifts (false). */
  onHold?: (down: boolean) => void;
}) {
  const [w, setW] = useState(0);
  // The slider's left edge on the page, taken at the touch: on Android a move's locationX is relative to the view
  // under the finger, so a drag past the edge read as a far-off value (round 3: a drag to 0 % set a Sonos to 11).
  const left = useRef(0);
  const by = (d: number) => onChange(Math.min(100, Math.max(0, value + d)));
  return (
    <View
      accessibilityRole="adjustable"
      role="slider"
      focusable
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value}
      aria-valuetext={`${value} %`}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={(e) => by(e.nativeEvent.actionName === "increment" ? 5 : -5)}
      {...((isWeb
        ? {
            onKeyDown: (e: KeyboardEvent) => {
              if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
              e.preventDefault();
              by(e.key === "ArrowRight" ? 5 : -5);
            },
          }
        : {}) as object)}
      onLayout={(e) => setW(e.nativeEvent.layout.width)}
      onStartShouldSetResponder={() => true}
      onResponderTerminationRequest={() => false}
      onResponderGrant={(e) => {
        left.current = e.nativeEvent.pageX - e.nativeEvent.locationX;
        onHold?.(true);
        onChange(sliderValue(e.nativeEvent.locationX, w));
      }}
      onResponderMove={(e) => onChange(sliderValue(e.nativeEvent.pageX - left.current, w))}
      onResponderRelease={() => onHold?.(false)}
      onResponderTerminate={() => onHold?.(false)}
      style={styles.slider}
    >
      <View pointerEvents="none" style={styles.track}>
        <View style={[styles.fill, { width: `${value}%` }]} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  slider: { flex: 1, minWidth: 0, height: 32, justifyContent: "center", cursor: "pointer" } as never,
  track: { height: 4, borderRadius: 9999, backgroundColor: color.line, overflow: "hidden" },
  fill: { height: 4, backgroundColor: color.amber },
  panel: { borderRadius: radius.lg, padding: space[4], paddingTop: space[3], gap: space[3], overflow: "hidden" },
  sheet: { position: "absolute", left: 0, right: 0, bottom: 0, borderBottomLeftRadius: 0, borderBottomRightRadius: 0 },
  pop: { position: "absolute", maxWidth: "92%" },
  top: { gap: space[3] },
  grab: { alignSelf: "center", paddingVertical: space[2], paddingHorizontal: space[6], marginVertical: -space[2] },
  handle: { alignSelf: "center", width: 36, height: 4, borderRadius: 9999, backgroundColor: color.dust },
  scroll: { flexGrow: 0, flexShrink: 1 },
  body: { gap: space[2] },
});
