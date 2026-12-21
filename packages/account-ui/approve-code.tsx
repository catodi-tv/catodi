// Approve a device's code (code sign-in, auth spec §10), the same in both apps: scan the QR the waiting device shows
// (native phones) or type its 8-digit code, see which device asks, then sign it in as you or refuse it. The waiting
// device can be a TV, a phone or a browser (CodeSignIn). Board ApprovePhone: a back button beside the title, the
// code field, then the asking device as a card with Approve and Refuse, and a toast when it is done.
import { call, codeIn, showCode } from "@catodi/account";
import type { Schemas } from "@catodi/client";
import { Button, color, Field, Icon, isTV, mono, Notice, QrScan, radius, space, Toast, type } from "@catodi/ui-core";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { config } from "./config.ts";
import { useStepUp } from "./hooks.tsx";
import { platformName, t } from "./i18n.ts";
import { Frame, H1, Panel } from "./look.tsx";
import { api, isWeb } from "./server.ts";
import { useSession } from "./session.tsx";

/** A camera to scan the TV's QR with: native phones and tablets, not the web or a TV. */
const canScan = !isWeb && !isTV;

export function ApproveCode({ code: param }: { code?: string }) {
  const { me } = useSession();
  const [typed, setTyped] = useState(param ?? "");
  const [scanning, setScanning] = useState(false);
  const [device, setDevice] = useState<Schemas["PendingDevice"] | null>(null);
  const [done, setDone] = useState<"approved" | "denied" | null>(null);
  const act = useStepUp();

  const look = (text: string) => {
    setScanning(false);
    const code = codeIn(text);
    if (!code) return act.setError(t("approveTvBadCode"));
    act.run(async () => {
      setDevice(await call(api().GET("/api/v1/device-codes/{code}", { params: { path: { code } } })));
    });
  };
  const decide = (approve: boolean) =>
    act.run(async (totpCode) => {
      if (!device) return;
      const path = { params: { path: { code: device.code } } };
      if (approve) await call(api().POST("/api/v1/device-codes/{code}/approve", { ...path, body: { totpCode } }));
      else await call(api().POST("/api/v1/device-codes/{code}/deny", path));
      setDone(approve ? "approved" : "denied");
    });

  return (
    <Frame width={560}>
      <View style={styles.head}>
        <Button label={t("back")} icon="back" iconOnly variant="ghost" onPress={() => config().go("/")} />
        <H1 text={t("approveTvTitle")} style={styles.title} />
      </View>
      {done ? (
        <View style={styles.toast}>
          <Toast
            text={t(done === "approved" ? "approveTvDone" : "approveTvDenied")}
            icon={done === "approved" ? "check" : undefined}
          />
        </View>
      ) : device ? (
        <Panel gap={space[4]}>
          <View style={styles.ask}>
            <View style={styles.tv}>
              <Icon name="tv" />
            </View>
            <View style={styles.grow}>
              <Text style={type.label}>
                {t("approveTvAsk", {
                  device: device.name,
                  platform: platformName(device.platform),
                  person: me?.person.name ?? "",
                })}
              </Text>
              <Text style={[type.caption, { color: color.sand, fontFamily: mono }]}>
                {t("approveTvCode", { code: showCode(device.code) })}
              </Text>
            </View>
          </View>
          <View style={styles.buttons}>
            <Button label={t("approve")} onPress={() => decide(true)} primary large autoFocus disabled={act.busy} />
            <Button label={t("deny")} onPress={() => decide(false)} variant="filled" large disabled={act.busy} />
          </View>
          {act.field}
        </Panel>
      ) : (
        <>
          <Text style={[type.body, { color: color.sand }]}>{t("approveTvIntro")}</Text>
          {canScan ? (
            scanning ? (
              <QrScan onCode={look} onCancel={() => setScanning(false)} />
            ) : (
              <Button label={t("scanStart")} icon="qr" onPress={() => setScanning(true)} disabled={act.busy} />
            )
          ) : null}
          <Field
            label={t("approveTvCodeLabel")}
            value={typed}
            onChangeText={setTyped}
            inputMode="numeric"
            maxLength={9}
            autoFocus={!canScan}
            placeholder="1234 5678"
            onSubmitEditing={() => look(typed)}
          />
          <Button
            label={t("continue")}
            onPress={() => look(typed)}
            primary
            large
            disabled={act.busy || !typed.trim()}
          />
        </>
      )}
      <Notice text={act.error} danger />
    </Frame>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: "row", alignItems: "center", gap: space[2] },
  title: { ...type.t3, flex: 1 },
  ask: { flexDirection: "row", alignItems: "center", gap: space[3] },
  tv: {
    width: 44,
    height: 44,
    borderRadius: radius.pill,
    backgroundColor: color.ink3,
    alignItems: "center",
    justifyContent: "center",
  },
  grow: { flex: 1, gap: 2 },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  toast: { alignItems: "flex-start" },
});
