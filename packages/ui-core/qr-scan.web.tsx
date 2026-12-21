// The web build of qr-scan.tsx (Metro picks it by platform, so the web bundle has no expo-camera): no camera, so
// QrScan says to type the code and offers Cancel. The Android TV build shows
// the same NoCamera view (qr-scan.tsx imports it from here).
import { appLanguage, translator } from "@catodi/i18n";
import { StyleSheet, Text, View } from "react-native";
import { color } from "./palette.ts";
import { Button, Modal } from "./parts.tsx";
import { space, type } from "./tokens.ts";

/** The scanner's strings, in the language the app runs in (packages/i18n appLanguage). */
export const scanT = () => translator(appLanguage.get());

export function NoCamera({ onCancel }: { onCancel: () => void }) {
  const t = scanT();
  return (
    <Modal visible animationType="none" onRequestClose={onCancel}>
      <View style={styles.none}>
        <Text style={[type.body, styles.text]}>{t("scanNoCamera")}</Text>
        <Button label={t("cancel")} onPress={onCancel} large autoFocus />
      </View>
    </Modal>
  );
}

export const QrScan = ({ onCancel }: { onCode: (code: string) => void; onCancel: () => void }) => (
  <NoCamera onCancel={onCancel} />
);

const styles = StyleSheet.create({
  none: {
    flex: 1,
    backgroundColor: color.ink0,
    alignItems: "center",
    justifyContent: "center",
    gap: space[4],
    padding: space[4],
  },
  text: { color: color.sand, textAlign: "center", maxWidth: 480 },
});
