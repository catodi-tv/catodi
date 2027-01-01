// The primitives (docs/design/catodi/system, components/Button and friends): Focusable, Button, Screen, Page,
// Section, Row, Notice and Empty.
import {
  Children,
  Component,
  type ComponentRef,
  createContext,
  isValidElement,
  type ReactElement,
  type ReactNode,
  type Ref,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  Dimensions,
  type ModalProps,
  Pressable,
  type PressableProps,
  type PressableStateCallbackType,
  Modal as RNModal,
  ScrollView,
  type StyleProp,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Glyph, Icon } from "./icon.tsx";
import type { IconName } from "./icons.ts";
import { color, type GlassKind, glassLook, shadow, stateFill } from "./palette.ts";
import { backPlace, type DimsPayload, staged, stageFactor, tipPlace } from "./rules.ts";
import {
  duration,
  easing,
  focusScale,
  gutter,
  isTV,
  isWeb,
  maxContent,
  opacity,
  radius,
  size,
  space,
  tvSafe,
  type,
} from "./tokens.ts";

// The TV stage (APP-10): the TV boards are drawn for 1920 x 1080, but a 1080p Android TV runs at 320 dpi, 960 dp wide,
// where every size would be twice as large. On a TV the app lays out on a 1920 wide stage and draws it scaled to the
// window: Dimensions (so useWindowDimensions and PixelRatio) report the stage, `Stage` scales the root and each Modal.
// Native density overrides were tried in W12.5 and cut text, since React Native reads the display's own density.
let stageScale = 1;
if (isTV && !isWeb) {
  const set = Dimensions.set.bind(Dimensions) as (d: DimsPayload) => void;
  const scaled = (d: DimsPayload) => {
    stageScale = stageFactor(d);
    set(staged(d, stageScale));
  };
  (Dimensions as unknown as { set: typeof scaled }).set = scaled;
  scaled({ window: Dimensions.get("window"), screen: Dimensions.get("screen") });
}

/**
 * A length `measureInWindow` gave (window dp) on the stage, where layout happens: twice as long on a 960 dp TV (a
 * popover placed from window dp opened at half its place, ATV-22). The same length elsewhere.
 */
export const onStage = (n: number) => n / stageScale;
/** The other way: a stage length as window dp, for what takes measured places (`MenuAt`). */
export const offStage = (n: number) => n * stageScale;

/** The app's root on the TV stage: laid out at the stage's size, drawn at the window's. Elsewhere just the children. */
export function Stage({ children }: { children: ReactNode }) {
  const { width, height } = useWindowDimensions();
  if (stageScale === 1) return children;
  return (
    <View
      style={{
        position: "absolute",
        left: 0,
        top: 0,
        width,
        height,
        transform: [{ scale: stageScale }],
        transformOrigin: "left top",
      }}
    >
      {children}
    </View>
  );
}

/**
 * The toast showing now, from the app's toast host. A Modal is its own window over the app's toasts, which hid every
 * message said while one was open (MUSIC-29: "Cannot reach your server" behind the Play-on sheet): each Modal draws
 * it again on top, at the top of the screen, clear of a bottom sheet's buttons.
 */
export const ToastShown = createContext<ReactNode>(null);

// iOS defaults a Modal to portrait only: shown while the player locks landscape it had no common orientation and the
// app crashed (IOS-1, UIApplicationInvalidInterfaceOrientation). Every Modal follows the screen instead.
const orientations: ModalProps["supportedOrientations"] = [
  "portrait",
  "portrait-upside-down",
  "landscape-left",
  "landscape-right",
];

/** React Native's Modal, on the TV stage too (a Modal is its own window, outside the root's scale), toasts over it. */
export function Modal({ children, ...props }: ModalProps) {
  const toast = useContext(ToastShown);
  const insets = useSafeAreaInsets();
  return (
    <RNModal supportedOrientations={orientations} {...props}>
      <Stage>
        {children}
        {toast ? (
          <View pointerEvents="none" style={[styles.modalToast, { top: insets.top + space[4] }]}>
            {toast}
          </View>
        ) : null}
      </Stage>
    </RNModal>
  );
}

// react-native-tvos adds `focused` to the press state; react-native-web has it too, and `hovered`.
export type PressState = PressableStateCallbackType & { focused?: boolean; hovered?: boolean };

/** A pointer that can hover (desktop, a tablet with a mouse); touch screens get the long press instead. */
export const finePointer = () =>
  isWeb && !isTV && typeof matchMedia === "function" && matchMedia("(hover: hover)").matches;

/**
 * Whether glass blurs here: the web (never TV), with `backdrop-filter`, without `prefers-reduced-transparency` and
 * outside the Contrast theme (`data-theme="contrast"` on the root). Everywhere else glass is solid.
 */
export function canBlur(): boolean {
  if (!isWeb || isTV || typeof CSS === "undefined" || typeof matchMedia !== "function") return false;
  const blur = CSS.supports("backdrop-filter", "blur(1px)") || CSS.supports("-webkit-backdrop-filter", "blur(1px)");
  return (
    blur &&
    !matchMedia("(prefers-reduced-transparency: reduce)").matches &&
    document.documentElement.dataset.theme !== "contrast"
  );
}

/**
 * The `glass-bar` (scrolled header, sticky title bar) or `glass-layer` (menus, popovers, dialogs) fill, with the
 * blur where `canBlur`; `blur` false forces the solid look (the gallery shows both).
 */
export const glass = (kind: GlassKind, blur = canBlur()) => glassLook(kind, blur) as ViewStyle;

/**
 * Forces hover or pressed on every Focusable below it, so the gallery can draw the states side by side (the boards'
 * `is-hover`, `is-press`). Not for screens.
 */
export const PreviewState = createContext<"hover" | "press" | null>(null);

/** Colour changes ease in 120 ms on the web (reduced motion switches them off in index.html); nothing else moves. */
export const webEase = (
  isWeb && !isTV
    ? {
        transitionProperty: "background-color, color, opacity, outline-color",
        transitionDuration: `${duration.press}ms`,
        transitionTimingFunction: easing,
      }
    : {}
) as ViewStyle;

/** TV: the remote is on this button, so it is amber: the one that OK presses, and nothing else is. */
export const tvLit = (s: PressState) => isTV && !!s.focused;

/**
 * Puts the remote's focus on `ref` while `on` turns true. TV (APP-11): on a cold start with a saved session the screen
 * takes hasTVPreferredFocus's focus and loses it again at once (emulator log: focus, blur), leaving nothing focused, so
 * it is asked for once the frame is on screen.
 */
export function useTvFocus(
  ref: { current: ComponentRef<typeof View> | null },
  on: boolean,
  /** Set by the view's `onFocus`: Android drops the command while a long list is still being built, so ask again. */
  got?: { current: boolean },
) {
  useEffect(() => {
    if (!isTV || isWeb || !on) return;
    // react-native-tvos' command (`focus()` is a no-op unless React Native's imperative-focus flag is on).
    const ask = () => (ref.current as unknown as { requestTVFocus?: () => void } | null)?.requestTVFocus?.();
    const frame = requestAnimationFrame(ask);
    let left = got ? 20 : 0;
    const again = setInterval(() => {
      if (got?.current || left-- <= 0) clearInterval(again);
      else ask();
    }, 100);
    return () => {
      cancelAnimationFrame(frame);
      clearInterval(again);
    };
  }, [on, ref, got]);
}

/**
 * Everything pressable. States are colour only (README "Interaction states"): callers mix their label colour into
 * the fill on hover and press (`stateFill`), and nothing changes size, padding, border or transform, so a click at
 * the very edge still lands. The keyboard ring is CSS `:focus-visible` (apps/app/public/index.html), so a mouse
 * click shows none. On TV, focus is scale + the amber ring `tvFocus` (TvFocus), the one exception. Disabled is 40% and inert:
 * no hover, no press.
 */
export function Focusable({
  scale = focusScale.button,
  focusInside = false,
  style,
  disabled,
  children,
  ...rest
}: Omit<PressableProps, "style" | "children"> & {
  ref?: Ref<ComponentRef<typeof View>>;
  scale?: number;
  /** A card that draws the TV ring and scale on its art itself: none on the whole card too (no second ring). */
  focusInside?: boolean;
  style?: StyleProp<ViewStyle> | ((s: PressState) => StyleProp<ViewStyle>);
  children?: ReactNode | ((s: PressState) => ReactNode);
}) {
  const preview = useContext(PreviewState);
  // TV: while its menu is open the remote is in there (a window of its own, so this view never hears it left).
  const away = isTV && !!rest["aria-expanded"];
  const inert = (s: PressState): PressState =>
    disabled ? { ...s, hovered: false, pressed: false } : away ? { ...s, focused: false } : s;
  // Android takes the focus off a disabled view and gives it to the page's first button: a button that turns disabled
  // under the remote (a request being sent) only stops acting until the focus moves on.
  const holds = useRef(false);
  const held = isTV && !isWeb && !!disabled && holds.current;
  const forced = preview ? { testOnly_hovered: true, testOnly_pressed: preview === "press" } : {};
  return (
    <Pressable
      {...rest}
      {...forced}
      {...(held ? { onPress: undefined, onLongPress: undefined } : {})}
      // Android TV reads `autoFocus` as a focus guide: the button passed the focus on and the remote never reached it.
      {...(isTV && !isWeb ? { autoFocus: undefined } : {})}
      onFocus={(e) => {
        holds.current = true;
        rest.onFocus?.(e);
      }}
      onBlur={(e) => {
        holds.current = false;
        rest.onBlur?.(e);
      }}
      disabled={disabled && !held}
      aria-disabled={(disabled && !held) || undefined}
      style={(raw: PressState) => {
        const s = inert(raw);
        const own = typeof style === "function" ? style(s) : style;
        const focus = isTV && s.focused && !focusInside;
        return [
          webEase,
          own,
          focus && { transform: [{ scale }] },
          // An amber fill is the focus already; the ring round it only left a hairline between the two.
          focus && StyleSheet.flatten(own)?.backgroundColor !== color.amber && { boxShadow: shadow.tvFocus },
          disabled && { opacity: opacity.disabled },
        ];
      }}
    >
      {typeof children === "function" ? (raw: PressState) => children(inert(raw)) : children}
    </Pressable>
  );
}

export type ButtonVariant = "filled" | "primary" | "glass" | "outline" | "ghost";

const fills: Record<ButtonVariant, string> = {
  filled: color.ink3,
  primary: color.amber,
  glass: color.glass,
  outline: "transparent",
  ghost: "transparent",
};

/** Icon-only buttons show their label after this long under the pointer (README "Menus, tooltips, feedback"). */
export const TIP_DELAY = 500;

/**
 * A pill button (components/Button). Exactly one `primary` (amber) per screen; `filled` (ink-300) is the default,
 * `glass` sits over artwork, `outline` and `ghost` for the rest. `icon` leads the label; `iconOnly` shows just the
 * icon, keeps the label as the accessible name and shows it as a tooltip below after 500 ms of hover. Labels wrap,
 * never truncate. `swap` is the label a toggle switches to ("Auf meiner Liste"): both sit in one cell, so the button
 * keeps the wider one's width and nothing beside it moves. Hover and press mix the label colour into the fill
 * (primary: `glow-hot`, `glow-pressed`). On TV every button turns amber when focused.
 */
export function Button({
  label,
  swap,
  onPress,
  onLongPress,
  glyph,
  primary = false,
  danger = false,
  variant = primary ? "primary" : danger ? "ghost" : "filled",
  icon,
  iconOnly = false,
  pressed,
  large = false,
  glow = false,
  disabled = false,
  autoFocus = false,
  testID,
  name,
}: {
  label: string;
  /** The accessible name when the label repeats down a list ("Remove Dune" for "Remove"). */
  name?: string;
  /** The other label of a toggle; its width is reserved (the boards' `swap`). */
  swap?: string;
  onPress: () => void;
  /** A second action on long press (the title page's "Laden": pick the quality). */
  onLongPress?: () => void;
  /** Drawn in the icon's place (the download's ProgressRing). */
  glyph?: ReactNode;
  /** Shorthand for `variant="primary"`. */
  primary?: boolean;
  variant?: ButtonVariant;
  icon?: IconName;
  iconOnly?: boolean;
  /** 52px (`btn lg`): hero and title pages. */
  large?: boolean;
  /** The amber haze behind the hero's play button (`hero-glow`). */
  glow?: boolean;
  /** A toggle that is on (the queue button while the column shows): `aria-pressed` and the filled look. */
  pressed?: boolean;
  /** A destructive action: danger text, ghost unless a variant is given. */
  danger?: boolean;
  /** Also while a call runs, so a double tap sends nothing twice. Say why close by. */
  disabled?: boolean;
  /** Takes the D-pad focus when the screen opens (TV). */
  autoFocus?: boolean;
  testID?: string;
}) {
  const [tip, setTip] = useState<ReturnType<typeof tipPlace> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const box = useRef<ComponentRef<typeof View>>(null);
  const win = useWindowDimensions();
  // Fine pointers only: a tap on touch fires hover too, and the tip would stay after it (V12, M20).
  const tips = iconOnly && isWeb && !isTV && finePointer();
  // After the delay the button is measured, so the tip opens above at the bottom edge and flush at a side edge.
  const hover = (on: boolean) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (!on) return setTip(null);
    timer.current = setTimeout(
      () =>
        box.current?.measureInWindow((x, y, w, h) => setTip(tipPlace({ x, y, w, h }, { w: win.width, h: win.height }))),
      TIP_DELAY,
    );
  };
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  useTvFocus(box, autoFocus);
  // TV: amber is the button the remote is on, nothing else (the LG and Samsung app's rule): two amber buttons side by
  // side did not show which one OK presses.
  const amber = (s: PressState) => (isTV ? tvLit(s) : variant === "primary");
  // TV: a toggle that is on is cream, as every chosen thing there.
  const chosen = isTV && pressed;
  const ink = (s: PressState) =>
    amber(s) || chosen
      ? color.onAmber
      : danger
        ? color.danger
        : variant === "ghost" && !pressed
          ? color.sand
          : color.cream;
  const fill = (s: PressState) =>
    amber(s)
      ? s.pressed
        ? color.amberPressed
        : s.hovered && !isTV
          ? color.amberHot
          : color.amber
      : stateFill(
          chosen ? color.cream : pressed ? color.ink3 : isTV && variant === "primary" ? color.glass : fills[variant],
          ink(s),
          s,
        );
  const h = isTV ? size.tvButton : large ? size.button : size.touch;
  const text = [type.button, large && !isTV && { fontSize: 17 }, styles.center];
  return (
    <Focusable
      accessibilityRole="button"
      aria-label={name ?? (iconOnly ? label : undefined)}
      aria-pressed={pressed}
      onPress={onPress}
      onLongPress={onLongPress}
      ref={box}
      onHoverIn={tips ? () => hover(true) : undefined}
      onHoverOut={tips ? () => hover(false) : undefined}
      onPressIn={tips ? () => hover(false) : undefined}
      onBlur={tips ? () => hover(false) : undefined}
      disabled={disabled}
      hasTVPreferredFocus={autoFocus}
      testID={testID}
      style={(s: PressState) => [
        styles.button,
        { minHeight: h },
        iconOnly ? { width: h, paddingHorizontal: 0 } : { paddingHorizontal: isTV ? 40 : large ? 28 : 20 },
        variant === "outline" && styles.outline,
        { backgroundColor: fill(s) },
        glow && !isTV && { boxShadow: shadow.heroGlow },
      ]}
    >
      {(s: PressState) => (
        <>
          {glyph ?? (icon ? <Icon name={icon} size={isTV ? 30 : 20} tint={ink(s)} /> : null)}
          {iconOnly ? null : swap ? (
            <View>
              <Text style={[text, { color: ink(s) }]}>{label}</Text>
              <View style={styles.reserve} aria-hidden>
                <Text style={text}>{swap}</Text>
              </View>
            </View>
          ) : (
            <Text style={[text, { color: ink(s) }]}>{label}</Text>
          )}
          {tip ? (
            <View pointerEvents="none" aria-hidden style={[styles.tipWrap, tipSide(tip)]}>
              <Text style={styles.tip}>{label}</Text>
            </View>
          ) : null}
        </>
      )}
    </Focusable>
  );
}

/** The tooltip's side of its button: below or above, centred or flush with the near edge (`tipPlace`). */
const tipSide = (t: ReturnType<typeof tipPlace>): ViewStyle => ({
  ...(t.above ? { bottom: "100%", marginBottom: space[2] } : { top: "100%", marginTop: space[2] }),
  ...(t.align === "start" ? { left: 0, right: -400, alignItems: "flex-start" } : {}),
  ...(t.align === "end" ? { right: 0, left: -400, alignItems: "flex-end" } : {}),
});

/**
 * Web: takes index.html's static splash (#splash, the brand where the app draws it) away in the first layout effect
 * of whoever draws that brand (`on`), so its first paint replaces the splash with no blank frame between.
 */
export function useDropSplash(on = true) {
  useLayoutEffect(() => {
    if (on && isWeb) globalThis.document?.getElementById("splash")?.remove();
  }, [on]);
}

/** A centred page on ink0, inside the TV safe area on TV. */
export function Screen({ children }: { children: ReactNode }) {
  return (
    <View role="main" style={[styles.screen, isTV && { padding: tvSafe.y, paddingHorizontal: tvSafe.x }]}>
      {children}
    </View>
  );
}

/**
 * The web loads a page's code on its first visit. When that fails (no network, or the server was updated since), only
 * the page says so (`failed`), not the whole app, which went black for good. Any other error goes on up.
 */
export class PageGuard extends Component<{ failed: ReactNode; children: ReactNode }, { error: unknown }> {
  override state = { error: null as unknown };
  static getDerivedStateFromError = (error: unknown) => ({ error });
  override render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    if ((error as Error).name !== "AsyncRequireError") throw error;
    return this.props.failed;
  }
}

export { gutter };

/** The padding of a row that starts with Back (the top bar with Back, the player's head): Back lands on `backPlace`. */
export const backRow = (width: number): ViewStyle => {
  const at = backPlace(width, isTV);
  return { paddingLeft: at.left, paddingTop: at.top, paddingBottom: isTV ? space[4] : at.top };
};

/**
 * Where a scrolling page reports how far it scrolled (`y`) and, over a hero, where the hero ends (`heroBottom`): the
 * app's shell turns the top bar glass from it (README build default 2). `Page` reports on its own.
 */
export const BarScroll = createContext<(y: number, heroBottom?: number) => void>(() => {});

/**
 * A scrolling page with exactly one h1. Its left edge is the one every page starts at (`maxContent` centred), however
 * narrow its content (`maxWidth`); `alone` centres that content: a page outside the app's tabs. `top` sits above the
 * title (a back link; tabs go below), `children` below it.
 */
export function Page({
  title,
  top,
  back,
  maxWidth = 560,
  alone = false,
  loading = false,
  children,
}: {
  title: string;
  /** The title is a placeholder ("Loading…"): drawn as a still block of its size, read out as it is. */
  loading?: boolean;
  top?: ReactNode;
  /** Back at the shared place (`backPlace`), above the column. */
  back?: ReactNode;
  maxWidth?: number;
  alone?: boolean;
  children: ReactNode;
}) {
  const { width } = useWindowDimensions();
  const report = useContext(BarScroll);
  const pad = isTV ? tvSafe.x : gutter(width);
  return (
    <ScrollView
      onScroll={(e) => report(e.nativeEvent.contentOffset.y)}
      scrollEventThrottle={32}
      // A tap on a result while the keyboard is up acts at once (the default spends it on closing the keyboard).
      keyboardShouldPersistTaps="handled"
      style={styles.page}
      contentContainerStyle={{ paddingVertical: isTV ? tvSafe.y : space[8], paddingTop: back ? 0 : undefined }}
    >
      {back ? <View style={[styles.backRow, backRow(width)]}>{back}</View> : null}
      <View
        role="main"
        style={[styles.column, { maxWidth: (alone ? maxWidth : maxContent) + 2 * pad, paddingHorizontal: pad }]}
      >
        <View style={[styles.content, { maxWidth }]}>
          {top}
          <Text role="heading" aria-level={1} style={[type.pageTitle, loading && styles.titleLoading]}>
            {title}
          </Text>
          {children}
        </View>
      </View>
    </ScrollView>
  );
}

/**
 * A column's children with the buttons that stand between them as wide as their text, neighbours side by side: a column
 * stretches a button over the whole page otherwise.
 */
export function buttonRows(children: ReactNode): ReactNode {
  const out: ReactNode[][] = [];
  for (const child of Children.toArray(children)) {
    const last = out.at(-1);
    if (isButton(child) && isButton(last?.[0])) last?.push(child);
    else out.push([child]);
  }
  return out.map((some) =>
    isButton(some[0]) ? (
      <View key={some[0].key} style={styles.buttons}>
        {some}
      </View>
    ) : (
      some[0]
    ),
  );
}
const isButton = (child: ReactNode): child is ReactElement => isValidElement(child) && child.type === Button;

/** A section heading (h2) with its content. */
export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={styles.section}>
      <Text role="heading" aria-level={2} style={type.section}>
        {title}
      </Text>
      {buttonRows(children)}
    </View>
  );
}

/** A list row (`li` in a `group`): title, detail lines, an optional end (a button, a Switch). Pressable rows tint
 * with the label colour on hover and press. */
export function Row({
  title,
  detail,
  end,
  onPress,
}: {
  title: string;
  detail?: string;
  end?: ReactNode;
  onPress?: () => void;
}) {
  const body = (
    <>
      <View style={styles.rowText}>
        <Text style={type.label}>{title}</Text>
        {detail ? <Text style={type.meta}>{detail}</Text> : null}
      </View>
      {end}
    </>
  );
  return onPress ? (
    <Focusable
      accessibilityRole="link"
      onPress={onPress}
      scale={focusScale.row}
      style={(s: PressState) => [styles.row, { backgroundColor: stateFill(color.ink2, color.cream, s) }]}
    >
      {body}
    </Focusable>
  ) : (
    <View style={styles.row}>{body}</View>
  );
}

/** A line of text that screen readers announce when it changes: errors (`danger`) and confirmations. */
export function Notice({ text, danger = false }: { text: string | null; danger?: boolean }) {
  return (
    <Text
      accessibilityLiveRegion="polite"
      aria-live="polite"
      style={[type.body, danger && { color: color.danger }, !text && styles.silent]}
    >
      {text ?? ""}
    </Text>
  );
}

/**
 * The EmptyState: the cat glyph, a short title, one plain sentence and optionally one button. The only place the
 * mascot lives; never in the player, never twice on a screen. `dim` is the offline glyph (the TV is "off").
 */
export function Empty({
  title,
  body,
  action,
  dim = false,
  level = 2,
}: {
  title: string;
  body?: string;
  action?: ReactNode;
  dim?: boolean;
  /** 1 when the empty state is the whole page (not found, offline). */
  level?: 1 | 2;
}) {
  return (
    <View style={styles.empty}>
      <Glyph size={isTV ? 120 : 72} dim={dim} />
      <Text role="heading" aria-level={level} style={[type.section, styles.center]}>
        {title}
      </Text>
      {body ? <Text style={[type.body, styles.center, { color: color.sand, maxWidth: 480 }]}>{body}</Text> : null}
      {action}
    </View>
  );
}

const styles = StyleSheet.create({
  modalToast: { position: "absolute", left: space[4], right: space[4], alignItems: "center" },
  titleLoading: {
    color: "transparent",
    backgroundColor: color.ink2,
    borderRadius: radius.sm,
    alignSelf: "flex-start",
  },
  screen: {
    flex: 1,
    backgroundColor: color.ink0,
    alignItems: "center",
    justifyContent: "center",
    padding: space[4],
    gap: space[4],
  },
  page: { flex: 1, backgroundColor: color.ink0 },
  column: { width: "100%", alignSelf: "center" },
  content: { width: "100%", gap: space[6] },
  backRow: { flexDirection: "row" },
  section: { gap: space[3] },
  buttons: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space[3] },
  row: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    // A wrapping row stacks its lines at the top: one line would sit there, not in the middle of `minHeight`.
    alignContent: "center",
    gap: space[3],
    minHeight: 56,
    paddingVertical: 10,
    paddingHorizontal: space[4],
    borderRadius: radius.md,
    backgroundColor: color.ink2,
  },
  rowText: { flexGrow: 1, flexShrink: 1, flexBasis: 160, minWidth: 160, gap: 2 },
  /** An empty live region: there for screen readers, taking no line and no gap. */
  silent: { position: "absolute" },
  empty: { alignItems: "center", gap: space[3], paddingVertical: space[6] },
  center: { textAlign: "center" },
  outline: { boxShadow: `inset 0 0 0 1.5px ${color.line}` },
  reserve: { height: 0, overflow: "hidden" },
  tipWrap: { position: "absolute", left: -200, right: -200, alignItems: "center", zIndex: 10 },
  tip: {
    ...type.caption,
    fontFamily: type.label.fontFamily,
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: 8,
    backgroundColor: color.ink3,
    boxShadow: shadow.float,
  },
  button: {
    minWidth: size.touch,
    maxWidth: "100%",
    flexDirection: "row",
    gap: isTV ? 14 : space[2],
    borderRadius: radius.pill,
    alignItems: "center",
    justifyContent: "center",
  },
});
