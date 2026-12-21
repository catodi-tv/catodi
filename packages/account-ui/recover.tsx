// A recovery link (auth spec §11), the same in both apps: sign this device in, and set a new password when one is
// typed and allowed. The sign-in card of board SignInDesk.
import { factorOf, needsSecond } from "@catodi/account";
import { Button, Field, Notice } from "@catodi/ui-core";
import { useState } from "react";
import { config } from "./config.ts";
import { takeFragment, useAction } from "./hooks.tsx";
import { t } from "./i18n.ts";
import { Frame, H1, Panel } from "./look.tsx";
import { account, deviceInput } from "./server.ts";
import { useSession } from "./session.tsx";

export function Recover({ token: param }: { token?: string }) {
  const [token] = useState(() => takeFragment("t", param));
  const [password, setPassword] = useState("");
  // A mailed link of a person with TOTP needs a code too (auth spec §11).
  const [second, setSecond] = useState<string | null>(null);
  const { signedIn } = useSession();
  const act = useAction();
  const redeem = () =>
    act.run(async () => {
      const factor = second ? factorOf(second) : {};
      const body = { token, ...(password ? { password } : {}), device: deviceInput(), ...factor };
      try {
        await signedIn(await account.signIn.redeem(body));
      } catch (e) {
        if (needsSecond(e)) return setSecond("");
        throw e;
      }
      config().go("/");
    });
  return (
    <Frame width={460} middle>
      <Panel>
        <H1 text={t("recoverTitle")} />
        {token ? (
          <>
            <Notice text={t("recoverIntro")} />
            <Field
              label={t("passwordNew")}
              hint={t("passwordOptionalHint")}
              value={password}
              onChangeText={setPassword}
              secureTextEntry
              autoComplete="new-password"
              autoFocus
            />
            {second !== null ? (
              <Field
                label={t("totpSignIn")}
                hint={t("totpSignInHint")}
                value={second}
                onChangeText={setSecond}
                autoComplete="one-time-code"
                autoCapitalize="none"
                autoFocus
                onSubmitEditing={redeem}
              />
            ) : null}
            <Button
              label={t("recoverButton")}
              onPress={redeem}
              primary
              large
              disabled={act.busy || (!!password && password.length < 8) || second === ""}
            />
          </>
        ) : null}
        <Notice text={token ? act.error : t("auth.recovery-invalid")} danger />
      </Panel>
    </Frame>
  );
}
