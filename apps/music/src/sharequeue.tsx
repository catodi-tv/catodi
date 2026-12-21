// "Share queue" (MU-6, products/music/guest/spec.md): a link guests open in a browser, without an account, to listen
// along to what this person plays. One button by the queue's title; its panel makes the link (7 days), shows it with
// Copy, and Stop sharing revokes it. Every link on Catodi Music shares the queue, so the newest active one is it.
import { Button, color, Notice, space, type } from "@catodi/ui-core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Platform, Share, StyleSheet, Text, View } from "react-native";
import { errorKey, music, type Page } from "./api";
import { t, when } from "./i18n";

type Link = { id: string; url: string; expiresAt: string };

export function ShareQueueButton({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <Button
      label={t("musicShareQueue")}
      icon="share"
      iconOnly
      variant="ghost"
      onPress={onToggle}
      aria-expanded={open}
    />
  );
}

export function ShareQueuePanel() {
  const qc = useQueryClient();
  const links = useQuery({
    queryKey: ["share-links"],
    queryFn: () => music<Page<Link>>("GET", "/api/v1/share-links"),
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const link = links.data?.items[0];
  const act = (f: () => Promise<unknown>) => async () => {
    setBusy(true);
    setError(null);
    try {
      await f();
      await qc.invalidateQueries({ queryKey: ["share-links"] });
    } catch (e) {
      setError(t(errorKey(e)));
    } finally {
      setBusy(false);
    }
  };
  const copy = (url: string) => {
    if (Platform.OS === "web" && navigator.clipboard)
      void navigator.clipboard.writeText(url).then(
        () => setCopied(true),
        () => {},
      );
    else void Share.share({ message: url }).catch(() => {});
  };
  return (
    <View style={styles.panel}>
      {link ? (
        <>
          <Text style={[type.body, { color: color.sand }]}>{t("musicShareOn", { date: when(link.expiresAt) })}</Text>
          <Text selectable style={type.body} testID="share-queue-link">
            {link.url}
          </Text>
          <View style={styles.row}>
            <Button
              label={copied ? t("musicShareCopied") : t("musicShareCopy")}
              icon="copy"
              variant="outline"
              onPress={() => copy(link.url)}
            />
            <Button
              label={t("musicShareStop")}
              variant="ghost"
              disabled={busy}
              onPress={act(() => music("DELETE", `/api/v1/share-links/${link.id}`))}
            />
          </View>
        </>
      ) : (
        <>
          <Text style={[type.body, { color: color.sand }]}>{t("musicShareIntro")}</Text>
          <View style={styles.row}>
            <Button
              label={t("musicShareMake")}
              icon="link"
              primary
              disabled={busy || links.isLoading}
              onPress={act(() => music("POST", "/api/v1/share-links", {}))}
            />
          </View>
        </>
      )}
      {error ? <Notice text={error} danger /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { gap: space[3], paddingVertical: space[3] },
  row: { flexDirection: "row", flexWrap: "wrap", gap: space[3] },
});
