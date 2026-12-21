// "<provider> account <e-mail> was connected" (auth spec §17): after every new link, over every screen until the
// person says it was them (or unlinks it in Settings, where Review goes). The same as LinkNotice in the video app;
// packages/account decides when it shows.
import { oidcNotice } from "@catodi/account";
import { Button, color, radius, shadow, space, type } from "@catodi/ui-core";
import { router, usePathname } from "expo-router";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { account } from "./api.ts";
import { t } from "./i18n.ts";
import { useSession } from "./session.tsx";

export function LinkNotice() {
  const { me, methods, refresh } = useSession();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const path = usePathname();
  const notice = oidcNotice(methods, me);
  // Settings shows it in its own section (where the account and Unlink are), so nothing floats over that page.
  if (!notice || path === "/settings") return null;
  const ok = () => account.oidc.dismissNotice().then(refresh, () => {});
  return (
    // Low, like the toasts, above the mini player and tab bar (phone) or the player bar (desktop, right side).
    <View
      role="alert"
      style={[
        styles.card,
        width < 768
          ? { bottom: insets.bottom + 150, left: space[4], right: space[4] }
          : { bottom: insets.bottom + 104, right: space[8] },
      ]}
    >
      <Text style={[type.body, { color: color.cream }]}>{t(notice.key, notice)}</Text>
      <View style={styles.row}>
        <Button label={t("securityOidcNoticeReview")} onPress={() => router.push("/settings")} />
        <Button label={t("securityOidcNoticeOk")} variant="outline" onPress={ok} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    position: "absolute",
    maxWidth: 560,
    gap: space[3],
    padding: space[4],
    borderRadius: radius.md,
    backgroundColor: color.ink3,
    boxShadow: shadow.float,
  },
  row: { flexDirection: "row", flexWrap: "wrap", gap: space[2] },
});
