// Native: scan the QR a TV shows to sign in with the camera, full screen (the account-ui approve screen opens it).
// It asks for the camera with a reason first and, once refused for good, offers the system settings. expo-camera is required lazily, so the TV build never loads it; the web build is
// qr-scan.web.tsx. The Android TV build has no camera: QrScan shows NoCamera there.
import type { PermissionResponse } from "expo-camera";
import { useEffect, useState } from "react";
import { AppState, Linking, type StyleProp, StyleSheet, Text, View, type ViewStyle } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { color } from "./palette.ts";
import { Button, Modal, Notice } from "./parts.tsx";
import { NoCamera, scanT } from "./qr-scan.web.tsx";
import { scanGate } from "./rules.ts";
import { isTV, radius, space, type } from "./tokens.ts";

const camera = () => require("expo-camera") as typeof import("expo-camera");

export function QrScan({ onCode, onCancel }: { onCode: (code: string) => void; onCancel: () => void }) {
  if (isTV) return <NoCamera onCancel={onCancel} />;
  return (
    <Modal visible animationType="none" statusBarTranslucent navigationBarTranslucent onRequestClose={onCancel}>
      <Full onCode={onCode} onCancel={onCancel} />
    </Modal>
  );
}

function Full({ onCode, onCancel }: { onCode: (code: string) => void; onCancel: () => void }) {
  const t = scanT();
  const inset = useSafeAreaInsets();
  const [permission, ask] = usePermission();
  const on = !!permission?.granted;
  return (
    <View style={styles.full}>
      {on ? <Lens onScan={onCode} style={StyleSheet.absoluteFill} /> : null}
      <View
        style={[
          styles.over,
          {
            paddingTop: inset.top + space[4],
            paddingBottom: inset.bottom + space[4],
            paddingLeft: inset.left + space[4],
            paddingRight: inset.right + space[4],
          },
        ]}
      >
        <View style={[styles.grow, !on && styles.centre]}>
          {on ? (
            <Text style={[type.label, styles.hint]}>{t("scanHow")}</Text>
          ) : permission ? (
            <Ask permission={permission} ask={ask} />
          ) : null}
        </View>
        <Button label={t("cancel")} onPress={onCancel} large />
      </View>
    </View>
  );
}

/** The camera permission, read again when the app comes back (from the system settings). */
function usePermission() {
  const [permission, ask, read] = camera().useCameraPermissions();
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") read();
    });
    return () => sub.remove();
  }, [read]);
  return [permission, ask] as const;
}

/** Why the camera, and the way to allow it: the system prompt while it may ask, else the settings. */
function Ask({ permission, ask }: { permission: PermissionResponse; ask: () => unknown }) {
  const t = scanT();
  return permission.canAskAgain ? (
    <View style={styles.ask}>
      <Text style={[type.body, styles.text]}>{t("scanAsk")}</Text>
      <Button label={t("scanAllow")} onPress={() => ask()} primary />
    </View>
  ) : (
    <View style={styles.ask}>
      <Notice text={t("scanDenied")} danger />
      <Button label={t("scanSettings")} onPress={() => Linking.openSettings()} />
    </View>
  );
}

function Lens({ onScan, style }: { onScan: (text: string) => void; style: StyleProp<ViewStyle> }) {
  const { CameraView } = camera();
  const [gate] = useState(() => scanGate());
  return (
    <CameraView
      accessibilityLabel={scanT()("scanStart")}
      style={style}
      facing="back"
      barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
      onBarcodeScanned={({ data }) => {
        if (gate(data, Date.now())) onScan(data);
      }}
    />
  );
}

const styles = StyleSheet.create({
  full: { flex: 1, backgroundColor: color.ink0 },
  over: { flex: 1, gap: space[4] },
  grow: { flex: 1 },
  centre: { justifyContent: "center", alignItems: "center" },
  hint: {
    alignSelf: "center",
    color: color.cream,
    backgroundColor: color.ink0,
    paddingHorizontal: space[4],
    paddingVertical: space[2],
    borderRadius: radius.pill,
    overflow: "hidden",
  },
  ask: { gap: space[3], maxWidth: 480 },
  text: { color: color.sand },
});
