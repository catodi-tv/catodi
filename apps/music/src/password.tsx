// Settings → Password (auth spec §7): set or change the password; a step-up, so it asks for the authenticator code
// when two-step sign-in is on. Shown where the server lets this person use a password.
import { Button, color, Field, Notice, radius, space, type } from "@catodi/ui-core";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useStepUp } from "./account.tsx";
import { account } from "./api.ts";
import { t } from "./i18n.ts";
import { useSession } from "./session.tsx";

export function Password() {
  const { me, methods } = useSession();
  const [password, setPassword] = useState("");
  const [saved, setSaved] = useState(false);
  const act = useStepUp();
  if (!me || !(methods?.password === "everyone" || (methods?.password === "admins" && me.role === "admin")))
    return null;
  const change = () =>
    act.run(async (totpCode) => {
      await account.signIn.setPassword({ password, totpCode });
      setPassword("");
      setSaved(true);
    });
  return (
    <View style={styles.group}>
      <Text role="heading" aria-level={2} style={[type.overline, { color: color.dust }]}>
        {t("password")}
      </Text>
      <Field
        label={t("passwordNew")}
        hint={t("passwordHint")}
        value={password}
        onChangeText={(v) => {
          setPassword(v);
          setSaved(false);
        }}
        secureTextEntry
        autoComplete="new-password"
      />
      <View style={styles.row}>
        <Button
          label={t("passwordChange")}
          variant="outline"
          onPress={change}
          disabled={act.busy || act.asking || password.length < 8}
        />
      </View>
      {act.field}
      {saved ? <Notice text={t("passwordChanged")} /> : null}
      <Notice text={act.error} danger />
    </View>
  );
}

const styles = StyleSheet.create({
  group: { gap: space[3], padding: space[4], borderRadius: radius.md, backgroundColor: color.ink2, maxWidth: 640 },
  row: { flexDirection: "row", flexWrap: "wrap", gap: space[3] },
});
