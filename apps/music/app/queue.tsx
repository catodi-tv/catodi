// The queue as a page, phone only: the address `/queue` (a link, a reload) shows what the queue sheet shows (shell.tsx
// QueueList: now playing with its ⋯, the history toggle, next from you with "Leeren", then the context; rows drag by
// their grip). The app opens the sheet itself (useOpenQueue). From 768 the queue is the drawer beside the page.
import { Button, color, space } from "@catodi/ui-core";
import { Redirect, router } from "expo-router";
import { ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { t } from "../src/i18n";
import { QueueHead, QueueList } from "../src/shell";

export default function Queue() {
  const { width } = useWindowDimensions();
  if (width >= 768) return <Redirect href="/" />;
  return (
    <View role="main" style={styles.page}>
      <View style={styles.top}>
        <View style={styles.grow}>
          <QueueHead level={1} />
        </View>
        <Button
          label={t("musicClosePlayer")}
          icon="close"
          iconOnly
          variant="ghost"
          onPress={() => (router.canGoBack() ? router.back() : router.navigate("/"))}
        />
      </View>
      <ScrollView contentContainerStyle={styles.inner}>
        <QueueList editable head={false} />
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: color.ink0 },
  inner: { padding: space[4], paddingTop: 0, width: "100%" },
  top: { flexDirection: "row", alignItems: "center", paddingHorizontal: space[4], paddingTop: space[2] },
  grow: { flex: 1, minWidth: 0 },
});
