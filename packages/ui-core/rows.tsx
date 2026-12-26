// The Home rhythm and title-page parts of the design round of 25 Nov (README "Home rhythm", "Title pages";
// bundle.css `secthead`, `daymark`, `arrivals`, `genre`, `gpanel`, `rank`, `boxset`, `cast`): every kind of row has
// its own shape. Screens pass words and pictures; colours come from here. Hover is the 2px sand outline, TV focus
// the scale with the bloom; nothing else moves.
import { type ComponentRef, useRef } from "react";
import { Image, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import Svg, { Text as SvgText } from "react-native-svg";
import { ART_FOOT, hoverOutline, Picture, PosterCard, type PosterCardProps, useReveal, web } from "./content.tsx";
import { Icon } from "./icon.tsx";
import { linkPress } from "./link.ts";
import { color, genreColor, shadow, stateFill } from "./palette.ts";
import { Button, Focusable, finePointer, type PressState } from "./parts.tsx";
import { decorative, focusScale, isTV, isWeb, radius, space, type } from "./tokens.ts";

const phoneWidth = (w: number) => !isTV && w < 768;
const underline = { textDecorationLine: "underline" } as const;

/** A section head (`secthead`, h2): an overline in sand and a hairline to the row's end. Groups rows on Home. */
export function SectionHead({ title, more }: { title: string; more?: { label: string; onPress: () => void } }) {
  return (
    <View style={styles.secthead}>
      <Text role="heading" aria-level={2} style={[isTV ? type.tvLabel : type.overline, { color: color.sand }]}>
        {title}
      </Text>
      <View style={styles.hair} />
      {more ? <Button label={more.label} onPress={more.onPress} variant="ghost" /> : null}
    </View>
  );
}

/**
 * A day mark (`daymark`) inside the "new" row: Heute · Diese Woche · Früher, set vertically above a hairline, so the
 * dates group the posters without a row of their own.
 */
export function DayMark({ label }: { label: string }) {
  return (
    <View style={styles.daymark}>
      <Text style={[styles.dayText, isWeb ? (styles.dayVertical as object) : styles.dayRotated]}>{label}</Text>
      <View style={styles.dayLine} />
    </View>
  );
}

/**
 * The arrivals panel (`arrivals`): the viewer's requests that arrived, as ONE compact panel with a green edge,
 * stacked mini posters (at most three), a title, one sentence and one button. Not a row. On a phone the whole panel
 * is the link (PhoneHomeMore): smaller posters, the title in bold, `short` ("3 neue Titel") and a chevron.
 */
export function ArrivalsPanel({
  posters,
  title,
  body,
  short,
  action,
}: {
  posters: readonly (string | null)[];
  title: string;
  body: string;
  /** The phone's line instead of `body`. */
  short?: string;
  action: { label: string; onPress: () => void };
}) {
  const { width } = useWindowDimensions();
  const phone = phoneWidth(width);
  const mini = isTV ? 64 : phone ? 36 : 44;
  const stack = (
    <View style={styles.stack} aria-hidden>
      {posters.slice(0, 3).map((p, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the stack has no identity
        <View key={i} style={[styles.mini, phone && styles.miniPhone, { width: mini, zIndex: 3 - i }]}>
          <Picture uri={p} ratio={2 / 3} small />
        </View>
      ))}
    </View>
  );
  if (phone)
    return (
      <Focusable
        accessibilityRole="link"
        aria-label={`${title}, ${short ?? body}, ${action.label}`}
        onPress={action.onPress}
        scale={1}
        style={(s: PressState) => [
          styles.arrivals,
          styles.arrivalsPhone,
          (s.hovered || s.pressed) && { backgroundColor: stateFill(color.ink2, color.cream, s) },
        ]}
      >
        {stack}
        <View style={styles.arrivalsText}>
          <Text style={type.label}>{title}</Text>
          <Text style={[type.caption, { color: color.sand }]}>{short ?? body}</Text>
        </View>
        <Icon name="next" tint={color.sand} />
      </Focusable>
    );
  return (
    <View role="region" aria-label={title} style={styles.arrivals}>
      {stack}
      <View style={styles.arrivalsText}>
        <Text style={isTV ? type.tvLabel : type.t3}>{title}</Text>
        <Text style={[type.body, { color: color.sand }]}>{body}</Text>
      </View>
      <Button label={action.label} onPress={action.onPress} />
    </View>
  );
}

/** Size of a genre tile: desktop 208 × 112, phone 150 × 96, TV 320 × 172. */
export const genreTileSize = (w: number) =>
  isTV ? { width: 320, height: 172 } : w < 768 ? { width: 150, height: 96 } : { width: 208, height: 112 };

/**
 * A genre tile (`genre`): the genre's fixed colour (cream text only), its name, a count and one poster peeking from
 * the corner. A link to Browse filtered by the genre.
 */
export function GenreTile({
  id,
  name,
  count,
  peek,
  href,
  onPress,
}: {
  /** The genre's ID (its colour is fixed by it). */
  id: string;
  name: string;
  /** "214 Titel". */
  count: string;
  peek?: string | null;
  href?: string;
  onPress: () => void;
}) {
  const { width } = useWindowDimensions();
  const box = genreTileSize(width);
  return (
    <Focusable
      accessibilityRole="link"
      aria-label={`${name}, ${count}`}
      {...web({ href, dataSet: { card: "" } })}
      onPress={linkPress(href, onPress)}
      scale={focusScale.card}
      style={(s: PressState) => [
        styles.genre,
        box,
        { backgroundColor: genreColor(id) },
        !isTV && (s.hovered || s.pressed) && hoverOutline,
      ]}
    >
      {peek ? (
        <Image
          source={{ uri: peek }}
          {...decorative}
          aria-hidden
          style={[styles.peek, isTV && { width: 96, right: -20, bottom: -32 }]}
        />
      ) : null}
      <Text style={[styles.gn, phoneWidth(width) && { fontSize: 19, lineHeight: 22 }, isTV && type.tvTitle]}>
        {name}
      </Text>
      <Text style={[isTV ? type.tvCaption : type.caption, styles.cream]}>{count}</Text>
    </Focusable>
  );
}

/**
 * A genre panel (`gpanel`): a tinted label block leading a poster row (one genre in depth): an overline, the genre's
 * name, the counts ("214 Titel, 38 davon ungesehen") and "Alle zeigen". The screen puts the row beside it.
 */
export function GenrePanel({
  id,
  overline,
  name,
  detail,
  more,
  href,
  onPress,
}: {
  id: string;
  overline: string;
  name: string;
  detail: string;
  more: string;
  href?: string;
  onPress: () => void;
}) {
  const { width } = useWindowDimensions();
  const box = useRef<ComponentRef<typeof View>>(null);
  // The words under the posters beside it reach this much lower.
  const reveal = useReveal(box, 72);
  return (
    <Focusable
      ref={box}
      // It stands beside its row, so it tells the page its own place.
      onFocus={reveal}
      accessibilityRole="link"
      aria-label={`${name}, ${detail}, ${more}`}
      {...web({ href })}
      onPress={linkPress(href, onPress)}
      scale={focusScale.card}
      style={(s: PressState) => [
        styles.gpanel,
        phoneWidth(width) && styles.gpanelPhone,
        { backgroundColor: genreColor(id) },
        !isTV && (s.hovered || s.pressed) && hoverOutline,
      ]}
    >
      {(s: PressState) => (
        <>
          <View style={styles.col8}>
            <Text style={[isTV ? type.tvCaption : type.overline, styles.cream]}>{overline}</Text>
            <Text style={[styles.gpanelName, isTV && type.tvTitle]}>{name}</Text>
          </View>
          <View style={styles.col4}>
            <Text style={[isTV ? type.tvCaption : type.body, styles.cream]}>{detail}</Text>
            <View style={styles.moreLine}>
              <Text style={[isTV ? type.tvLabel : type.label, (s.hovered || s.pressed) && underline]}>{more}</Text>
              <Icon name="next" tint={color.cream} size={isTV ? 30 : 20} />
            </View>
          </View>
        </>
      )}
    </Focusable>
  );
}

/**
 * A ranked card (`rank`): the top-10 position as a big outlined number beside the poster card, which is the link.
 * The number is decorative (the label says the rank).
 */
export function RankCard({ rank, label, ...card }: PosterCardProps & { rank: number }) {
  const { width } = useWindowDimensions();
  const phone = phoneWidth(width);
  const size = isTV ? 200 : phone ? 96 : 132;
  const height = card.width * 1.5;
  const font = { fontSize: size, letterSpacing: -0.06 * size };
  return (
    <View style={styles.rank}>
      <View aria-hidden style={{ marginRight: phone ? -14 : isTV ? -28 : -20 }}>
        {/* The web strokes the text itself; native has no text stroke, so the text only holds the width and an SVG
            draws the same outline over it, on the poster's bottom line. */}
        <Text
          style={[
            styles.rankN,
            font,
            { height, lineHeight: Math.round(size * 0.74) },
            isWeb ? (styles.rankStroke as object) : null,
          ]}
        >
          {rank}
        </Text>
        {isWeb ? null : (
          <Svg style={StyleSheet.absoluteFill}>
            <SvgText
              x={0}
              y={height}
              fill="none"
              stroke={color.line}
              strokeWidth={isTV ? 3 : 2}
              fontFamily={type.t1.fontFamily}
              {...font}
            >
              {String(rank)}
            </SvgText>
          </Svg>
        )}
      </View>
      <View style={styles.rankCard}>
        <PosterCard {...card} label={label ?? `${rank}. ${card.title}${card.meta ? `, ${card.meta}` : ""}`} />
      </View>
    </View>
  );
}

/** Sizes of a box set: width, fan height, poster width and the three posters' left edges. */
const boxSize = (w: number) =>
  isTV
    ? { width: 420, fan: 280, art: 156, left: [32, 132, 232] }
    : w < 768
      ? { width: 240, fan: 160, art: 88, left: [24, 76, 128] }
      : { width: 300, fan: 200, art: 112, left: [24, 94, 164] };

/**
 * A box set (`boxset`): a collection as ONE card with three fanned posters, its name, the count and years, and how
 * much of it was watched ("1 von 3 gesehen"). A link to the collection.
 */
export function BoxSet({
  title,
  meta,
  watched,
  posters,
  href,
  onPress,
}: {
  title: string;
  /** "3 Filme · 2017–2021". */
  meta: string;
  /** "1 von 3 gesehen". */
  watched?: string;
  posters: readonly (string | null)[];
  href?: string;
  onPress: () => void;
}) {
  const { width } = useWindowDimensions();
  const b = boxSize(width);
  const turn = ["-8deg", "0deg", "8deg"];
  return (
    <Focusable
      accessibilityRole="link"
      aria-label={[title, meta, watched].filter(Boolean).join(", ")}
      {...web({ href, dataSet: { card: "" } })}
      onPress={linkPress(href, onPress)}
      focusInside
      style={[styles.boxset, { width: b.width }]}
    >
      {(s: PressState) => {
        const lit = !isTV && (s.hovered || s.pressed);
        return (
          <>
            <View
              style={[
                styles.fan,
                { height: b.fan },
                lit && hoverOutline,
                isTV && s.focused && { transform: [{ scale: focusScale.card }], boxShadow: shadow.tvFocus },
              ]}
              aria-hidden
            >
              {posters.slice(0, 3).map((p, i) => (
                <View
                  // biome-ignore lint/suspicious/noArrayIndexKey: fixed fan positions
                  key={i}
                  style={[
                    styles.fanArt,
                    {
                      width: b.art,
                      left: b.left[i],
                      bottom: i === 1 ? -4 : -12,
                      zIndex: i === 1 ? 2 : 1,
                      transform: [{ rotate: turn[i] as string }],
                    },
                  ]}
                >
                  <Picture uri={p} ratio={2 / 3} />
                </View>
              ))}
            </View>
            <Text style={[isTV ? type.tvLabel : styles.ctitle, lit && underline]}>{title}</Text>
            <Text style={type.meta}>{meta}</Text>
            {watched ? (
              <Text style={[isTV ? type.tvCaption : type.caption, { color: color.dust }]}>{watched}</Text>
            ) : null}
          </>
        );
      }}
    </Focusable>
  );
}

/** Lets a double name break after its hyphen (Android broke inside the word). */
export const hyphens = (name: string) => name.replace(/-/g, "-\u200b");

/** The initials of a name: first and last word ("Alba Ferri" → "AF"). */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const first = words[0]?.[0] ?? "";
  const last = words.length > 1 ? (words[words.length - 1]?.[0] ?? "") : "";
  return (first + last).toUpperCase() || "?";
}

/** Width of a cast card: desktop 120, phone 96, TV 180. */
export const castWidth = (w: number) => (isTV ? 180 : w < 768 ? 96 : 120);

/**
 * A cast card (`cast`): the round photo, or the initials on `ink-200`; the name and the character. A link to the person
 * when `onPress` is given (the person page is a proposal), else plain.
 */
export function CastCard({
  name,
  character,
  photo,
  href,
  onPress,
}: {
  name: string;
  /** The role played ("Marta"). */
  character?: string | null;
  photo: string | null;
  href?: string;
  onPress?: () => void;
}) {
  const { width } = useWindowDimensions();
  const w = castWidth(width);
  const body = (lit: boolean, focused: boolean) => (
    <>
      <View
        style={[
          styles.ph,
          lit && hoverOutline,
          focused && { transform: [{ scale: focusScale.card }], boxShadow: shadow.tvFocus },
        ]}
        aria-hidden
      >
        {photo ? (
          <Image source={{ uri: photo }} style={StyleSheet.absoluteFill} {...decorative} />
        ) : (
          <Text style={[styles.initials, { fontSize: isTV ? 40 : w < 120 ? 22 : 28 }]}>{initials(name)}</Text>
        )}
      </View>
      <Text style={[isTV ? type.tvLabel : styles.ctitle, lit && underline]} numberOfLines={isTV ? 2 : undefined}>
        {hyphens(name)}
      </Text>
      {character ? (
        <Text style={type.meta} numberOfLines={isTV ? 2 : undefined}>
          {character}
        </Text>
      ) : null}
    </>
  );
  const label = character ? `${name}, ${character}` : name;
  if (!onPress)
    return (
      <View style={[styles.cast, { width: w }]} aria-label={label} role="group">
        {body(false, false)}
      </View>
    );
  return (
    <Focusable
      accessibilityRole="link"
      aria-label={label}
      {...web({ href, dataSet: { card: "" } })}
      onPress={linkPress(href, onPress)}
      focusInside
      style={[styles.cast, { width: w }]}
    >
      {(s: PressState) => body(!isTV && finePointer() && !!(s.hovered || s.pressed), isTV && !!s.focused)}
    </Focusable>
  );
}

const styles = StyleSheet.create({
  secthead: { flexDirection: "row", alignItems: "center", gap: space[4] },
  hair: { flex: 1, height: 1, backgroundColor: color.line },
  // A snap point of its own: else the row snaps past it to the first card, scrolled, with the back arrow over it.
  daymark: {
    width: 28,
    alignSelf: "stretch",
    alignItems: "center",
    gap: space[2],
    paddingTop: space[1],
    ...(isWeb ? ({ scrollSnapAlign: "start" } as object) : {}),
  },
  dayText: { ...type.overline, color: color.dust },
  dayVertical: { writingMode: "vertical-rl", transform: [{ rotate: "180deg" }] } as never,
  dayRotated: { width: 240, height: 28, marginVertical: 106, transform: [{ rotate: "-90deg" }], textAlign: "center" },
  dayLine: { flex: 1, width: 1, backgroundColor: color.line },
  arrivals: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: space[5],
    paddingVertical: space[4],
    paddingHorizontal: space[5],
    borderRadius: radius.md,
    backgroundColor: color.ink2,
    boxShadow: `inset 3px 0 0 ${color.available}`,
  },
  arrivalsPhone: { flexWrap: "nowrap", gap: 14, padding: 14 },
  stack: { flexDirection: "row", paddingRight: 10 },
  mini: { marginRight: -10, borderRadius: radius.sm, boxShadow: `0 0 0 3px ${color.ink2}` },
  miniPhone: { marginRight: -8 },
  arrivalsText: { flexGrow: 1, flexShrink: 1, flexBasis: 200, minWidth: 200, gap: 2 },
  genre: {
    borderRadius: radius.md,
    overflow: "hidden",
    paddingVertical: 14,
    paddingHorizontal: space[4],
    justifyContent: "space-between",
    flexShrink: 0,
  },
  gn: { ...type.t2, fontFamily: type.t1.fontFamily, fontSize: 22, lineHeight: 26, letterSpacing: -0.22 },
  cream: { color: color.cream },
  peek: {
    position: "absolute",
    right: -14,
    bottom: -22,
    width: 64,
    aspectRatio: 2 / 3,
    borderRadius: 8,
    transform: [{ rotate: "12deg" }],
    boxShadow: "0 8px 24px rgba(0,0,0,0.4)",
  },
  // On a TV wide enough for the longest genre in one line of `tvTitle` ("Dokumentarfilm").
  gpanel: {
    width: isTV ? 320 : 248,
    alignSelf: "stretch",
    borderRadius: radius.md,
    padding: 22,
    justifyContent: "space-between",
    gap: space[4],
    flexShrink: 0,
  },
  gpanelPhone: { width: "100%", alignSelf: "auto" },
  gpanelName: { ...type.t1, lineHeight: 36, letterSpacing: -0.32 },
  col8: { gap: space[2] },
  col4: { gap: space[1] },
  moreLine: { flexDirection: "row", alignItems: "center", gap: space[2] },
  // The rank is the row's snap point, not its poster: snapping to the poster hid the number at the row's start.
  rank: {
    flexDirection: "row",
    alignItems: "flex-start",
    flexShrink: 0,
    ...(isWeb ? ({ scrollSnapAlign: "start" } as object) : {}),
  },
  // Outlined everywhere (no fill), so the number reads the same on the ground and over a backdrop.
  rankN: { fontFamily: type.t1.fontFamily, color: "transparent", textAlignVertical: "bottom", zIndex: 0 },
  rankStroke: { WebkitTextStroke: `2px ${color.line}`, display: "flex", alignItems: "flex-end" } as never,
  rankCard: { zIndex: 1 },
  boxset: { gap: isTV ? space[1] : 10, flexShrink: 0 },
  fan: { ...ART_FOOT, borderRadius: radius.md, backgroundColor: color.ink1, overflow: "hidden" },
  fanArt: { position: "absolute", borderRadius: radius.md, boxShadow: "0 10px 30px rgba(0,0,0,0.55)" },
  ctitle: { ...type.label, lineHeight: 20 },
  // TV: room under the words when native scrolling brings the card in (content.tsx `cardLink`).
  cast: {
    gap: isTV ? space[1] : space[2],
    flexShrink: 0,
    ...(isTV ? { paddingBottom: space[6], marginBottom: -space[6] } : {}),
  },
  ph: {
    ...ART_FOOT,
    width: "100%",
    aspectRatio: 1,
    borderRadius: 9999,
    backgroundColor: color.ink2,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  initials: { fontFamily: type.t1.fontFamily, color: color.sand },
});
