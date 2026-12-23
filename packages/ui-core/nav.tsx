// Navigation (components/Navigation): the desktop and tablet top bar, the phone header and bottom tab bar, and the
// grouped sidebar of Admin and Settings. Words and routes come from the app; these only draw them.
import type { ReactNode } from "react";
import { ScrollView, StyleSheet, Text, View, type ViewStyle } from "react-native";
import { Badge } from "./controls.tsx";
import { Glyph, Icon, Wordmark } from "./icon.tsx";
import type { IconName } from "./icons.ts";
import { color, stateFill } from "./palette.ts";
import { Button, backRow, Focusable, glass, type PressState, tvLit } from "./parts.tsx";
import { backPlace } from "./rules.ts";
import { duration, easing, gutter, isTV, isWeb, navTab, radius, size, space, tvSafe, type } from "./tokens.ts";

/**
 * Back, at the one place every page and the player share (README build default 7, `backPlace`): a glass button,
 * icon-only on phones. With `safeTop` (the safe area's top inset) it floats at that place over the page; without, it
 * sits in a row laid out with `backRow`.
 */
export function BackButton({
  label,
  onPress,
  width,
  safeTop,
}: {
  label: string;
  onPress: () => void;
  width: number;
  safeTop?: number;
}) {
  const at = backPlace(width, isTV);
  const button = <Button label={label} icon="back" iconOnly={!isTV && width < 768} variant="glass" onPress={onPress} />;
  return safeTop === undefined ? (
    button
  ) : (
    <View style={{ position: "absolute", left: at.left, top: safeTop + at.top, zIndex: 2 }}>{button}</View>
  );
}

/**
 * The header's ground (README build default 2): transparent, or `glass-bar` with a 1px line under it (a shadow, so
 * nothing moves), changing in 180 ms. Only the background changes: height, content and positions stay.
 */
export function Banner({ glassy, children, style }: { glassy: boolean; children: ReactNode; style?: ViewStyle }) {
  return (
    <View role="banner" style={[styles.banner, glassy && [glass("bar"), styles.bannerLine], style]}>
      {children}
    </View>
  );
}

export type NavItem = { label: string; current: boolean; onPress: () => void; icon?: IconName; badge?: string };

/** The brand link: the glyph and the wordmark. */
function Brand({ label, onPress, small = false }: { label: string; onPress: () => void; small?: boolean }) {
  return (
    <Focusable
      accessibilityRole="link"
      aria-label={label}
      onPress={onPress}
      style={(s: PressState) => [styles.brand, { backgroundColor: stateFill("transparent", color.cream, s) }]}
    >
      <Glyph size={small ? 28 : 33} />
      <Wordmark size={small ? 21 : 24} />
    </Focusable>
  );
}

/**
 * The top bar (`topnav`, 88px): brand, the tabs (current: glass fill, `aria-current`), then `end` (language chips,
 * search, Wünsche, the avatar). With `back` (title pages, boards DeskFilm and DeskSeries) the 72px top row with
 * Back at the shared place (`backPlace`) stands where the brand and the tabs are: one way out, never tabs and Back
 * together. Transparent, so it can sit over a hero; the app's shell puts it in a `Banner`.
 */
export function TopBar({
  width,
  home,
  label,
  tabs,
  back,
  end,
}: {
  width: number;
  home: { label: string; onPress: () => void };
  /** The tabs' accessible name ("Mediathek"). */
  label: string;
  tabs: readonly NavItem[];
  back?: { label: string; onPress: () => void };
  end?: ReactNode;
}) {
  return (
    <View
      style={[
        styles.topnav,
        { paddingHorizontal: gutter(width, isTV), gap: width < 1024 ? space[4] : 36 },
        back && [styles.topnavBack, backRow(width)],
      ]}
    >
      {back ? <BackButton {...back} width={width} /> : <Brand {...home} />}
      {back ? null : (
        <View role="navigation" aria-label={label} style={styles.tabs}>
          {tabs.map((t) => (
            <Focusable
              key={t.label}
              accessibilityRole="link"
              aria-current={t.current ? "page" : undefined}
              aria-label={t.label}
              onPress={t.onPress}
              style={(s: PressState) => [
                styles.tab,
                {
                  // TV: amber is the tab the remote is on, cream the page shown (as in Tabs and Choice).
                  backgroundColor: tvLit(s)
                    ? color.amber
                    : isTV && t.current
                      ? color.cream
                      : stateFill(t.current ? color.glass : "transparent", t.current ? color.cream : color.sand, s),
                },
              ]}
            >
              {(s: PressState) => (
                <Text
                  style={[
                    tab.text,
                    { color: tvLit(s) || (isTV && t.current) ? color.onAmber : t.current ? color.cream : color.sand },
                  ]}
                >
                  {t.label}
                </Text>
              )}
            </Focusable>
          ))}
        </View>
      )}
      <View style={styles.grow} />
      <View style={styles.end}>{end}</View>
    </View>
  );
}

/** The phone header (56px): brand, then `end` (Wünsche, the avatar). */
export const PhoneHeader = ({ home, end }: { home: { label: string; onPress: () => void }; end?: ReactNode }) => (
  <View style={styles.phoneHeader}>
    <Brand {...home} small />
    <View style={styles.grow} />
    <View style={styles.end}>{end}</View>
  </View>
);

/** The phone tab bar (`tabbar`): icon over label; the current one cream with an amber icon. */
export function TabBar({
  label,
  items,
  bottomInset = 0,
}: {
  label: string;
  items: readonly NavItem[];
  bottomInset?: number;
}) {
  return (
    <View
      role="navigation"
      aria-label={label}
      style={[styles.tabbar, { paddingBottom: Math.max(space[2], bottomInset) }]}
    >
      {items.map((t) => (
        <Focusable
          key={t.label}
          accessibilityRole="link"
          aria-current={t.current ? "page" : undefined}
          aria-label={t.label}
          onPress={t.onPress}
          style={(s: PressState) => [
            styles.tabbarItem,
            { backgroundColor: stateFill("transparent", t.current ? color.cream : color.dust, s) },
          ]}
        >
          {t.icon ? <Icon name={t.icon} size={24} tint={t.current ? color.amber : color.dust} /> : null}
          <Text style={[styles.tabbarText, { color: t.current ? color.cream : color.dust }]}>{t.label}</Text>
        </Focusable>
      ))}
    </View>
  );
}

/**
 * The grouped sidebar (`side`, 248px) of Admin and Settings: a back link, the title, then sections with an
 * overline head and icon links (current: ink-300 fill), each with an optional count badge.
 */
export function SideNav({
  title,
  back,
  sections,
}: {
  title: string;
  back: { label: string; onPress: () => void };
  sections: readonly { title?: string; items: readonly NavItem[] }[];
}) {
  // TV: cream is the page shown, as in the top bar.
  const ink = (t: NavItem) => (t.current ? (isTV ? color.onAmber : color.cream) : color.sand);
  const link = (t: NavItem) => (
    <Focusable
      key={t.label}
      hasTVPreferredFocus={t.current}
      accessibilityRole="link"
      aria-current={t.current ? "page" : undefined}
      aria-label={t.badge ? `${t.label}, ${t.badge}` : t.label}
      onPress={t.onPress}
      scale={1.03}
      style={(s: PressState) => [
        styles.sideLink,
        { backgroundColor: stateFill(t.current ? (isTV ? color.cream : color.ink3) : "transparent", ink(t), s) },
      ]}
    >
      {t.icon ? <Icon name={t.icon} tint={ink(t)} /> : null}
      <Text style={[type.label, styles.grow, { color: ink(t) }]}>{t.label}</Text>
      {t.badge ? <Badge label={t.badge} kind="count" /> : null}
    </Focusable>
  );
  return (
    <ScrollView style={styles.side} contentContainerStyle={styles.sideInner}>
      <View role="navigation" aria-label={title}>
        {link({ label: back.label, current: false, onPress: back.onPress, icon: "back" })}
        <Text style={[type.t2, styles.sideTitle]}>{title}</Text>
        {sections.map((s, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: sections have no id
          <View key={i}>
            {s.title ? <Text style={[type.overline, styles.sect]}>{s.title}</Text> : null}
            {s.items.map(link)}
          </View>
        ))}
      </View>
    </ScrollView>
  );
}

const tab = navTab();

const styles = StyleSheet.create({
  brand: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: size.touch,
    paddingHorizontal: space[1],
    marginHorizontal: -space[1],
    borderRadius: radius.sm,
  },
  // alignContent: a wrapping row's line sits at the top of the 88px box by default (react-native-web), which put the
  // bar's content 10px from its top and 38px from its bottom (W9.7).
  topnav: {
    minHeight: 88,
    flexDirection: "row",
    alignItems: "center",
    alignContent: "center",
    flexWrap: "wrap",
    paddingTop: isTV ? tvSafe.y : space[2],
    paddingBottom: space[2],
  },
  topnavBack: { minHeight: 72 },
  banner: {
    backgroundColor: "transparent",
    ...((isWeb
      ? {
          transitionProperty: "background-color, box-shadow, backdrop-filter",
          transitionDuration: `${duration.focusMove}ms`,
          transitionTimingFunction: easing,
        }
      : {}) as ViewStyle),
  },
  bannerLine: { boxShadow: `0 1px 0 ${color.line}` },
  tabs: { flexDirection: "row", flexWrap: "wrap", gap: tab.gap },
  tab: {
    minHeight: tab.minHeight,
    paddingHorizontal: tab.paddingHorizontal,
    justifyContent: "center",
    borderRadius: radius.pill,
  },
  grow: { flexGrow: 1, flexShrink: 1 },
  end: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: space[3] },
  phoneHeader: { minHeight: 56, flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: space[4] },
  tabbar: {
    flexDirection: "row",
    paddingTop: 6,
    paddingHorizontal: space[2],
    backgroundColor: color.ink1,
    borderTopWidth: 1,
    borderTopColor: color.line,
  },
  tabbarItem: {
    flex: 1,
    minHeight: 52,
    alignItems: "center",
    justifyContent: "center",
    gap: 3,
    borderRadius: radius.sm,
  },
  tabbarText: { ...type.caption, fontWeight: "700", lineHeight: 16, textAlign: "center" },
  side: { width: isTV ? 480 : 248, flexGrow: 0, backgroundColor: color.ink1 },
  // TV: the words start at the safe edge (the link's own padding is 12).
  sideInner: isTV
    ? { paddingVertical: tvSafe.y, paddingLeft: tvSafe.x - space[3], paddingRight: space[4] }
    : { paddingVertical: 28, paddingHorizontal: space[4] },
  sideLink: {
    minHeight: isTV ? 72 : size.touch,
    paddingHorizontal: space[3],
    flexDirection: "row",
    alignItems: "center",
    gap: space[3],
    borderRadius: radius.sm,
  },
  sideTitle: { paddingHorizontal: space[3], paddingTop: 18, paddingBottom: isTV ? space[3] : space[1] },
  sect: { paddingTop: 18, paddingHorizontal: space[3], paddingBottom: 6, color: color.dust },
});
