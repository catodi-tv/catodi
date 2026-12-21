// First run (auth spec §8), the same flow in both apps: the setup code from the server log (in the link's fragment,
// or typed), then three questions (name, password, language) and the libraries offered from the folders under
// /media; how they are offered is the product's own (`libraries`: Catodi's picker of suggested movie and TV folders,
// Catodi Music's ticked music folders). The cat welcomes. Board SetupDesk: the glyph, the welcome and one card; in
// it name and language side by side, the password with its hint, the libraries and the one big amber button. Setup
// signs this device in; each app's router then goes on (Catodi home, Catodi Music Admin, where the first scan runs).
import { call } from "@catodi/account";
import type { Schemas } from "@catodi/client";
import type { Lang } from "@catodi/i18n";
import { Button, color, Field, Glyph, Notice, space, type } from "@catodi/ui-core";
import { type ComponentType, useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { byProduct } from "./config.ts";
import { takeFragment, useAction } from "./hooks.tsx";
import { lang, t } from "./i18n.ts";
import { Frame, H1, LanguageField, Panel, usePhone } from "./look.tsx";
import { api, deviceInput } from "./server.ts";
import { useSession } from "./session.tsx";

/** How a product offers its first libraries: from the folders, as a picker, back to what the server takes. */
export type Libraries<T> = {
  offer: (folders: Schemas["Folders"]) => T;
  /** The picker; it says itself when there is nothing to pick. */
  Pick: ComponentType<{ value: T; onChange: (next: T) => void }>;
  inputs: (value: T) => Schemas["LibraryInput"][];
  /** A name used twice, which blocks Finish. */
  clash?: (value: T) => string | null;
};

export function Setup<T>({ code: param, libraries }: { code?: string; libraries: Libraries<T> }) {
  const [code, setCode] = useState(() => takeFragment("code", param));
  const [fromLink] = useState(() => !!code);
  // A setup link opened in a tab that shows /setup already changes only the fragment.
  useEffect(() => {
    if (typeof window === "undefined" || !window.addEventListener) return;
    const take = () => {
      const next = takeFragment("code", undefined);
      if (next) setCode(next);
    };
    window.addEventListener("hashchange", take);
    return () => window.removeEventListener("hashchange", take);
  }, []);
  // Boxed, so a picker value that is itself null or a function stays a value.
  const [picks, setPicks] = useState<{ value: T } | null>(null);
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [language, setLanguage] = useState<Lang>(lang());
  const { signedIn } = useSession();
  const act = useAction();
  const phone = usePhone();
  const named = picks && libraries.clash ? libraries.clash(picks.value) : null;

  const check = () =>
    act.run(async () => {
      const folders = await call(api().POST("/api/v1/setup/folders", { body: { code: code.trim() } }));
      setPicks({ value: libraries.offer(folders) });
    });

  const finish = () =>
    act.run(async () => {
      const chosen = picks ? libraries.inputs(picks.value) : [];
      const body = {
        code: code.trim(),
        name: name.trim(),
        password,
        language,
        libraries: chosen,
        device: deviceInput(),
      };
      await signedIn(await call(api().POST("/api/v1/setup", { body })));
    });

  const Pick = libraries.Pick;
  return (
    <Frame width={640} gap={space[8]} haze={{ at: "50% 30% at 50% 0%", alpha: 0.12 }}>
      <View style={styles.welcome}>
        <Glyph size={90} />
        <H1 text={t(byProduct("setupTitle", "musicSetupTitle"))} style={styles.title} />
        <Text style={[type.bodyLg, styles.lead]}>{t(byProduct("setupIntro", "musicSetupIntro"))}</Text>
      </View>
      <Panel gap={space[6]}>
        {picks === null ? (
          <>
            <Field
              label={t("setupCode")}
              hint={t("setupCodeHint")}
              value={code}
              onChangeText={setCode}
              autoCapitalize="none"
              onSubmitEditing={check}
            />
            <Button label={t("continue")} onPress={check} primary large disabled={act.busy || !code.trim()} />
          </>
        ) : (
          <>
            <View style={[styles.pair, phone && styles.stack]}>
              <View style={!phone && styles.grow}>
                <Field label={t("yourName")} value={name} onChangeText={setName} autoComplete="name" autoFocus />
              </View>
              <View style={!phone && styles.language}>
                <LanguageField value={language} onChange={setLanguage} />
              </View>
            </View>
            <Field
              label={t("password")}
              hint={t("passwordHint")}
              value={password}
              onChangeText={setPassword}
              secureTextEntry
              autoComplete="new-password"
            />
            <Pick value={picks.value} onChange={(value) => setPicks({ value })} />
            {named ? <Notice text={t("pickerNameClash", { name: named })} danger /> : null}
            <Button
              label={t(byProduct("setupFinish", "musicSetupFinish"))}
              onPress={finish}
              primary
              large
              disabled={act.busy || !name.trim() || password.length < 8 || named !== null}
            />
          </>
        )}
        <Notice text={act.error} danger />
      </Panel>
      {fromLink ? <Text style={[type.caption, styles.lead, { color: color.dust }]}>{t("setupCodeTaken")}</Text> : null}
    </Frame>
  );
}

const styles = StyleSheet.create({
  welcome: { alignItems: "center", gap: space[4] },
  title: { fontSize: 40, lineHeight: 44, textAlign: "center" },
  lead: { color: color.sand, textAlign: "center" },
  pair: { flexDirection: "row", gap: space[4] },
  stack: { flexDirection: "column", gap: space[6] },
  grow: { flex: 1 },
  language: { width: 200 },
});
