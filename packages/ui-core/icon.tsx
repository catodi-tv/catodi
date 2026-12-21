// Icon and Logo: the design system's line icons (icons.ts) and the logo files (logos.ts) as components.

import { useId } from "react";
import { Text, type TextStyle, View } from "react-native";
import Svg, { Circle, Defs, G, Mask, Path, Rect, SvgXml } from "react-native-svg";
import { type IconName, icons } from "./icons.ts";
import { glyphSvg, iconSvg, tmdbSvg } from "./logos.ts";
import { color } from "./palette.ts";
import { font, hiddenIos, isTV } from "./tokens.ts";

/** A line icon in `color` (default cream). 20px in UI text, 24px in the player, 32px on TV. Decorative: the
 * control around it carries the label. */
export function Icon({
  name,
  size = isTV ? 32 : 20,
  tint = color.cream,
}: {
  name: IconName;
  size?: number;
  tint?: string;
}) {
  const icon: { stroke?: number; cut?: string; shapes: readonly (readonly [string, Record<string, unknown>])[] } =
    icons[name];
  const mask = `m${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const paint = icon.stroke
    ? { fill: "none", stroke: tint, strokeWidth: icon.stroke, strokeLinecap: "round", strokeLinejoin: "round" }
    : { fill: tint };
  const shapes = icon.shapes.map(([kind, attrs], i) => {
    const El = kind === "path" ? Path : kind === "circle" ? Circle : Rect;
    // biome-ignore lint/suspicious/noArrayIndexKey: fixed drawing
    return <El key={i} {...(attrs as object)} {...(paint as object)} />;
  });
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" aria-hidden {...hiddenIos}>
      {icon.cut ? (
        <>
          <Defs>
            <Mask id={mask} maskUnits="userSpaceOnUse" x={0} y={0} width={24} height={24}>
              <Rect x={0} y={0} width={24} height={24} fill="#fff" />
              <Path d={icon.cut} fill="#000" />
            </Mask>
          </Defs>
          <G mask={`url(#${mask})`}>{shapes.slice(0, -1)}</G>
          {shapes[shapes.length - 1]}
        </>
      ) : (
        shapes
      )}
    </Svg>
  );
}

/** The cat behind the CRT (`catodi-glyph.svg`). `size` is its height; the file is 72 × 90. */
export function Glyph({ size = 90, label, dim = false }: { size?: number; label?: string; dim?: boolean }) {
  return (
    <View
      aria-label={label}
      role={label ? "img" : undefined}
      aria-hidden={!label}
      style={dim ? { opacity: 0.55 } : undefined}
    >
      <SvgXml xml={glyphSvg} width={(size * 72) / 90} height={size} />
    </View>
  );
}

/** The app icon on its ink tile (`catodi-icon.svg`), square. */
export const AppIcon = ({ size = 112 }: { size?: number }) => <SvgXml xml={iconSvg} width={size} height={size} />;

/** TMDB's logo for its credit; `height` in px, the file is 273.42 × 35.52. */
export const TmdbLogo = ({ height = 16 }: { height?: number }) => (
  <View role="img" aria-label="TMDB">
    <SvgXml xml={tmdbSvg} width={(height * 273.42) / 35.52} height={height} />
  </View>
);

/** The live-type wordmark: "Cat" in amber, "odi" in cream, Atkinson 800. */
export function Wordmark({ size = 24 }: { size?: number }) {
  const style: TextStyle = {
    fontFamily: font(800),
    fontSize: size,
    lineHeight: Math.round(size * 1.2),
    color: color.cream,
    letterSpacing: -0.01 * size,
  };
  return (
    <Text style={style}>
      <Text style={{ color: color.amber }}>Cat</Text>odi
    </Text>
  );
}

/**
 * A download's progress as a ring in an icon's box (README build default 8: "Lädt · 42 %"): the track at a quarter
 * of `tint`, the done part in full. `value` null (not started): a quarter arc. Decorative like Icon.
 */
export function ProgressRing({
  value,
  size = isTV ? 32 : 20,
  tint = color.cream,
}: {
  value: number | null;
  size?: number;
  tint?: string;
}) {
  const r = 9;
  const c = 2 * Math.PI * r;
  const done = Math.min(1, Math.max(0, value ?? 0.25));
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" aria-hidden {...hiddenIos}>
      <Circle cx={12} cy={12} r={r} fill="none" stroke={tint} strokeOpacity={0.25} strokeWidth={2.4} />
      <Circle
        cx={12}
        cy={12}
        r={r}
        fill="none"
        stroke={tint}
        strokeWidth={2.4}
        strokeLinecap="round"
        strokeDasharray={`${done * c} ${c}`}
        transform="rotate(-90 12 12)"
      />
    </Svg>
  );
}
