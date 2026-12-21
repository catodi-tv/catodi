// The board's pill of tabs ("Alle | Titel", "Alben | Künstler | Titel | Genres"): one row, no label above, never
// wrapping its words. A radio group for screen readers, as ui-core's Choice, which shows its label.
import { color, Focusable, type PressState, stateFill, type } from "@catodi/ui-core";
import { StyleSheet, Text, View } from "react-native";

export function Chips<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <View role="radiogroup" aria-label={label} style={styles.seg}>
      {options.map((o) => {
        const on = o.value === value;
        const ink = on ? color.ink0 : color.sand;
        return (
          <Focusable
            key={o.value}
            role="radio"
            aria-checked={on}
            aria-label={o.label}
            accessibilityState={{ checked: on }}
            onPress={() => onChange(o.value)}
            style={(s: PressState) => [
              styles.item,
              { backgroundColor: stateFill(on ? color.cream : "transparent", ink, s) },
            ]}
          >
            <Text numberOfLines={1} style={[type.button, { color: ink }]}>
              {o.label}
            </Text>
          </Focusable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  seg: { flexDirection: "row", alignSelf: "flex-start", padding: 4, borderRadius: 9999, backgroundColor: color.ink2 },
  item: { minHeight: 40, paddingHorizontal: 16, alignItems: "center", justifyContent: "center", borderRadius: 9999 },
});
