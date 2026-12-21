// Settings → Appearance (own section file, W14.8): Cinema, Paper, Contrast, or "Wie das System", which follows the
// system's light or dark. Stored on this device and shown from the next start, so the music never stops.
import { Choice, color, Notice, radius, space, type } from "@catodi/ui-core";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { t } from "./i18n";
import { type Appearance as Pick, THEME_KEY } from "./theme";
import { appearance } from "./theme-boot";

export function Appearance() {
  const [picked, setPicked] = useState<Pick>(appearance);
  const pick = (next: Pick) => {
    try {
      globalThis.localStorage?.setItem(THEME_KEY, next);
    } catch {}
    setPicked(next);
  };
  return (
    <View style={styles.group}>
      <Text role="heading" aria-level={2} style={[type.overline, { color: color.dust }]}>
        {t("musicTheme")}
      </Text>
      <Choice<Pick>
        label={t("musicThemeHint")}
        value={picked}
        onChange={pick}
        options={[
          { value: "system", label: t("musicThemeSystem") },
          { value: "cinema", label: t("musicThemeCinema") },
          { value: "paper", label: t("musicThemePaper") },
          { value: "contrast", label: t("musicThemeContrast") },
        ]}
      />
      {picked !== appearance ? <Notice text={t("musicThemeNext")} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  group: { gap: space[3], padding: space[4], borderRadius: radius.md, backgroundColor: color.ink2, maxWidth: 640 },
});
