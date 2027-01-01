// Sizes, spacing, motion and text roles from docs/design/catodi/system/tokens.json (tokens.test.ts checks them).
// Every number a screen uses comes from here.
import { Platform, type TextStyle } from "react-native";
import { color } from "./palette.ts";
import { sidePad } from "./rules.ts";

export const isWeb = Platform.OS === "web";
/** Android TV and Apple TV builds (react-native-tvos). LG and Samsung run apps/tv-web, not this app. */
export const isTV = Platform.isTV;
/**
 * Spread on every decorative `<Image>` instead of `alt=""` (TV-30): web keeps `alt=""`; native gets nothing, because
 * react-native makes any image with an `alt` accessible, and on Android TV an accessible view is a D-pad focus stop
 * (Up stuck on the hero backdrop). `decorative.test.ts` rejects an `alt` on an Image.
 */
export const decorative: { alt?: "" } = isWeb ? { alt: "" } : {};
/** Spread instead of `accessibilityIgnoresInvertColors` (iOS only): react-native-web leaks it onto the DOM image ("React does not recognize the prop"). */
/** Spread on `<Svg>` instead of `accessibilityElementsHidden` (iOS only; react-native-svg's web build leaks it onto the DOM). */
export const hiddenIos: { accessibilityElementsHidden?: true } = isWeb ? {} : { accessibilityElementsHidden: true };
export const noInvert: { accessibilityIgnoresInvertColors?: true } = isWeb
  ? {}
  : { accessibilityIgnoresInvertColors: true };

/** The 4px scale (`space[4]` is the design's `space-4`). */
export const space = {
  1: 4,
  2: 8,
  3: 12,
  4: 16,
  5: 20,
  6: 24,
  8: 32,
  12: 48,
  16: 64,
} as const;

/** Corners: chips and badges, inputs and stills, cards and posters, sheets and the desktop hero, buttons. */
export const radius = { xs: 6, sm: 10, md: 14, lg: 24, pill: 9999 } as const;

export const size = {
  /** Smallest touch target (`touch`). */
  touch: 44,
  /** The large button of the hero and title pages (`btn lg`). */
  button: 52,
  /** Buttons and chips on TV (`.tv .btn`); nothing focusable on TV is smaller than 64. */
  tvButton: 84,
  ring: 3,
  tvRing: 4,
} as const;

/** TV safe area: nothing but the focus glow crosses it. */
export const tvSafe = { x: 96, y: 54 } as const;

/**
 * Milliseconds, all on `easing`. Motion runs on transform and opacity only (principle 7). `page`: an Android Stack
 * page move (apps/app/plugins/page-speed.js writes it into the native tweens; keep the two equal); `landed`: the
 * longest a shell waits for a page's transitionEnd before it treats the move as over.
 */
export const duration = { press: 120, focusMove: 180, sheet: 240, page: 200, landed: 500 } as const;
export const easing = "cubic-bezier(.2,.8,.2,1)";

/** Focus scale: TV cards (`tvf`) 1.08, TV buttons (`tvfocus`) 1.06. */
export const focusScale = { card: 1.08, button: 1.06, row: 1.03 } as const;

/**
 * Where a cropped wide backdrop keeps its focus, from the top (0..1): faces sit in the upper third, so a hero crops
 * the bottom first (`object-position: center 33%`). One value for every hero, stage and title header.
 */
export const heroFocusY = 0.33;

export const opacity = { disabled: 0.4, scanline: 0.18 } as const;

/**
 * Content max width on desktop, and the page gutter by window width (phone `space-4`, tablet `space-6`, desktop
 * `space-12`); with `tv`, the TV safe area's `tvSafe.x`.
 */
export const maxContent = isTV ? 1920 - 2 * tvSafe.x : 1600;
export const gutter = (width: number, tv = false) => (tv ? tvSafe.x : sidePad(width));

type Weight = 400 | 700 | 800;
/**
 * fontFamily for a weight of Atkinson Hyperlegible Next (files in fonts.ts; RN cannot synthesise weights). On the
 * web the faces come from apps/app/public/index.html, then its size-adjusted fallbacks, so a late font never
 * reflows the page.
 */
export const font = (weight: Weight) =>
  isWeb
    ? `Atkinson-${weight}, Atkinson-${weight}-fallback, Atkinson-${weight}-fallback-wide, system-ui, sans-serif`
    : `Atkinson-${weight}`;
/** Atkinson Hyperlegible Mono 500: times, codes and technical data. */
export const mono = `AtkinsonMono-500${isWeb ? ", ui-monospace, monospace" : ""}`;

const role = (fontSize: number, lineHeight: number, weight: Weight, extra?: TextStyle): TextStyle => ({
  fontFamily: font(weight),
  fontSize,
  lineHeight,
  color: color.cream,
  ...extra,
});
const track = (em: number, px: number) => ({ letterSpacing: em * px });

/** The text roles of tokens.json, by their design names (`title-1` is `t1`). TV roles never go below 22px. */
const roles = {
  display: role(72, 74, 800, track(-0.02, 72)),
  displaySm: role(36, 38, 800, track(-0.015, 36)),
  t1: role(32, 38, 800),
  t2: role(22, 28, 700),
  t3: role(17, 22, 700),
  bodyLg: role(17, 26, 400),
  body: role(15, 22, 400),
  label: role(15, 20, 700),
  caption: role(13, 18, 400),
  overline: role(12, 16, 700, { ...track(0.14, 12), textTransform: "uppercase" }),
  mono: { fontFamily: mono, fontSize: 13, lineHeight: 18, color: color.cream, fontVariant: ["tabular-nums"] },
  tvHero: role(72, 76, 800),
  tvTitle: role(36, 44, 700),
  tvBody: role(26, 36, 400),
  tvLabel: role(24, 30, 700),
  tvCaption: role(22, 28, 400),
} satisfies Record<string, TextStyle>;

/** On the Android TV build a phone role takes its TV size. */
const tv = (phone: TextStyle, tvRole: TextStyle): TextStyle => (isTV ? { ...phone, ...tvRole } : phone);

export const type = {
  ...roles,
  /** Read from the sofa: every phone role takes its TV size, so nothing on the Android TV build is below 22px. */
  body: tv(roles.body, roles.tvBody),
  bodyLg: tv(roles.bodyLg, roles.tvBody),
  t1: tv(roles.t1, roles.tvTitle),
  t2: tv(roles.t2, { fontSize: 28, lineHeight: 34 }),
  t3: tv(roles.t3, roles.tvLabel),
  label: tv(roles.label, roles.tvLabel),
  caption: tv(roles.caption, roles.tvCaption),
  overline: tv(roles.overline, { fontSize: 22, lineHeight: 28 }),
  mono: tv(roles.mono, { fontSize: 22, lineHeight: 28 }),
  /** Short names the screens use for design roles: page title (t1), section (t2), meta line, button label. */
  pageTitle: tv(roles.t1, roles.tvTitle),
  section: tv(roles.t2, roles.tvTitle),
  meta: tv({ ...roles.caption, color: color.sand }, { ...roles.tvCaption, color: color.sand }),
  button: tv(roles.label, roles.tvLabel),
} as const;

/**
 * A top-bar tab (`topnav`): label, pill height, padding and the gap between tabs. On TV it is a TV button (`tvLabel`,
 * `tvButton` high), the size of Search, Wünsche and the avatar beside it; elsewhere the 44px `label` pill.
 */
export const navTab = (onTV = isTV) =>
  onTV
    ? { text: roles.tvLabel, minHeight: size.tvButton, paddingHorizontal: 32, gap: space[3] }
    : { text: roles.label, minHeight: size.touch, paddingHorizontal: 14, gap: space[1] };
