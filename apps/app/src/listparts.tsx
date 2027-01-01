// Parts of the lists, sharing and downloads screens (W6.6). Sheet (SharePhone): a modal panel over a dimmed screen
// with a heading and a close button; below 768 it rises from the bottom with the grabber, wider it sits centred. The
// Modal traps focus and closes on Escape (web) or the back key (Android); nothing animates, so reduced motion needs
// nothing. ThumbRow: a list row (`li` in a `group`) led by a small poster.
import {
  Button,
  Check,
  Choice,
  color,
  Focusable,
  focusScale,
  isTV,
  isWeb,
  Modal,
  Picture,
  type PressState,
  radius,
  Section,
  space,
  type,
} from "@catodi/ui-core";
import { usePathname } from "expo-router";
import { type ReactNode, useEffect, useRef } from "react";
import { KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { SmartFields } from "./household.ts";
import { t } from "./i18n.ts";
import { barFor } from "./nav.ts";
import { Back } from "./ui.tsx";

/** Whether the sheet that called this still shows: an answer that comes after it closed goes to a toast. */
export function useOpen() {
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  return open;
}

/** `foot` stays under the scrolling content, above the keyboard: a form's send button is always in reach. */
export function Sheet({
  title,
  onClose,
  foot,
  wide = false,
  children,
}: {
  title: string;
  onClose: () => void;
  foot?: ReactNode;
  /** Room for file paths. */
  wide?: boolean;
  children: ReactNode;
}) {
  const phone = useWindowDimensions().width < 768 && !isTV;
  const insets = useSafeAreaInsets();
  return (
    // react-native-web's Modal is the dialog (role, aria-modal, focus trap, Escape); it takes the name.
    <Modal transparent visible onRequestClose={onClose} animationType="none" aria-label={title}>
      <KeyboardAvoidingView behavior="padding" style={[styles.scrim, phone ? styles.bottom : styles.centre]}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} aria-hidden accessible={false} />
        <View
          style={[
            styles.sheet,
            phone ? [styles.phone, { paddingBottom: space[8] + insets.bottom }] : [styles.desk, wide && styles.wide],
          ]}
        >
          {phone ? <View aria-hidden style={styles.grab} /> : null}
          <View style={styles.head}>
            <Text role="heading" aria-level={2} style={[type.t2, styles.grow]}>
              {title}
            </Text>
            {/* TV: the focus moves into the sheet, or OK pressed what was under it (ATV-9: the player's Back). */}
            <Button label={t("sheetClose")} icon="close" iconOnly variant="ghost" onPress={onClose} autoFocus={isTV} />
          </View>
          <ScrollView
            style={styles.scroll}
            contentContainerStyle={styles.body}
            keyboardShouldPersistTaps="handled"
            // A long list of paths has nothing to focus: the keyboard scrolls the list itself.
            tabIndex={wide ? 0 : undefined}
          >
            {children}
          </ScrollView>
          {foot ? <View style={styles.foot}>{foot}</View> : null}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

/**
 * A row with a 2:3 thumbnail (a plain ink frame when there is no picture), the name (wraps, never truncates), detail
 * lines and the actions at the end, which wrap under the text on a narrow screen. `onPress` makes the row a link.
 */
export function ThumbRow({
  title,
  detail,
  image,
  end,
  onPress,
}: {
  title: string;
  detail?: string;
  image: string | null;
  end?: ReactNode;
  onPress?: () => void;
}) {
  const body = (
    <>
      <View style={styles.thumb}>
        {/* No title in type here: at 48px it would only break into letters; the name sits beside it. */}
        <Picture uri={image} ratio={2 / 3} small />
      </View>
      <View style={styles.text}>
        <Text style={type.label}>{title}</Text>
        {detail ? <Text style={type.meta}>{detail}</Text> : null}
      </View>
      {end ? <View style={styles.end}>{end}</View> : null}
    </>
  );
  return onPress ? (
    <Focusable
      accessibilityRole="link"
      onPress={onPress}
      scale={focusScale.row}
      style={(s: PressState) => [styles.row, (s.pressed || s.hovered) && { backgroundColor: color.ink3 }]}
    >
      {body}
    </Focusable>
  ) : (
    <View style={styles.row}>{body}</View>
  );
}

/** A smart list's rules (new list and Edit): films or shows, a minimum rating, the order and unwatched only. */
export function SmartForm({ value, set }: { value: SmartFields; set: (v: SmartFields) => void }) {
  const on =
    <K extends keyof SmartFields>(k: K) =>
    (v: SmartFields[K]) =>
      set({ ...value, [k]: v });
  return (
    <>
      <Choice<SmartFields["kind"]>
        label={t("smartKind")}
        value={value.kind}
        onChange={on("kind")}
        options={[
          { value: null, label: t("smartAll") },
          { value: "movie", label: t("navMovies") },
          { value: "series", label: t("navShows") },
        ]}
      />
      <Choice<number | null>
        label={t("smartMinRating")}
        value={value.minRating}
        onChange={on("minRating")}
        options={[null, 6, 7, 8].map((v) => ({ value: v, label: v == null ? t("smartAny") : `★ ${v}+` }))}
      />
      <Choice<SmartFields["sort"]>
        label={t("browseSort")}
        value={value.sort}
        onChange={on("sort")}
        options={[
          { value: "added", label: t("sortAdded") },
          { value: "name", label: t("sortName") },
          { value: "year", label: t("sortYear") },
          { value: "rating", label: t("sortRating") },
        ]}
      />
      <Check label={t("smartUnwatched")} checked={value.unwatched} onChange={on("unwatched")} />
    </>
  );
}

const styles = StyleSheet.create({
  newForm: { backgroundColor: color.ink2, borderRadius: radius.md, padding: space[5], maxWidth: 640 },
  scrim: { flex: 1, backgroundColor: "rgba(11,9,8,0.72)" },
  bottom: { justifyContent: "flex-end" },
  centre: { justifyContent: "center", alignItems: "center", padding: space[6] },
  sheet: { backgroundColor: color.ink2, maxHeight: "92%", flexShrink: 1, gap: space[4] },
  phone: {
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    paddingTop: space[3],
    paddingHorizontal: space[4],
  },
  desk: { width: "100%", maxWidth: 520, borderRadius: radius.lg, padding: space[6] },
  wide: { maxWidth: 820 },
  grab: { alignSelf: "center", width: 36, height: 4, borderRadius: 2, backgroundColor: color.dust },
  head: { flexDirection: "row", alignItems: "center", gap: space[3] },
  grow: { flex: 1 },
  // Shrinks, so the foot keeps its place on a short screen.
  scroll: { flexGrow: 0, flexShrink: 1 },
  body: { gap: space[4] },
  foot: { gap: space[3] },
  row: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: space[4],
    minHeight: 56,
    padding: space[3],
    borderRadius: radius.md,
    backgroundColor: color.ink2,
  },
  thumb: { width: isTV ? 80 : 48 },
  // minWidth: a wide end (the inline Remove confirmation) wraps below instead of squeezing the name (AND-19).
  text: { flexGrow: 1, flexShrink: 1, flexBasis: 160, minWidth: 160, gap: 2 },
  end: { flexDirection: "row", flexWrap: "wrap", gap: space[2], flexShrink: 1, maxWidth: "100%" },
});

/**
 * The shell's back link, held at the start of the page column (a Button alone stretches and centres). From 768 the
 * top bar has Back on these pages (`barFor`), so the page shows none: never two, never tabs beside Back.
 */
/**
 * Back for `Page`'s `back` slot on pages that have no bar below 768 (collections, a list): at the shared place,
 * 16px under the safe area (README build default 7). From 768 the Back bar carries it, so nothing.
 */
export function usePageBack(to: Parameters<typeof Back>[0]["to"]) {
  const { width } = useWindowDimensions();
  return barFor(usePathname(), width) ? undefined : <Back to={to} />;
}

/** The form of "New list" and "New collection", under its button. Escape closes it from any of its fields (web). */
export function NewForm({ title, onCancel, children }: { title: string; onCancel: () => void; children: ReactNode }) {
  // The button that opened it: Escape gives the focus back.
  const opener = useRef(isWeb ? (document.activeElement as HTMLElement | null) : null);
  const keys = {
    // While it goes down: a text field keeps its keys to itself (react-native-web).
    onKeyDownCapture: (e: KeyboardEvent & { nativeEvent: KeyboardEvent }) => {
      if (e.key !== "Escape" || e.nativeEvent.isComposing) return;
      e.stopPropagation(); // the page's own Escape goes back
      onCancel();
      opener.current?.focus();
    },
  };
  return (
    <View style={styles.newForm} {...(isWeb ? (keys as object) : {})}>
      <Section title={title}>{children}</Section>
    </View>
  );
}

export function BackTo({ to }: { to: Parameters<typeof Back>[0]["to"] }) {
  const { width } = useWindowDimensions();
  if (barFor(usePathname(), width) === "back") return null;
  return (
    <View style={{ alignSelf: "flex-start" }}>
      <Back to={to} />
    </View>
  );
}
