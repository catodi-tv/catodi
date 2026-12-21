// Code sign-in (auth spec §10), the waiting side, on every client that is not signed in yet (phone, web, TV): the
// code from POST /api/v1/device-codes on screen, and a signed-in device approves it (by scanning the QR or typing the
// code on its approve page). The loop is packages/account codeSignIn, the one tv-web runs too.
import { call, codeSignIn, errorKey, linkAddress, showCode } from "@catodi/account";
import { Button, color, isTV, Notice, Qr, space, type } from "@catodi/ui-core";
import { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { t } from "./i18n.ts";
import { Brand, Frame, H1, Panel, usePhone } from "./look.tsx";
import { api, deviceInput, serverBase } from "./server.ts";
import { useSession } from "./session.tsx";

/**
 * `onBack` back to the password form (not on a TV, where this is the sign-in). `beside`: only the card, stacked, for
 * beside the password form on a desk-wide screen (its own page otherwise); it polls only while it is drawn.
 */
export function CodeSignIn({
  serverName,
  onBack,
  beside,
}: {
  serverName?: string;
  onBack?: () => void;
  beside?: boolean;
}) {
  const { signedIn } = useSession();
  const phone = usePhone() || !!beside;
  // `link` (with the code) goes into the QR, `url` (without) is what a person types.
  const [shown, setShown] = useState<{ code: string; url: string; link: string } | null>(null);
  // Why no code is waiting: declined on the approving device, or the request failed (the server unreachable, iOS still
  // asking for local network access); either way Sign in starts a new code.
  const [failed, setFailed] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: round restarts the code after a refusal
  useEffect(() => {
    let live = true;
    setFailed(null);
    codeSignIn(
      {
        start: () => call(api().POST("/api/v1/device-codes", { body: { device: deviceInput() } })),
        poll: (pollToken) => call(api().POST("/api/v1/device-codes/poll", { body: { pollToken } })),
      },
      (s) => setShown({ code: s.code, url: linkAddress(s.verificationUrl), link: s.verificationUrl }),
      (ms) => new Promise((r) => setTimeout(r, ms)),
      () => live,
    ).then(
      (res) => (res === "denied" ? setFailed(t("tvCodeDenied")) : res && signedIn(res)),
      (e) => setFailed(t(errorKey(e))),
    );
    return () => {
      live = false;
    };
  }, [round, signedIn]);
  const qr = shown && !failed ? <Qr value={shown.link} size={isTV ? 360 : 220} label={t("codeQr")} /> : null;
  const body = (
    <View style={[styles.pair, phone && styles.stack]}>
      {phone ? qr : null}
      <View style={[styles.steps, phone && styles.stackSteps]}>
        {shown ? (
          <>
            <Text style={[type.body, styles.line]}>
              {t("tvCodeScan")} {t("tvCodeOpen", { url: shown.url })}
            </Text>
            <Text style={[styles.code, !isTV && styles.codeSmall]} selectable>
              {showCode(shown.code)}
            </Text>
          </>
        ) : null}
        {failed ? (
          <>
            <Notice text={failed} danger />
            <Button label={t("signIn")} onPress={() => setRound((r) => r + 1)} primary large />
          </>
        ) : (
          <Text style={[type.body, styles.line]}>{t("tvCodeWaiting")}</Text>
        )}
      </View>
      {phone ? null : qr}
    </View>
  );
  if (beside)
    return (
      <Panel>
        <Text role="heading" aria-level={2} style={type.section}>
          {t("signInWithCode")}
        </Text>
        {body}
      </Panel>
    );
  return (
    // As on tv-web: the steps and the code on the left, the QR (the approval page with the code) on the right; on a
    // phone the QR comes first, under the title.
    <Frame width={isTV ? 1040 : 560} middle>
      <Panel>
        <Brand server={serverName} />
        <H1 text={t("tvCodeTitle", { server: serverName ?? serverBase() })} />
        {body}
        {onBack ? <Button label={t("back")} onPress={onBack} variant="ghost" /> : null}
      </Panel>
    </Frame>
  );
}

const styles = StyleSheet.create({
  pair: { flexDirection: "row", alignItems: "center", gap: space[12] },
  stack: { flexDirection: "column", gap: space[6] },
  steps: { flex: 1, gap: space[5] },
  stackSteps: { flex: 0, alignSelf: "stretch" },
  line: { color: color.dust },
  code: { ...type.display, color: color.amber, letterSpacing: 4, marginVertical: space[4] },
  codeSmall: { fontSize: 40, lineHeight: 48, marginVertical: space[2] },
});
