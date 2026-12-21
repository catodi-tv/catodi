// Settings → Two-step sign-in (auth spec §17, §18), drawn the Music way (one group in Settings). What shows and how
// each step goes is packages/account-ui's useSecurity, the same as in the Catodi app. Admin rights for AI agents need
// two-step. The OIDC link's way back comes through app/settings/security.tsx as `?oidcError=`.
import { SignIn, useSecurity } from "@catodi/account-ui";
import { Button, color, Field, Notice, Qr, radius, space, type } from "@catodi/ui-core";
import { useLocalSearchParams } from "expo-router";
import { Platform, StyleSheet, Text, View } from "react-native";
import { t, when } from "./i18n.ts";

const mono = {
  fontFamily: Platform.select({ ios: "Menlo", android: "monospace", default: "ui-monospace, monospace" }),
};

export function Security() {
  const { oidcError } = useLocalSearchParams<{ oidcError?: string }>();
  const s = useSecurity(oidcError);
  const { act, oidc, notice, totp } = s;
  if (!s.me) return null;
  return (
    <View style={styles.group}>
      <Text role="heading" aria-level={2} style={[type.overline, { color: color.dust }]}>
        {t("totpTitle")}
      </Text>
      {s.codes ? (
        <>
          <Notice text={t("totpRecoveryOnce")} />
          <Text selectable testID="recovery-codes" style={[type.body, mono]}>
            {s.codes.join("\n")}
          </Text>
          <View style={styles.row}>
            <Button label={t("done")} onPress={s.doneCodes} />
          </View>
        </>
      ) : s.enrolment ? (
        <>
          <Notice text={t("totpScan")} />
          <Qr value={s.enrolment.otpauthUrl} size={200} label={t("qrLabel")} />
          <Notice text={t("totpKey")} />
          <Text selectable testID="totp-secret" style={[type.body, mono]}>
            {s.enrolment.secret.replace(/(.{4})/g, "$1 ").trim()}
          </Text>
          <Notice text={t("totpUntil", { when: when(s.enrolment.expiresAt) })} />
          <Field
            label={t("totpCode")}
            value={s.code}
            onChangeText={s.setCode}
            inputMode="numeric"
            autoComplete="one-time-code"
            autoFocus
            onSubmitEditing={s.confirm}
          />
          <View style={styles.row}>
            <Button label={t("totpTurnOn")} onPress={s.confirm} disabled={act.busy || s.code.length !== 6} />
            <Button label={t("cancel")} variant="outline" onPress={s.cancel} />
          </View>
        </>
      ) : totp.on ? (
        <>
          <Notice text={t("totpIsOn", { n: totp.recoveryCodesLeft })} />
          {totp.recoveryCodesLeft <= 3 ? <Notice text={t("totpFewCodes")} danger /> : null}
          <View style={styles.row}>
            <Button label={t("totpRenew")} variant="outline" disabled={act.busy || act.asking} onPress={s.renew} />
            <Button
              label={t("totpTurnOff")}
              variant="outline"
              danger
              disabled={act.busy || act.asking}
              onPress={s.turnOff}
            />
          </View>
        </>
      ) : (
        <>
          <Notice text={t("totpIsOff")} />
          {s.me.role === "admin" ? <Text style={type.meta}>{t("musicSecurityAgents")}</Text> : null}
          <View style={styles.row}>
            <Button label={t("totpStart")} variant="outline" disabled={act.busy || act.asking} onPress={s.start} />
          </View>
        </>
      )}
      {act.field}
      {act.again ? <SignIn again={act.again} /> : null}
      <Notice text={act.error} danger />
      {oidc ? (
        <>
          <Text role="heading" aria-level={2} style={[type.overline, { color: color.dust, marginTop: space[4] }]}>
            {t("securityOidcTitle")}
          </Text>
          <Notice
            text={t(
              !oidc.linked ? "securityOidcNotLinked" : oidc.email ? "securityOidcLinkedAs" : "securityOidcLinked",
              { name: oidc.name, email: oidc.email ?? "" },
            )}
          />
          <View style={styles.row}>
            {oidc.linked ? (
              <Button
                label={t("securityOidcDisconnect", { name: oidc.name })}
                variant="outline"
                danger
                disabled={act.busy || act.asking}
                onPress={() => s.step("unlink")}
              />
            ) : null}
            {oidc.connect ? (
              <Button
                label={t(oidc.linked ? "securityOidcReplace" : "securityOidcConnect", { name: oidc.name })}
                variant="outline"
                disabled={act.busy || act.asking}
                onPress={() => s.step("connect")}
              />
            ) : null}
          </View>
          {!oidc.linked && !oidc.connect ? <Notice text={t("securityOidcWebOnly")} /> : null}
          {notice ? (
            <>
              <Notice text={t(notice.key, notice)} danger />
              <Button label={t("securityOidcNoticeOk")} onPress={s.dismissNotice} />
            </>
          ) : null}
          {s.unlinked ? <Notice text={s.unlinked} /> : null}
          {s.linkError ? <Notice text={s.linkError} danger /> : null}
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  group: { gap: space[3], padding: space[4], borderRadius: radius.md, backgroundColor: color.ink2, maxWidth: 640 },
  row: { flexDirection: "row", flexWrap: "wrap", gap: space[3] },
});
