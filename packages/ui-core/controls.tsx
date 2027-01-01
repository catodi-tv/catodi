// Small controls of the design system: Chip (filter), LangChip, Badge, Avatar, Menu, Toast, RequestStatus and the
// LanguageTable. Each follows its components/<Name>/README.md; screens pass words, never colours.
import { type ComponentRef, type ReactNode, useEffect, useRef, useState } from "react";
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
  type ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useMountFocus } from "./forms.tsx";
import { Icon } from "./icon.tsx";
import type { IconName } from "./icons.ts";
import { linkPress } from "./link.ts";
import { chipLook, color, shadow, stateFill } from "./palette.ts";
import { Focusable, finePointer, glass, Modal, onStage, type PressState } from "./parts.tsx";
import {
  FILTER_FROM,
  filterSections,
  menuFocusRow,
  menuPlace,
  menuStep,
  rowEdges,
  sameEdges,
  sheetFoot,
} from "./rules.ts";
import { font, isTV, isWeb, radius, size, space, type } from "./tokens.ts";

/**
 * A filter chip (`chip`): a toggle (owner, 13 Dec 2026). On: cream fill, ink text and a check in an ink disc; off: an
 * outline and an empty ring. Never amber; the disc is there in both states, so nothing moves. Focus (`Focusable`'s
 * ring, TV scale) comes on top and keeps the on/off look (`chipLook`).
 */
/**
 * `focus`: takes the remote's focus when it appears (TV). Without `on` the chip is no toggle: the off look without the
 * ring, a real link with `href` (a genre on a details page), else a button (a suggested search).
 */
export function Chip({
  label,
  on: state,
  onPress,
  focus,
  href,
}: {
  label: string;
  on?: boolean;
  onPress: () => void;
  focus?: boolean;
  href?: string;
}) {
  const on = !!state;
  const plain = state === undefined;
  const look = chipLook(on, {});
  const disc = isTV ? 30 : 20;
  return (
    <Focusable
      hasTVPreferredFocus={focus}
      role={href ? "link" : "button"}
      aria-pressed={state}
      aria-label={label}
      {...(isWeb && href ? ({ href } as object) : {})}
      onPress={linkPress(href, onPress)}
      style={(s: PressState) => [
        styles.chip,
        plain && styles.chipLink,
        { backgroundColor: chipLook(on, s).fill, borderColor: look.border },
      ]}
    >
      {plain ? null : (
        <View
          style={[
            styles.chipMark,
            { width: disc, height: disc, backgroundColor: look.mark, borderColor: look.ring },
            on && { borderWidth: 0 },
          ]}
        >
          {on ? <Icon name="check" size={isTV ? 26 : 18} tint={color.cream} /> : null}
        </View>
      )}
      <Text style={[isTV ? type.tvLabel : styles.chipText, { color: look.ink }]}>{label}</Text>
    </Focusable>
  );
}

/** A wrapped group of chips with its accessible name. */
export const Chips = ({ label, children }: { label: string; children: ReactNode }) => (
  <View role="group" aria-label={label} style={styles.chips}>
    {children}
  </View>
);

/**
 * Language chips on cards (`lang`): two-letter codes in caps, the viewer's own languages `mine`, at most three and
 * then "+N". Read-only labels.
 */
export function LangChips({
  codes,
  mine = [],
  more = 0,
}: {
  codes: readonly string[];
  mine?: readonly string[];
  /** Languages beyond `codes` the server only counted. */
  more?: number;
}) {
  const shown = codes.slice(0, 3);
  const rest = codes.length - shown.length + more;
  return (
    <View style={styles.langs}>
      {shown.map((c) => {
        const own = mine.includes(c);
        return (
          <View key={c} style={[styles.lang, own && { borderColor: color.sand }]}>
            <Text style={[styles.langText, { color: own ? color.cream : color.sand }]}>{c.toUpperCase()}</Text>
          </View>
        );
      })}
      {rest > 0 ? <Text style={[styles.langText, { color: color.sand }]}>+{rest}</Text> : null}
    </View>
  );
}

export type BadgeKind = "plain" | "new" | "requested" | "count";

/** A status badge, always a word (or the count of the managers' queue, in amber). */
export function Badge({ label, kind = "plain" }: { label: string; kind?: BadgeKind }) {
  const ink =
    kind === "new"
      ? color.available
      : kind === "requested"
        ? color.requested
        : kind === "count"
          ? color.onAmber
          : color.cream;
  return (
    <View
      style={[
        styles.badge,
        kind === "count" && styles.count,
        (kind === "new" || kind === "requested") && { backgroundColor: color.ink0 },
      ]}
    >
      <Text style={[styles.badgeText, { color: ink }]}>{label}</Text>
    </View>
  );
}

const avatars = [color.avatar1, color.avatar2, color.avatar3, color.avatar4] as const;

/** The ground of the n-th profile's avatar (four, then round again). */
export const avatarColor = (n: number) => avatars[((n % 4) + 4) % 4] as string;

/** A profile's initial on its colour; pass `onPress` and `label` when it opens something. */
export function Avatar({
  name,
  index = 0,
  small = false,
  label,
  open,
  onPress,
}: {
  name: string;
  index?: number;
  small?: boolean;
  label?: string;
  /** Its menu is open. */
  open?: boolean;
  onPress?: () => void;
}) {
  const d = isTV ? size.tvButton : small ? 32 : 40;
  const face = (
    <View style={[styles.avatar, { width: d, height: d, borderRadius: d / 2, backgroundColor: avatarColor(index) }]}>
      <Text style={[type.label, { color: color.onAvatar, fontSize: small ? 14 : isTV ? 32 : 15 }]}>
        {name.trim().charAt(0).toUpperCase() || "?"}
      </Text>
    </View>
  );
  return onPress ? (
    <Focusable
      accessibilityRole="button"
      aria-label={label ?? name}
      aria-expanded={open}
      onPress={onPress}
      style={(s: PressState) => [styles.avatarHit, { backgroundColor: stateFill("transparent", color.cream, s) }]}
    >
      {face}
    </Focusable>
  ) : (
    face
  );
}

export type MenuItem = {
  label: string;
  /** A second line under the label ("nur Schilder", "für Hörgeschädigte"). */
  sub?: string;
  /** Extra facts at the row's end, in sand ("AC3 · 6 ch"). */
  detail?: string;
  icon?: IconName;
  selected?: boolean;
  /** A destructive item ("Gefällt mir nicht"): icon and label in `danger`, last after a divider (MenuItem). */
  danger?: boolean;
  onPress: () => void;
};
export type MenuSection = { title?: string; items: readonly MenuItem[] };

/** Row height of a menu item: 48, TV 72. */
const MI = isTV ? 72 : 48;

/** How far a menu's list fades out where more rows follow. */
const FADE = isTV ? 72 : 40;

/**
 * A floating Menu on `glass-layer` with the `float` shadow (README build default 3). Sections with an overline head
 * that sticks while the menu scrolls; items with `selected` are single-choice radios (glow-fill plus an amber check),
 * the others actions; `sub` is a second line. As tall as its container lets it be (TV: seven rows), scrolling inside
 * and fading out where more rows follow. With `filter` (its label, "Sprache suchen") and 12 rows or more, a filter
 * field sits on top, focused on open where there is a keyboard; never on TV. Placement is the caller's.
 */
export function Menu({
  label,
  sections,
  note,
  filter,
  lead,
  dividers = false,
}: {
  label: string;
  sections: readonly MenuSection[];
  /** Hairlines between the sections instead of a plain gap (the Music track menus, MusicCoreTrackItems). */
  dividers?: boolean;
  /** A line above the first section ("Signed in as …" in the account menu). */
  lead?: string;
  /** A caption under a hairline at the foot ("Gemerkt für …" in the player's track menus). */
  note?: string;
  filter?: string;
}) {
  const [query, setQuery] = useState("");
  const rows = sections.reduce((n, s) => n + s.items.length, 0);
  const filtering = !!filter && !isTV && rows >= FILTER_FROM;
  const shown = filtering ? filterSections(sections, query) : sections;
  const field = useMountFocus(filtering && finePointer());
  // Where the list stands: state changes only at an end (rules.ts rowEdges), not with every scroll event.
  const pos = useRef({ y: 0, view: 0, content: 0 });
  const [edges, setEdges] = useState({ start: true, end: true });
  const moved = (next: Partial<typeof pos.current>) => {
    const p = Object.assign(pos.current, next);
    const now = rowEdges(p.y, p.view, p.content);
    setEdges((was) => (sameEdges(was, now) ? was : now));
  };
  const sticky: number[] = [];
  const body: ReactNode[] = [];
  // TV: the remote's focus moves into the menu when it opens, on its selected row (APP-12).
  const focusAt = isTV ? menuFocusRow(shown) : -1;
  let row = 0;
  shown.forEach((s, i) => {
    if (s.title) {
      sticky.push(body.length);
      body.push(
        // A sticky header must be a View: ScrollView moves the child's style to its wrapper and renders the child with
        // none, so a Text here lost its colour and showed default black on Android.
        <View key={`h:${s.title}`} style={styles.menuHead}>
          <Text style={[type.overline, { color: color.sand }]}>{s.title}</Text>
        </View>,
      );
    }
    for (const it of s.items)
      body.push(
        <MenuRow
          key={`${s.title ?? ""}:${it.label}:${it.sub ?? ""}:${body.length}`}
          it={it}
          focus={row++ === focusAt}
        />,
      );
    if (i < shown.length - 1)
      body.push(<View key={`g:${body.length}`} style={dividers ? styles.menuDivider : styles.menuGap} />);
  });
  // A sticky head covers the rows above it: no fade over the head.
  const fade = { start: edges.start || sticky.length ? 0 : FADE, end: edges.end ? 0 : FADE };
  return (
    <View
      style={[styles.menu, glass("layer"), isTV && { maxHeight: 7 * (MI + 2) + 20 }]}
      {...((isWeb ? { onKeyDownCapture: menuKeys } : {}) as object)}
    >
      {lead ? <Text style={[type.meta, styles.menuLead]}>{lead}</Text> : null}
      {filtering ? (
        <TextInput
          aria-label={filter}
          placeholder={filter}
          placeholderTextColor={color.dust}
          value={query}
          onChangeText={setQuery}
          ref={field}
          style={styles.filter}
        />
      ) : null}
      {/* The menu is its rows: a text field is none of its children (axe aria-required-children). */}
      <View role="menu" aria-label={label} style={styles.menuList}>
        <ScrollView
          style={styles.menuScroll}
          stickyHeaderIndices={sticky}
          contentContainerStyle={styles.menuBody}
          // Android hides the bar at rest, so rows under the fold looked cut off rather than scrollable.
          persistentScrollbar={!isTV}
          fadingEdgeLength={fade}
          scrollEventThrottle={64}
          onScroll={(e) => moved({ y: e.nativeEvent.contentOffset.y })}
          onLayout={(e) => moved({ view: e.nativeEvent.layout.height })}
          onContentSizeChange={(_, content) => moved({ content })}
        >
          {body}
        </ScrollView>
        {fade.start ? <MoreRows side="top" /> : null}
        {fade.end ? <MoreRows side="bottom" /> : null}
      </View>
      {note ? <Text style={[type.meta, styles.menuNote]}>{note}</Text> : null}
    </View>
  );
}

function MenuRow({ it, focus }: { it: MenuItem; focus: boolean }) {
  const radio = it.selected !== undefined;
  return (
    <Focusable
      hasTVPreferredFocus={focus}
      role={(radio ? "menuitemradio" : "menuitem") as "menuitem"}
      aria-checked={radio ? it.selected : undefined}
      aria-label={[it.label, it.sub, it.detail].filter(Boolean).join(", ")}
      onPress={it.onPress}
      // TV: the ring sits inside the row; outside, the menu's scroll cut it to a hairline (ATV-16).
      focusInside={isTV}
      style={(st: PressState) => [
        styles.mi,
        { backgroundColor: stateFill(it.selected ? color.glowFill : "transparent", color.cream, st) },
        isTV && st.focused && styles.miTv,
      ]}
    >
      {radio ? (
        <View style={styles.ck}>
          {it.selected ? <Icon name="check" tint={isTV ? color.cream : color.amber} /> : null}
        </View>
      ) : it.icon ? (
        <Icon name={it.icon} tint={it.danger ? color.danger : color.sand} />
      ) : null}
      <View style={styles.grow}>
        <Text style={[type.button, it.danger && { color: color.danger }]}>{it.label}</Text>
        {it.sub ? <Text style={type.meta}>{it.sub}</Text> : null}
      </View>
      {it.detail ? <Text style={type.meta}>{it.detail}</Text> : null}
    </Focusable>
  );
}

/** More rows this way: the list fades out (Android fades the rows themselves, `fadingEdgeLength`) under an arrow. */
const MoreRows = ({ side }: { side: "top" | "bottom" }) => (
  <View
    aria-hidden
    pointerEvents="none"
    style={[
      styles.menuMore,
      { [side]: 0, justifyContent: side === "top" ? "flex-start" : "flex-end" },
      Platform.OS !== "android" &&
        ({ backgroundImage: `linear-gradient(to ${side}, ${color.ink2}00, ${color.ink2})` } as ViewStyle),
    ]}
  >
    <Icon name={side === "top" ? "up" : "down"} size={isTV ? 28 : 18} tint={color.sand} />
  </View>
);

/**
 * The keys of a menu (rules.ts menuStep; web, as TV moves with the D-pad). Heard on the way down (capture): a text
 * field keeps every key to itself, so the arrows never left the filter.
 */
function menuKeys(e: { key: string; target: unknown; currentTarget: unknown; preventDefault: () => void }) {
  const items = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>('[role^="menuitem"]')];
  const ticked = (e.target as HTMLInputElement).value
    ? -1
    : items.findIndex((i) => i.getAttribute("aria-checked") === "true");
  const next = menuStep(e.key, items.indexOf(document.activeElement as HTMLElement), items.length, ticked);
  if (next === null) return;
  e.preventDefault();
  items[next]?.focus();
}

/** Where a menu opens: under its button (`x` its right edge) or at the pointer (`x` the left edge). */
export type MenuAt = {
  x: number;
  y: number;
  from: "button" | "pointer" | "touch";
  /** A button's top edge: the menu opens above it when there is no room below. */
  up?: number;
  /** The opener's width: a select's menu takes it, so it lines up with the field (APP-55). Else 300. */
  w?: number;
};

const MENU_WIDTH = isTV ? 420 : 300;

/**
 * A Menu that floats over the page (a portal, so a row's clipping never cuts it): opened on click, never on hover;
 * Esc or a click outside closes it and the focus goes back to what opened it. It opens with the focus on its ticked
 * row, else the first (or in its filter field); ↑ / ↓ move, Enter picks; picking an item closes it first. As tall as
 * the window has room for. Below 768 px it is a bottom sheet. `at` null is closed.
 */
export function MenuPopover({
  label,
  sections,
  at: opened,
  onClose,
  note,
  filter,
  lead,
  dividers,
}: {
  label: string;
  sections: readonly MenuSection[];
  lead?: string;
  /** See Menu. */
  dividers?: boolean;
  at: MenuAt | null;
  onClose: () => void;
  note?: string;
  /** The filter field's label for long track menus (see Menu). */
  filter?: string;
}) {
  const win = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [height, setHeight] = useState(0);
  const box = useRef<ComponentRef<typeof View>>(null);
  useEffect(() => {
    const el = isWeb && opened ? (box.current as unknown as HTMLElement | null) : null;
    if (!el || el.contains(document.activeElement)) return;
    (
      el.querySelector<HTMLElement>('[aria-checked="true"]') ?? el.querySelector<HTMLElement>('[role^="menuitem"]')
    )?.focus();
  }, [opened]);
  if (!opened) return null;
  // Openers measure in window dp; the popover is laid out on the TV stage.
  const at = {
    ...opened,
    x: onStage(opened.x),
    y: onStage(opened.y),
    up: opened.up === undefined ? undefined : onStage(opened.up),
    w: opened.w === undefined ? undefined : onStage(opened.w),
  };
  const sheet = win.width < 768 || at.from === "touch";
  const w = at.w ?? MENU_WIDTH;
  const { left, top } = menuPlace(at, { w, h: height }, { w: win.width, h: win.height }, space[4]);
  const closing = sections.map((sec) => ({
    ...sec,
    items: sec.items.map((it) => ({
      ...it,
      onPress: () => {
        onClose();
        it.onPress();
      },
    })),
  }));
  return (
    // The web's Modal is itself a role="dialog" (react-native-web): it takes the name too, or axe flags it.
    <Modal transparent visible onRequestClose={onClose} animationType="none" {...({ "aria-label": label } as object)}>
      <View
        ref={box}
        style={
          sheet
            ? // A strip of the page stays above it, to tap the sheet away.
              [
                styles.sheet,
                sheetFoot(insets.bottom, space[2]),
                { maxHeight: win.height - insets.top - insets.bottom - space[16] },
              ]
            : [styles.pop, { left, top, width: w, maxHeight: win.height - 2 * space[4], opacity: height ? 1 : 0 }]
        }
        onLayout={(e) => setHeight(e.nativeEvent.layout.height)}
      >
        <Menu label={label} sections={closing} note={note} filter={filter} lead={lead} dividers={dividers} />
      </View>
      <Pressable
        accessible={false}
        focusable={false}
        tabIndex={-1}
        onPress={onClose}
        style={[StyleSheet.absoluteFill, sheet && { backgroundColor: color.veil }]}
      />
    </Modal>
  );
}

/**
 * A Dialog (README build default 6): a `glass-layer` panel, 480px wide, centred over the page with `veil` behind;
 * below 768 px a bottom sheet. Esc or a click on the veil calls `onClose`; Enter outside a button calls `onEnter`
 * (the dialog's primary). Focus stays inside while it is open. `label` names it for screen readers.
 */
export function Dialog({
  label,
  onClose,
  onEnter,
  width = 480,
  children,
}: {
  label: string;
  onClose: () => void;
  onEnter?: () => void;
  width?: number;
  children: ReactNode;
}) {
  const win = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const sheet = !isTV && win.width < 768;
  const keys = isWeb
    ? {
        onKeyDown: (e: KeyboardEvent) => {
          if (e.key !== "Enter" || !onEnter) return;
          if ((e.target as HTMLElement).closest?.('button,a,input,textarea,[role="button"],[role="link"]')) return;
          e.preventDefault();
          onEnter();
        },
      }
    : {};
  return (
    // The web's Modal is itself a role="dialog" (react-native-web): it takes the name too, or axe flags it.
    <Modal transparent visible onRequestClose={onClose} animationType="none" {...({ "aria-label": label } as object)}>
      <Pressable
        accessible={false}
        focusable={false}
        tabIndex={-1}
        onPress={onClose}
        style={[StyleSheet.absoluteFill, { backgroundColor: color.veil }]}
      />
      <View style={[styles.dialogPlace, sheet && styles.dialogSheetPlace]} pointerEvents="box-none">
        <View
          role="dialog"
          aria-modal
          aria-label={label}
          style={[
            styles.dialog,
            glass("layer"),
            sheet ? [styles.dialogSheet, sheetFoot(insets.bottom)] : { width, maxWidth: "92%" },
          ]}
          {...(keys as object)}
        >
          {children}
        </View>
      </View>
    </Modal>
  );
}

/**
 * A Toast: one short sentence on a floating pill, announced to screen readers. `danger` is an error (danger ink).
 * Placement is the caller's.
 */
export const Toast = ({ text, icon, danger = false }: { text: string; icon?: IconName; danger?: boolean }) => (
  <View role="status" aria-live="polite" style={styles.toast}>
    {icon ? <Icon name={icon} tint={danger ? color.danger : color.available} /> : null}
    <Text style={[type.button, styles.toastText, danger && { color: color.danger }]}>{text}</Text>
  </View>
);

/** The five phases of a request: requested, searching, downloading, importing, available. */
export const REQUEST_STEPS = 5;

/**
 * RequestStatus: the segmented blue bar (`steps`, `done` of five filled) and the one sentence under it. `available`
 * turns it green, `failed` (declined or failed) shows the reason in danger. Actions (Watch, Retry) are the caller's.
 */
export function RequestStatus({
  done,
  text,
  state = "progress",
}: {
  done: number;
  text: string;
  /** "ended": withdrawn, a neutral line without the bar. */
  state?: "progress" | "available" | "failed" | "ended";
}) {
  const ink =
    state === "available"
      ? color.available
      : state === "failed"
        ? color.danger
        : state === "ended"
          ? color.dust
          : color.requested;
  return (
    <View style={styles.status}>
      {state === "failed" || state === "ended" ? null : (
        <View style={styles.steps} aria-hidden>
          {Array.from({ length: REQUEST_STEPS }, (_, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: fixed steps
            <View key={i} style={[styles.step, i < done && { backgroundColor: ink }]} />
          ))}
        </View>
      )}
      <View style={styles.statusLine}>
        <View style={[styles.dot, { backgroundColor: ink }]} />
        <Text style={[type.caption, { color: ink, fontWeight: "700", flexShrink: 1 }]}>{text}</Text>
      </View>
    </View>
  );
}

export type LanguageRow = {
  key: string;
  /** The language in its own language, then the edition ("Deutsch · Director's Cut"). */
  title: string;
  /** Version facts or, for a series, the coverage ("8 von 10 Folgen auf Deutsch"). */
  detail?: string;
  /** A language that can be requested: the dashed blue row. */
  request?: boolean;
};

/**
 * The LanguageTable of the title page: one radio row per copy and edition, dashed blue rows for languages to
 * request, and `note` ("progress is shared across languages") under it.
 */
export function LanguageTable({
  label,
  rows,
  value,
  onSelect,
  onRequest,
  note,
}: {
  label: string;
  rows: readonly LanguageRow[];
  value: string | null;
  onSelect: (key: string) => void;
  onRequest: (key: string) => void;
  note?: string;
}) {
  return (
    <View style={styles.ltab}>
      <View role="radiogroup" aria-label={label}>
        {rows.map((r, i) => {
          const on = !r.request && r.key === value;
          return (
            <Focusable
              key={r.key}
              role={r.request ? "button" : "radio"}
              aria-checked={r.request ? undefined : on}
              aria-label={r.detail ? `${r.title}, ${r.detail}` : r.title}
              onPress={() => (r.request ? onRequest(r.key) : onSelect(r.key))}
              scale={1.03}
              style={(s: PressState) => [
                styles.lrow,
                i === 0 && { borderTopWidth: 1 },
                r.request && styles.lrowRequest,
                { backgroundColor: stateFill("transparent", r.request ? color.requested : color.cream, s) },
              ]}
            >
              {r.request ? (
                <Icon name="plus" tint={color.requested} />
              ) : (
                <View style={[styles.radio, on && styles.radioOn]} />
              )}
              <View style={styles.grow}>
                <Text style={[type.label, r.request && { color: color.requested }]}>{r.title}</Text>
                {r.detail ? <Text style={type.meta}>{r.detail}</Text> : null}
              </View>
            </Focusable>
          );
        })}
      </View>
      {note ? <Text style={type.meta}>{note}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  chip: {
    minHeight: isTV ? size.tvButton : 36,
    paddingLeft: isTV ? 20 : 8,
    paddingRight: isTV ? 32 : 14,
    borderRadius: radius.pill,
    borderWidth: 2,
    flexDirection: "row",
    alignItems: "center",
    gap: isTV ? 12 : 6,
  },
  chipLink: { paddingLeft: isTV ? 32 : 14 },
  chipMark: { borderRadius: radius.pill, borderWidth: 2, alignItems: "center", justifyContent: "center" },
  chipText: { ...type.label, fontSize: 14, lineHeight: 18 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: isTV ? 20 : space[2] },
  langs: { flexDirection: "row", gap: space[1], alignItems: "center" },
  lang: {
    height: isTV ? 32 : 22,
    paddingHorizontal: isTV ? 10 : 6,
    borderRadius: isTV ? 8 : radius.xs,
    borderWidth: 1,
    borderColor: color.line,
    justifyContent: "center",
  },
  langText: { ...type.label, fontSize: isTV ? 22 : 12, lineHeight: isTV ? 28 : 16, letterSpacing: 0.72 },
  badge: {
    minHeight: 22,
    paddingHorizontal: space[2],
    borderRadius: radius.xs,
    backgroundColor: color.ink2,
    justifyContent: "center",
    alignSelf: "flex-start",
  },
  count: {
    minWidth: 22,
    borderRadius: radius.pill,
    backgroundColor: color.amber,
    alignItems: "center",
    paddingHorizontal: 6,
  },
  badgeText: { ...type.label, fontSize: isTV ? 22 : 12, lineHeight: isTV ? 28 : 16 },
  avatar: { alignItems: "center", justifyContent: "center" },
  avatarHit: {
    minWidth: size.touch,
    minHeight: size.touch,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.pill,
  },
  menu: {
    flexShrink: 1,
    borderRadius: radius.lg,
    padding: 10,
    boxShadow: shadow.float,
    gap: space[2],
    overflow: "hidden",
  },
  menuList: { flexShrink: 1 },
  // The arrows bring a row clear of the fade and of the sticky head.
  menuScroll: { flexGrow: 0, flexShrink: 1, ...(isWeb ? ({ scrollPaddingBlock: FADE } as ViewStyle) : {}) },
  menuMore: { position: "absolute", left: 0, right: 0, height: FADE, alignItems: "center" },
  menuBody: { gap: 2 },
  menuGap: { height: space[2] },
  menuDivider: { height: 1, marginVertical: space[1], marginHorizontal: space[2], backgroundColor: color.line },
  filter: {
    minHeight: 44,
    paddingHorizontal: 14,
    borderRadius: radius.pill,
    backgroundColor: color.ink3,
    boxShadow: `inset 0 0 0 1.5px ${color.line}`,
    color: color.cream,
    fontFamily: font(400),
    fontSize: 15,
  },
  pop: { position: "absolute", width: MENU_WIDTH, maxWidth: "92%", zIndex: 1 },
  dialogPlace: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  dialogSheetPlace: { justifyContent: "flex-end" },
  // A longer dialog scrolls (its ScrollView shrinks) instead of running off the screen at both ends.
  dialog: { maxHeight: "92%", borderRadius: radius.lg, overflow: "hidden", boxShadow: shadow.float },
  dialogSheet: { width: "100%", borderBottomLeftRadius: 0, borderBottomRightRadius: 0 },
  // `bottom` comes from sheetFoot (above the navigation bar).
  sheet: { position: "absolute", left: space[2], right: space[2], zIndex: 1 },
  menuLead: { paddingHorizontal: 14, paddingTop: space[2] },
  menuNote: { borderTopWidth: 1, borderColor: color.line, paddingHorizontal: 14, paddingTop: space[2] },
  // Sticky: a solid ground, so rows scroll under the head, not through it.
  menuHead: { paddingHorizontal: 14, paddingTop: space[2], paddingBottom: space[1], backgroundColor: color.ink2 },
  mi: {
    minHeight: isTV ? 72 : 48,
    paddingHorizontal: isTV ? 22 : 14,
    flexDirection: "row",
    alignItems: "center",
    gap: space[3],
    borderRadius: 12,
  },
  miTv: { backgroundColor: color.ink3, boxShadow: `inset 0 0 0 4px ${color.amber}` },
  ck: { width: 20 },
  grow: { flex: 1, minWidth: 0 },
  toast: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: space[3],
    paddingHorizontal: 18,
    borderRadius: radius.md,
    backgroundColor: color.ink3,
    boxShadow: shadow.float,
    alignSelf: "flex-start",
    maxWidth: "100%",
  },
  toastText: { flexShrink: 1 },
  status: { gap: space[2] },
  steps: { flexDirection: "row", gap: 6 },
  step: { flex: 1, height: 4, borderRadius: 2, backgroundColor: color.line },
  statusLine: { flexDirection: "row", alignItems: "center", gap: 6 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  ltab: { gap: space[3] },
  lrow: {
    minHeight: isTV ? size.tvButton : 56,
    flexDirection: "row",
    alignItems: "center",
    gap: space[3],
    paddingHorizontal: space[1],
    paddingVertical: space[2],
    borderBottomWidth: 1,
    borderColor: color.line,
  },
  lrowRequest: {
    borderWidth: 1.5,
    borderStyle: "dashed",
    borderColor: color.requested,
    borderRadius: radius.sm,
    marginTop: space[2],
  },
  radio: { width: 20, height: 20, borderRadius: 10, borderWidth: 2, borderColor: color.dust },
  radioOn: { borderWidth: 6, borderColor: isTV ? color.cream : color.amber },
});
