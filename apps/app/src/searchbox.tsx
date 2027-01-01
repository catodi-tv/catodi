// The search field as one pill, its icon and Clear on it: the Search page's, and Discover's for what the library lacks.
import { Button, color, font, Icon, isTV, isWeb, radius, size, space, useMountFocus } from "@catodi/ui-core";
import { useIsFocused } from "expo-router";
import { useEffect, useState } from "react";
import { type StyleProp, StyleSheet, TextInput, TVFocusGuideView, View, type ViewStyle } from "react-native";
import { t } from "./i18n";

export function SearchBox({
  label,
  value,
  onChange,
  onSubmit,
  opened = false,
  large = false,
  style,
}: {
  label: string;
  value: string;
  onChange: (text: string) => void;
  onSubmit?: () => void;
  /** The page is for searching: the field takes the focus when it opens. */
  opened?: boolean;
  large?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  // TV: the D-pad's focus on the field shows as a ring (the web draws its own, public/index.html).
  const [ring, setRing] = useState(false);
  // Not on a TV: the field would open the TV keyboard over the page at once; selecting the field opens it.
  const field = useMountFocus(opened && !isTV);
  // A field still focused under the next page made its ScrollView spend the first tap on blurring it: Play on a
  // title opened from here (or from a link while Search stayed open) did nothing the first time (AND-4).
  const focused = useIsFocused();
  useEffect(() => {
    if (!focused) field.current?.blur();
  }, [focused, field]);
  return (
    // The field is the pill, so the keyboard focus ring (public/index.html) follows its shape; icon and clear sit on it.
    // TV: a focus guide, so Down from the bar's search lands on the field, not on a chip under it (ATV-19).
    <Box autoFocus={isTV} style={[styles.box, style]}>
      <TextInput
        value={value}
        onChangeText={onChange}
        aria-label={label}
        accessibilityLabel={label}
        placeholder={label}
        placeholderTextColor={color.sand}
        inputMode="search"
        ref={field}
        autoCorrect={false}
        onSubmitEditing={onSubmit}
        {...(isTV && !isWeb ? { onFocus: () => setRing(true), onBlur: () => setRing(false) } : {})}
        style={[styles.input, large && styles.inputLarge]}
      />
      {/* Over the field, not on it: a style change on a focused input made Android TV drop its padding (ATV-2). */}
      {ring ? <View style={styles.ring} pointerEvents="none" /> : null}
      <View style={[styles.icon, large && { left: space[6] }]} pointerEvents="none">
        <Icon name="search" size={large ? 24 : 20} tint={color.sand} />
      </View>
      {value ? (
        <View style={styles.clear}>
          <Button label={t("searchClear")} icon="close" iconOnly variant="ghost" onPress={() => onChange("")} />
        </View>
      ) : null}
    </Box>
  );
}

const Box = (isTV && !isWeb ? TVFocusGuideView : View) as typeof TVFocusGuideView;

const styles = StyleSheet.create({
  box: { justifyContent: "center" },
  input: {
    minHeight: isTV ? 72 : 48,
    paddingLeft: 44,
    paddingRight: 52,
    borderRadius: radius.pill,
    backgroundColor: color.ink3,
    boxShadow: `inset 0 0 0 1.5px ${color.line}`,
    color: color.cream,
    fontFamily: font(400),
    fontSize: isTV ? 26 : 15,
  },
  inputLarge: { minHeight: isTV ? size.tvButton : 60, paddingLeft: isTV ? 72 : 62, fontSize: isTV ? 26 : 20 },
  ring: {
    position: "absolute",
    inset: 0,
    borderRadius: radius.pill,
    boxShadow: `inset 0 0 0 ${isTV ? 4 : 2}px ${color.amber}`,
  },
  icon: { position: "absolute", left: space[4] },
  clear: { position: "absolute", right: space[1] },
});
