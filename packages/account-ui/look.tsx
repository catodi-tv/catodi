// The frame of the account screens in both apps (boards SetupDesk, SignInDesk, ConnectPhone, JoinPhone, ApprovePhone,
// ProfilesDesk): a scrolling column on ink0, the card panel (`card-panel`), the logo row, the "or" line, the one h1
// and the language select of setup and join. Text wraps, never truncates: long German words and server names push
// the panel taller, not wider.
import { type Lang, languages } from "@catodi/i18n";
import {
  color,
  Focusable,
  FormScroll,
  Glyph,
  Icon,
  isTV,
  isWeb,
  type MenuAt,
  MenuPopover,
  type PressState,
  radius,
  space,
  stateFill,
  tvSafe,
  type,
  Wordmark,
} from "@catodi/ui-core";
import { type ComponentRef, type ReactNode, type RefObject, useRef, useState } from "react";
import { StyleSheet, Text, type TextStyle, useWindowDimensions, View, type ViewStyle } from "react-native";
import { config } from "./config.ts";
import { languageNames, t } from "./i18n.ts";

/** Phone layouts below 768 (the boards' phone width is 390). */
export const usePhone = () => useWindowDimensions().width < 768;

/** Desk layouts from 1024 (the apps' side-by-side breakpoint): room for the code sign-in beside the form. */
export const useDesk = () => useWindowDimensions().width >= 1024;

/**
 * A scrolling page with its content centred at `width`; `middle` centres it vertically too (sign-in). `top` is the
 * phone's top padding where a board sets it, `gap` the column's gap. `over` floats above the page and does not
 * scroll but lifts above the keyboard: the PIN card, the phone's pinned button. `keepEnd` keeps the button below the
 * one field in sight while typing (connect); `keep` keeps that block in sight instead (sign-in's button). `haze` is the board's amber CRT bloom behind the page (web), a CSS
 * radial ellipse ("50% 30% at 50% 0%", in percent of the page) and the amber's opacity at its centre.
 */
export function Frame({
  width,
  middle = false,
  top = space[12],
  gap = space[6],
  over,
  keepEnd,
  keep,
  haze,
  children,
}: {
  width: number;
  middle?: boolean;
  top?: number;
  gap?: number;
  over?: ReactNode;
  keepEnd?: boolean;
  keep?: RefObject<ComponentRef<typeof View> | null>;
  haze?: { at: string; alpha: number };
  children: ReactNode;
}) {
  const phone = usePhone();
  return (
    <FormScroll
      over={over}
      keepEnd={keepEnd}
      keep={keep}
      style={styles.fill}
      contentContainerStyle={[
        styles.content,
        middle && styles.middle,
        isWeb &&
          haze &&
          ({
            backgroundImage: `radial-gradient(ellipse ${haze.at}, ${amberAt(haze.alpha)}, ${amberAt(0)} 70%)`,
          } as ViewStyle),
        isTV
          ? { paddingHorizontal: tvSafe.x, paddingVertical: tvSafe.y }
          : { paddingHorizontal: space[4], paddingVertical: phone ? top : 72 },
      ]}
    >
      <View role="main" style={[styles.column, { maxWidth: width, gap }]}>
        {children}
      </View>
    </FormScroll>
  );
}

/** The amber at an opacity, as 8-digit hex. */
const amberAt = (alpha: number) =>
  `${color.amber}${Math.round(alpha * 255)
    .toString(16)
    .padStart(2, "0")}`;

/** The page's one heading (TV: the TV page title). */
export const H1 = ({ text, style }: { text: string; style?: TextStyle }) => (
  <Text role="heading" aria-level={1} style={[type.pageTitle, style]}>
    {text}
  </Text>
);

/** The raised card (`card-panel`): ink-200, 24px corners. */
export function Panel({ children, gap = space[5] }: { children: ReactNode; gap?: number }) {
  const phone = usePhone();
  return <View style={[styles.panel, { gap, padding: phone ? space[6] : space[8] }]}>{children}</View>;
}

/** The logo row of the sign-in card, the app's own (config `Brand`): its logo and the household's name. */
export function Brand({ server }: { server?: string }) {
  const Row = config().Brand ?? CatodiBrand;
  return <Row server={server} />;
}

/** Catodi's logo row: glyph, wordmark and the household's name (apps pass their own as config `Brand`). */
export function CatodiBrand({ server }: { server?: string }) {
  return (
    <View style={styles.brand}>
      <Glyph size={33} />
      <Wordmark size={22} />
      {/* An unnamed household's name is the product's: the wordmark says it already. */}
      {server && server !== "Catodi" ? <Text style={[type.body, styles.server]}>{server}</Text> : null}
    </View>
  );
}

/** A hairline, "or", a hairline. */
export function OrLine() {
  return (
    <View style={styles.or} aria-hidden>
      <View style={styles.hair} />
      <Text style={[type.caption, { color: color.dust }]}>{t("orDivider")}</Text>
      <View style={styles.hair} />
    </View>
  );
}

/** An overline (`over`): small capitals above a group; a TV's at its 22px floor. */
export const Over = ({ text, glow = false }: { text: string; glow?: boolean }) => (
  <Text style={[type.overline, isTV && styles.overTV, { color: glow ? color.amber : color.sand }]}>{text}</Text>
);

/**
 * The language of setup and join as a select (`field` + `input` with a chevron): it opens a Menu of the app's
 * languages under the field (a bottom sheet on phones). Its name is "Sprache: Deutsch".
 */
export function LanguageField({ value, onChange }: { value: Lang; onChange: (l: Lang) => void }) {
  const box = useRef<ComponentRef<typeof View>>(null);
  const [at, setAt] = useState<MenuAt | null>(null);
  const label = t("language");
  return (
    <View style={styles.field}>
      <Text style={type.button} aria-hidden>
        {label}
      </Text>
      <View ref={box}>
        <Focusable
          role="button"
          aria-label={`${label}: ${languageNames[value]}`}
          aria-haspopup="menu"
          aria-expanded={at !== null}
          onPress={() =>
            box.current?.measureInWindow((x, y, w, h) =>
              setAt({ x: x + w, y: y + h + space[1], up: y, w, from: "button" }),
            )
          }
          style={(s: PressState) => [styles.select, { backgroundColor: stateFill(color.ink3, color.cream, s) }]}
        >
          <Text style={[type.body, styles.grow]}>{languageNames[value]}</Text>
          <Icon name="down" size={16} tint={color.sand} />
        </Focusable>
      </View>
      <MenuPopover
        label={label}
        at={at}
        onClose={() => setAt(null)}
        sections={[
          {
            items: languages.map((l) => ({
              label: languageNames[l],
              selected: l === value,
              onPress: () => onChange(l),
            })),
          },
        ]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: color.ink0 },
  content: { flexGrow: 1, alignItems: "center" },
  middle: { justifyContent: "center" },
  column: { width: "100%" },
  panel: { backgroundColor: color.ink2, borderRadius: radius.lg, alignSelf: "stretch" },
  brand: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 10 },
  server: { color: color.sand, marginLeft: "auto", flexShrink: 1, textAlign: "right" },
  or: { flexDirection: "row", alignItems: "center", gap: space[3] },
  hair: { flex: 1, height: 1, backgroundColor: color.line },
  field: { gap: 6 },
  select: {
    minHeight: isTV ? 72 : 48,
    paddingHorizontal: space[4],
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderRadius: radius.sm,
    boxShadow: `inset 0 0 0 1.5px ${color.line}`,
  },
  grow: { flex: 1 },
  overTV: { fontSize: 22, lineHeight: 28, letterSpacing: 0.14 * 22 },
});
