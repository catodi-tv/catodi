// Settings → Security (auth spec §17, §18): two-step sign-in with an authenticator app and the household's identity
// provider. What shows and how each step goes is packages/account-ui's useSecurity, the same as in Catodi Music; this
// file only draws it (sections on the settings side page).
import { SignIn, useSecurity } from "@catodi/account-ui";
import { Button, Field, Notice, Qr, Section, type } from "@catodi/ui-core";
import { useLocalSearchParams } from "expo-router";
import { Platform, Text } from "react-native";
import { SidePage } from "../../src/admin-ui";
import { t, when } from "../../src/i18n";

// Without a role the text kept the browser's default black on the dark page: the key could not be read (W5.6).
const mono = {
  fontFamily: Platform.select({ ios: "Menlo", android: "monospace", default: "ui-monospace, monospace" }),
};

export default function Security() {
  const { error } = useLocalSearchParams<{ error?: string }>();
  const s = useSecurity(error);
  const { act, oidc, notice, totp } = s;
  if (!s.me) return null;
  return (
    <SidePage kind="settings" title={t("securityTitle")}>
      <Notice text={t("totpIntro")} />
      {s.codes ? (
        <Section title={t("totpRecoveryTitle")}>
          <Notice text={t("totpRecoveryOnce")} />
          <Text selectable testID="recovery-codes" style={[type.body, mono]}>
            {s.codes.join("\n")}
          </Text>
          <Button label={t("done")} onPress={s.doneCodes} primary />
        </Section>
      ) : s.enrolment ? (
        <Section title={t("totpSetUp")}>
          <Notice text={t("totpScan")} />
          <Qr value={s.enrolment.otpauthUrl} size={240} label={t("qrLabel")} />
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
          <Button label={t("totpTurnOn")} onPress={s.confirm} primary disabled={act.busy || s.code.length !== 6} />
          <Button label={t("cancel")} onPress={s.cancel} />
        </Section>
      ) : totp.on ? (
        <Section title={t("totpTitle")}>
          <Notice text={t("totpIsOn", { n: totp.recoveryCodesLeft })} />
          {totp.recoveryCodesLeft <= 3 ? <Notice text={t("totpFewCodes")} danger /> : null}
          <Button label={t("totpRenew")} onPress={s.renew} disabled={act.busy || act.asking} />
          <Button label={t("totpTurnOff")} onPress={s.turnOff} danger disabled={act.busy || act.asking} />
        </Section>
      ) : (
        <Section title={t("totpTitle")}>
          <Notice text={t("totpIsOff")} />
          <Button label={t("totpStart")} onPress={s.start} primary disabled={act.busy || act.asking} />
        </Section>
      )}
      {oidc ? (
        <Section title={t("securityOidcTitle")}>
          <Notice
            text={t(
              !oidc.linked ? "securityOidcNotLinked" : oidc.email ? "securityOidcLinkedAs" : "securityOidcLinked",
              { name: oidc.name, email: oidc.email ?? "" },
            )}
          />
          {oidc.linked ? (
            <Button
              label={t("securityOidcDisconnect", { name: oidc.name })}
              onPress={() => s.step("unlink")}
              danger
              disabled={act.busy || act.asking}
            />
          ) : null}
          {oidc.connect ? (
            <Button
              label={t(oidc.linked ? "securityOidcReplace" : "securityOidcConnect", { name: oidc.name })}
              onPress={() => s.step("connect")}
              primary={!oidc.linked}
              disabled={act.busy || act.asking}
            />
          ) : oidc.linked ? null : (
            <Notice text={t("securityOidcWebOnly")} />
          )}
          {notice ? (
            <>
              <Notice text={t(notice.key, notice)} danger />
              <Button label={t("securityOidcNoticeOk")} onPress={s.dismissNotice} />
            </>
          ) : null}
          {s.unlinked ? <Notice text={s.unlinked} /> : null}
          {s.linkError ? <Notice text={s.linkError} danger /> : null}
        </Section>
      ) : null}
      {act.field}
      {act.again ? <SignIn again={act.again} /> : null}
      <Notice text={act.error} danger />
    </SidePage>
  );
}
