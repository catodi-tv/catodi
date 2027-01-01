// Form parts (components/Input, CopySwitcher, Switch): a labelled text field, a single choice as a segmented control,
// a check box and a switch. Labels are visible and also the accessible name; selected is cream (choice) or amber
// with a mark (box, switch), never colour alone.
import { type ComponentRef, type ReactNode, type RefObject, useEffect, useId, useRef, useState } from "react";
import {
  codegenNativeCommands,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  type ScrollViewProps,
  StyleSheet,
  Text,
  TextInput,
  type TextInputProps,
  View,
} from "react-native";
import { Icon } from "./icon.tsx";
import { color, stateFill } from "./palette.ts";
import { Focusable, type PressState, tvLit } from "./parts.tsx";
import { font, isTV, isWeb, radius, size, space, type } from "./tokens.ts";

/**
 * A scrolling page for text entry: lifts above the on-screen keyboard (Android draws edge to edge and does not resize
 * the window) and lets a tap on the submit button through while the keyboard is up. `over` floats above the page and
 * lifts with it (a pinned button, a PIN sheet); `keepEnd` scrolls to the end while typing, for a page whose submit
 * button sits below its one field, `keep` scrolls just far enough to show one block (sign-in's button under its fields)
 * (both native only: the web has no on-screen keyboard to lift above).
 * The content is at least the page's full height (`keyboardSteady`), so the keyboard only shortens the scroll: a
 * vertically centred page (sign-in) jumped 190 px as the keyboard went, the button left the finger, and the first
 * tap on it after closing the keyboard missed (round 3).
 */
export function FormScroll({
  over,
  keepEnd = false,
  keep,
  contentContainerStyle,
  ...props
}: ScrollViewProps & {
  over?: ReactNode;
  keepEnd?: boolean;
  /** Kept in sight above the keyboard while a field is focused (sign-in's button under its fields; IOS-6). */
  keep?: RefObject<ComponentRef<typeof View> | null>;
}) {
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const [full, setFull] = useState(0);
  // The keyboard's padding shortens the scroll: with a field focused, scroll just far enough to show `keep` whole.
  const lift = (height: number) => {
    const inner = scroll.current?.getInnerViewRef();
    if (!keep?.current || !inner || !TextInput.State.currentlyFocusedInput()) return;
    keep.current.measureLayout(inner, (_x, y, _w, h) => {
      const to = y + h + space[4] - height;
      if (to > 0) scroll.current?.scrollTo({ y: to });
    });
  };
  return (
    <KeyboardAvoidingView
      behavior="padding"
      style={styles.flex}
      onLayout={(e) => setFull(Math.round(e.nativeEvent.layout.height))}
    >
      <ScrollView
        ref={scroll}
        keyboardShouldPersistTaps="handled"
        onLayout={
          isWeb
            ? undefined
            : keepEnd
              ? () => TextInput.State.currentlyFocusedInput() && scroll.current?.scrollToEnd()
              : keep
                ? (e) => lift(e.nativeEvent.layout.height)
                : undefined
        }
        contentContainerStyle={[contentContainerStyle, keyboardSteady(full, keepEnd)]}
        {...props}
      />
      {over}
    </KeyboardAvoidingView>
  );
}

/**
 * FormScroll's content floor: the page's full height (the KeyboardAvoidingView's own, which the keyboard's padding
 * does not change), so a keyboard coming or going never moves the content. Not with `keepEnd`, whose scroll to the
 * end would land in the empty floor, nor before the first layout.
 */
const keyboardSteady = (full: number, keepEnd: boolean) => (full > 0 && !keepEnd ? { minHeight: full } : null);

/**
 * A text field's autoFocus: pass the ref to the TextInput instead of `autoFocus` (forms.test.ts holds every TextInput
 * to it). It focuses after the field mounted, and again whenever `on` turns true (a field that appears with it).
 * Android's native autoFocus focuses the field as it attaches, just before its first text update, whose setText(null)
 * on the still empty field invalidates the keyboard's brand-new connection; Gboard can miss that and keep typing into
 * the dead session, so the field stays empty while the keyboard shows the words (INFRA-32, the emulator tour).
 */
export function useMountFocus(on = true) {
  const ref = useRef<ComponentRef<typeof TextInput>>(null);
  useEffect(() => {
    if (!on) return;
    // Web: once the effects of the dialog or menu around it ran, which note what had the focus to give it back on closing.
    if (isWeb) return queueMicrotask(() => ref.current?.focus());
    ref.current?.focus();
    if (!androidFocus || isTV) return;
    // Android asks for the keyboard together with the focus, before the keyboard serves the field, and is refused
    // (PHASE_CLIENT_VIEW_SERVED). The native focus command a moment later asks again; `focus()` would not, as JS
    // already counts the field focused. ponytail: a fixed 300 ms; a device slower to serve the field gets its
    // keyboard on the first tap.
    const again = setTimeout(() => ref.current?.isFocused() && androidFocus.focus(ref.current), 300);
    return () => clearTimeout(again);
  }, [on]);
  return ref;
}
const androidFocus =
  Platform.OS === "android"
    ? codegenNativeCommands<{ focus: (field: ComponentRef<typeof TextInput>) => void }>({
        supportedCommands: ["focus"],
      })
    : null;

export function Field({
  label,
  hint,
  error,
  onFocus,
  autoFocus,
  ...input
}: {
  label: string;
  /** Helper text under the field. */
  hint?: string;
  /** What to do, in a sentence; draws the danger border and replaces the hint. */
  error?: string | null;
} & Pick<
  TextInputProps,
  | "value"
  | "onChangeText"
  | "secureTextEntry"
  | "autoComplete"
  | "autoCapitalize"
  | "keyboardType"
  | "inputMode"
  | "onSubmitEditing"
  | "autoFocus"
  | "maxLength"
  | "placeholder"
> & { onFocus?: () => void }) {
  const id = useId();
  const [focused, setFocused] = useState(false);
  // TV: a field focused on open shows its ring, not the keyboard; OK brings the keyboard, as on a field the D-pad
  // reached (ATV-1).
  const [keyboard, setKeyboard] = useState(!(isTV && autoFocus));
  const ref = useMountFocus(!!autoFocus);
  const box = [styles.input, focused && styles.inputFocus, !!error && styles.inputError];
  const field = (
    <TextInput
      {...input}
      ref={ref}
      aria-labelledby={id}
      accessibilityLabel={label}
      aria-invalid={!!error}
      autoCorrect={false}
      placeholderTextColor={color.sand}
      {...(isTV ? { showSoftInputOnFocus: keyboard } : {})}
      onFocus={() => (setFocused(true), setKeyboard(true), onFocus?.())}
      onBlur={() => setFocused(false)}
      style={isTV ? styles.inputTv : box}
    />
  );
  return (
    <View style={styles.field}>
      <Text nativeID={id} style={type.button}>
        {label}
      </Text>
      {/* TV: the frame and its padding sit around the input; on the input Android TV dropped the padding and the text
          touched the frame (ATV-2). No touch on a TV, so the frame's edge taking no tap costs nothing. */}
      {isTV ? <View style={[box, styles.inputFrame]}>{field}</View> : field}
      {error ? (
        <Text aria-live="polite" style={[type.caption, { color: color.danger }]}>
          {error}
        </Text>
      ) : hint ? (
        <Text style={type.meta}>{hint}</Text>
      ) : null}
    </View>
  );
}

/**
 * One of a few options as a segmented control (`seg`). `onChange` gets the option's value. A `missing` option is
 * the dashed blue "request this" choice of the CopySwitcher. Options wrap, never scroll or truncate.
 */
export function Choice<T extends string | number | null>({
  label,
  options,
  value,
  onChange,
  hint,
}: {
  label: string;
  options: readonly { value: T; label: string; missing?: boolean }[];
  value: T;
  onChange: (value: T) => void;
  /** A line under the label that belongs to this choice (Field's `hint`). */
  hint?: string;
}) {
  const id = useId();
  return (
    <View style={styles.field}>
      <Text nativeID={id} style={type.meta}>
        {label}
      </Text>
      {hint ? <Text style={[type.meta, { color: color.sand }]}>{hint}</Text> : null}
      <View role="radiogroup" aria-labelledby={id} style={styles.seg}>
        {options.map((o) => {
          const on = o.value === value;
          const ink = on ? color.ink0 : o.missing ? color.requested : color.sand;
          return (
            <Focusable
              key={String(o.value)}
              role="radio"
              aria-checked={on}
              aria-label={o.label}
              accessibilityState={{ checked: on }}
              onPress={() => onChange(o.value)}
              style={(s: PressState) => [
                styles.segItem,
                o.missing && !on && styles.missing,
                { backgroundColor: tvLit(s) ? color.amber : stateFill(on ? color.cream : "transparent", ink, s) },
              ]}
            >
              {(s: PressState) => (
                <>
                  {o.missing ? <Icon name="plus" size={16} tint={tvLit(s) ? color.onAmber : ink} /> : null}
                  <Text style={[type.button, styles.center, { color: tvLit(s) ? color.onAmber : ink }]}>{o.label}</Text>
                </>
              )}
            </Focusable>
          );
        })}
      </View>
    </View>
  );
}

/** A check box (`box`): amber with a check when on. */
export function Check({
  label,
  detail,
  checked,
  danger = false,
  onChange,
}: {
  label: string;
  detail?: string;
  checked: boolean;
  /** A risky choice: the label in the danger colour. */
  danger?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <Focusable
      role="checkbox"
      aria-checked={checked}
      accessibilityState={{ checked }}
      accessibilityLabel={detail ? `${label}, ${detail}` : label}
      onPress={() => onChange(!checked)}
      style={(s: PressState) => [styles.check, { backgroundColor: stateFill("transparent", color.cream, s) }]}
    >
      <View style={[styles.box, checked && styles.boxOn]}>
        {checked ? <Icon name="check" size={16} tint={color.onAmber} /> : null}
      </View>
      <View style={styles.checkText}>
        <Text style={[type.body, danger && { color: color.danger }]}>{label}</Text>
        {detail ? <Text style={type.meta}>{detail}</Text> : null}
      </View>
    </Focusable>
  );
}

/**
 * An on/off switch (`switch`) for a setting that applies at once; it sits at the end of a Row, which carries the
 * label and helper text. The label is repeated as its accessible name.
 */
export function Switch({ label, value, onChange }: { label: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <Focusable
      role="switch"
      aria-checked={value}
      aria-label={label}
      accessibilityState={{ checked: value }}
      onPress={() => onChange(!value)}
      style={(s: PressState) => [styles.switchHit, { backgroundColor: stateFill("transparent", color.cream, s) }]}
    >
      <View style={[styles.switch, value && { backgroundColor: isTV ? color.cream : color.amber }]}>
        <View style={[styles.knob, value && { backgroundColor: color.onAmber, transform: [{ translateX: 20 }] }]} />
      </View>
    </Focusable>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  field: { gap: 6, alignSelf: "stretch" },
  input: {
    minHeight: isTV ? 72 : 48,
    paddingHorizontal: space[4],
    borderRadius: radius.sm,
    backgroundColor: color.ink3,
    boxShadow: `inset 0 0 0 1.5px ${color.line}`,
    color: color.cream,
    fontFamily: font(400),
    fontSize: isTV ? 26 : 15,
  },
  inputFocus: { boxShadow: `inset 0 0 0 ${isTV ? 4 : 2}px ${color.amber}` },
  inputFrame: { justifyContent: "center" },
  inputTv: {
    padding: 0,
    backgroundColor: "transparent",
    color: color.cream,
    fontFamily: font(400),
    fontSize: 26,
  },
  inputError: { boxShadow: `inset 0 0 0 2px ${color.danger}` },
  seg: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignSelf: "flex-start",
    maxWidth: "100%",
    padding: space[1],
    gap: isTV ? space[4] : space[1],
    borderRadius: isTV ? 46 : 26,
    backgroundColor: color.ink2,
  },
  segItem: {
    minHeight: isTV ? size.tvButton : 40,
    paddingHorizontal: isTV ? 28 : space[4],
    flexDirection: "row",
    gap: 6,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.pill,
    flexShrink: 1,
  },
  missing: { borderWidth: 1.5, borderStyle: "dashed", borderColor: color.requested },
  center: { textAlign: "center" },
  check: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[3],
    minHeight: size.touch,
    alignSelf: "stretch",
    paddingHorizontal: space[2],
    marginHorizontal: -space[2],
    borderRadius: radius.sm,
  },
  box: {
    width: 22,
    height: 22,
    borderRadius: radius.xs,
    borderWidth: 2,
    borderColor: color.dust,
    alignItems: "center",
    justifyContent: "center",
  },
  boxOn: isTV
    ? { backgroundColor: color.cream, borderColor: color.cream }
    : { backgroundColor: color.amber, borderColor: color.amber },
  checkText: { flex: 1, gap: 2 },
  switchHit: {
    alignSelf: "center",
    minHeight: size.touch,
    minWidth: size.touch,
    justifyContent: "center",
    paddingHorizontal: space[1],
    borderRadius: radius.pill,
  },
  switch: { width: 52, height: 32, borderRadius: 16, backgroundColor: color.line, padding: 4 },
  knob: { width: 24, height: 24, borderRadius: 12, backgroundColor: color.cream },
});
