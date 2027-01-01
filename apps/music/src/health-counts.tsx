// The library's health in counts (Admin): each opens the read-only list behind it (app/admin/health.tsx).
import { color, Icon, Row, space, type } from "@catodi/ui-core";
import { StyleSheet, Text, View } from "react-native";
import { lang, t } from "./i18n.ts";
import { go } from "./shell.tsx";

export const HEALTH = {
  untagged: "musicHealthUntagged",
  "missing-art": "musicHealthNoCover",
  duplicate: "musicHealthDuplicates",
  "playlist-entry": "musicHealthEntries",
} as const;

/** The counts on the admin page; one with something behind it opens its list. */
export function HealthCounts({ counts }: { counts: Record<string, number> }) {
  return (
    <View style={styles.list}>
      {(Object.keys(HEALTH) as (keyof typeof HEALTH)[]).map((kind) => (
        <Row
          key={kind}
          title={t(HEALTH[kind])}
          end={
            <View style={styles.end}>
              <Text style={type.label}>{(counts[kind] ?? 0).toLocaleString(lang())}</Text>
              <View style={styles.icon}>{counts[kind] ? <Icon name="next" tint={color.sand} /> : null}</View>
            </View>
          }
          onPress={counts[kind] ? () => go(`/admin/health?kind=${kind}`) : undefined}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  // The rows' own padding: their words line up with the card's.
  list: { marginHorizontal: -space[4] },
  end: { flexDirection: "row", alignItems: "center", gap: space[2] },
  icon: { width: 24 },
});
