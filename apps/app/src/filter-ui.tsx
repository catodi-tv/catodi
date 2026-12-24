// The filters of Browse and Discover (board DeskFilters): the Filter button, the panel at the button (a sheet below
// 768), the removable chips of what is on, and the select pills. Here too: Browse's own panel with Gesehen, Jahrzehnt,
// IMDb and Bild. Every change applies at once; the button at the foot only closes the panel.
import {
  Button,
  Chip,
  Chips,
  color,
  Focusable,
  Icon,
  isTV,
  type MenuAt,
  Modal,
  onStage,
  type PressState,
  radius,
  sheetFoot,
  size,
  space,
  stateFill,
  tvLit,
  tvSafe,
  type,
} from "@catodi/ui-core";
import { type ComponentRef, createContext, type ReactNode, useRef } from "react";
import { Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  DECADES,
  type Decade,
  type Filters,
  filterCount,
  NO_FILTERS,
  PICTURES,
  type Picture,
  RATINGS,
  toggle,
} from "./discover";
import { t } from "./i18n";

const PANEL = isTV ? 760 : 380;

/** The words of every filter value, shared by the panel's chips and the chips under the heading. */
export const filterWords = {
  seen: (s: "unwatched" | "watched") => t(s === "unwatched" ? "filterSeenUnwatched" : "filterSeenWatched"),
  decade: (d: Decade) => (d === "older" ? t("filterDecadeOlder") : t("filterDecadeValue", { d })),
  rating: (n: number) => `${t("filterRating")} ${t("filterRatingValue", { n })}`,
  picture: (p: Picture) => t(p === "4k" ? "filterPicture4k" : p === "hdr" ? "filterPictureHdr" : "filterPictureDv"),
};

/** The Filter pill: "Filter" and, when some are on, how many groups. */
export function FilterButton({ n, open, onOpen }: { n: number; open: boolean; onOpen: (at: MenuAt) => void }) {
  const box = useRef<ComponentRef<typeof View>>(null);
  return (
    <View ref={box}>
      <Focusable
        role="button"
        aria-label={n ? `${t("browseFilter")}, ${n}` : t("browseFilter")}
        aria-haspopup="dialog"
        aria-expanded={open}
        onPress={() =>
          box.current?.measureInWindow((x, y, w, h) => onOpen({ x: x + w, y: y + h + space[1], from: "button" }))
        }
        style={(s: PressState) => [
          styles.pill,
          {
            backgroundColor: tvLit(s)
              ? color.amber
              : stateFill(n ? color.cream : color.ink2, n ? color.ink0 : color.cream, s),
          },
        ]}
      >
        {(s: PressState) => (
          <>
            <Icon name="filter" size={isTV ? 28 : 16} tint={n || tvLit(s) ? color.ink0 : color.sand} />
            <Text style={[type.label, { color: n || tvLit(s) ? color.ink0 : color.cream }]}>{t("browseFilter")}</Text>
            {n ? <Text style={[type.label, { color: color.ink0, fontWeight: "700" }]}>{n}</Text> : null}
          </>
        )}
      </Focusable>
    </View>
  );
}

/** What is on, one chip each, under the heading; a tap on a chip lets go of that one value. */
export function ActiveFilters<F>({
  chips,
  set,
}: {
  chips: readonly { key: string; label: string; clear: F }[];
  set: (f: F) => void;
}) {
  if (!chips.length) return null;
  return (
    <View style={styles.active}>
      {chips.map((c) => (
        <Focusable
          key={c.key}
          role="button"
          aria-label={t("filterRemove", { label: c.label })}
          onPress={() => set(c.clear)}
          style={(s: PressState) => [
            styles.activeChip,
            { backgroundColor: tvLit(s) ? color.amber : stateFill(color.cream, color.amberHot, s) },
          ]}
        >
          <Text style={[type.label, { color: color.ink0 }]}>{c.label}</Text>
          <Icon name="close" size={isTV ? 24 : 14} tint={color.ink0} />
        </Focusable>
      ))}
    </View>
  );
}

export function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <View style={styles.group}>
      <Text style={type.label}>{label}</Text>
      <Chips label={label}>{children}</Chips>
    </View>
  );
}

/** A select pill (bundle.css `.select`): "Order  Newest added ▾"; it opens a floating menu of radios under itself. */
export function Select(props: {
  label: string;
  value: string;
  showLabel: boolean;
  open: boolean;
  onOpen: (at: MenuAt) => void;
}) {
  const box = useRef<ComponentRef<typeof View>>(null);
  return (
    <View ref={box}>
      <Focusable
        role="button"
        aria-label={`${props.label}: ${props.value}`}
        aria-haspopup="menu"
        aria-expanded={props.open}
        onPress={() =>
          box.current?.measureInWindow((x, y, w, h) => props.onOpen({ x: x + w, y: y + h + space[1], from: "button" }))
        }
        style={(s: PressState) => [
          styles.pill,
          { backgroundColor: tvLit(s) ? color.amber : stateFill(color.ink2, color.cream, s) },
        ]}
      >
        {(s: PressState) => (
          <>
            {props.showLabel ? (
              <Text style={[type.label, { color: tvLit(s) ? color.onAmber : color.dust }]}>{props.label}</Text>
            ) : null}
            <Text style={[type.label, tvLit(s) && { color: color.onAmber }]}>{props.value}</Text>
            <Icon name="down" size={isTV ? 28 : 16} tint={tvLit(s) ? color.onAmber : color.sand} />
          </>
        )}
      </Focusable>
    </View>
  );
}

/** Scrolls the panel to an offset of its content: a search field moves to the top, so what it finds shows under it. */
export const PanelScroll = createContext<(y: number) => void>(() => {});

/** The panel's frame: at the button on a desktop, a bottom sheet on a phone; `foot` stays in sight under the groups. */
export function FilterSheet({
  at,
  onClose,
  foot,
  children,
}: {
  at: MenuAt;
  onClose: () => void;
  foot: ReactNode;
  children: ReactNode;
}) {
  const win = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const sheet = win.width < 768;
  const scroller = useRef<ComponentRef<typeof ScrollView>>(null);
  const top = onStage(at.y);
  const left = Math.max(space[4], Math.min(onStage(at.x) - PANEL, win.width - PANEL - space[4]));
  return (
    // react-native-web's Modal is the dialog (role, aria-modal, focus trap, Escape); it takes the name (V12: no
    // second, nested dialog inside it).
    <Modal transparent visible onRequestClose={onClose} animationType="none" aria-label={t("browseFilter")}>
      <View
        style={
          sheet
            ? [styles.sheet, sheetFoot(insets.bottom)]
            : [styles.pop, { left, top, width: PANEL, maxHeight: win.height - top - (isTV ? tvSafe.y : space[4]) }]
        }
      >
        <View style={styles.head}>
          <Text role="heading" aria-level={2} style={type.t3}>
            {t("browseFilter")}
          </Text>
          <Button label={t("sheetClose")} icon="close" iconOnly variant="ghost" onPress={onClose} />
        </View>
        <ScrollView
          ref={scroller}
          contentContainerStyle={styles.body}
          keyboardShouldPersistTaps="handled"
          automaticallyAdjustKeyboardInsets
        >
          <PanelScroll.Provider value={(y) => scroller.current?.scrollTo({ y, animated: true })}>
            {children}
          </PanelScroll.Provider>
        </ScrollView>
        <View style={styles.foot}>{foot}</View>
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

/** Browse's panel. `matches` is what the filters leave. */
export function FilterPanel({
  at,
  filters,
  set,
  matches,
  kind,
  onClose,
}: {
  at: MenuAt | null;
  kind: "movie" | "series";
  filters: Filters;
  set: (f: Filters) => void;
  matches: number | undefined;
  onClose: () => void;
}) {
  if (!at) return null;
  return (
    <FilterSheet
      at={at}
      onClose={onClose}
      foot={
        <>
          <Button
            label={
              matches === undefined
                ? t("browseFilter")
                : t(kind === "series" ? "filterApplyShows" : "filterApplyMovies", { n: matches })
            }
            primary
            onPress={onClose}
          />
          <Button
            label={t("filterReset")}
            variant="ghost"
            onPress={() => set(NO_FILTERS)}
            disabled={!filterCount(filters)}
          />
        </>
      }
    >
      <Group label={t("filterSeen")}>
        {([undefined, "unwatched", "watched"] as const).map((s) => (
          <Chip
            key={s ?? "all"}
            label={s ? filterWords.seen(s) : t("filterSeenAll")}
            on={filters.seen === s}
            onPress={() => set({ ...filters, seen: s })}
          />
        ))}
      </Group>
      <Group label={t("filterDecade")}>
        {DECADES.map((d) => (
          <Chip
            key={d}
            label={filterWords.decade(d)}
            on={filters.decades.includes(d)}
            onPress={() => set({ ...filters, decades: toggle(filters.decades, d, DECADES) })}
          />
        ))}
      </Group>
      <Group label={t("filterRating")}>
        {([undefined, ...RATINGS] as const).map((n) => (
          <Chip
            key={n ?? "all"}
            label={n ? t("filterRatingValue", { n }) : t("filterSeenAll")}
            on={filters.rating === n}
            onPress={() => set({ ...filters, rating: n })}
          />
        ))}
      </Group>
      <Group label={t("filterPicture")}>
        {PICTURES.map((p) => (
          <Chip
            key={p}
            label={filterWords.picture(p)}
            on={filters.pictures.includes(p)}
            onPress={() => set({ ...filters, pictures: toggle(filters.pictures, p, PICTURES) })}
          />
        ))}
      </Group>
    </FilterSheet>
  );
}

const styles = StyleSheet.create({
  pill: {
    minHeight: isTV ? size.tvButton : 44,
    paddingHorizontal: isTV ? 32 : 14,
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
    borderRadius: radius.pill,
    borderWidth: 1.5,
    borderColor: color.line,
  },
  active: { flexDirection: "row", flexWrap: "wrap", gap: isTV ? space[4] : space[2] },
  activeChip: {
    minHeight: isTV ? 64 : 32,
    paddingHorizontal: isTV ? 24 : 12,
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
    borderRadius: radius.pill,
  },
  pop: {
    position: "absolute",
    zIndex: 2,
    borderRadius: radius.lg,
    backgroundColor: color.ink2,
    borderWidth: 1,
    borderColor: color.line,
    boxShadow: "0 12px 40px rgba(0,0,0,0.5)",
  },
  sheet: {
    position: "absolute",
    zIndex: 2,
    left: 0,
    right: 0,
    bottom: 0,
    maxHeight: "86%",
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    backgroundColor: color.ink2,
  },
  body: { paddingHorizontal: space[5], paddingTop: space[2], paddingBottom: space[5], gap: space[5] },
  head: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: space[5],
    paddingTop: space[4],
    paddingBottom: space[1],
  },
  group: { gap: space[2] },
  foot: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space[3],
    paddingHorizontal: space[5],
    paddingVertical: space[4],
    borderTopWidth: 1,
    borderColor: color.line,
  },
});
