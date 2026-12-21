// Sign in (auth spec §§4-6, 17), the same in both apps: name and password when the mode allows it, the household's
// sign-in proxy and its identity provider (OIDC) when they are on (native through the system browser, back to the
// product's own app link), and a code another signed-in device approves (code sign-in, auth spec §10) on every
// client. A TV has no keyboard worth typing on: it shows the code at once; a desk-wide screen (1024 and up, a tablet
// in landscape too) shows it beside the form, a narrower one behind the link. The web tries the proxy once quietly on
// load. Board SignInDesk: one card with the household's name; the household account first, then "or" and the
// password, which is the amber action (the household account is amber only when passwords are off). The same form,
// password part only, opens over a page for the link step-up (`again`, auth spec §17): confirm it's you, stay signed in.
import { ApiError, chosenLanguage, errorKey, submitPassword } from "@catodi/account";
import { Button, color, Dialog, Field, isTV, Notice, space, type } from "@catodi/ui-core";
import { type ComponentRef, type ReactNode, useEffect, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { CodeSignIn } from "./code-sign-in.tsx";
import { byProduct, config } from "./config.ts";
import { type Again, useAction } from "./hooks.tsx";
import { lang, t } from "./i18n.ts";
import { Brand, Frame, H1, LanguageField, OrLine, Panel, useDesk } from "./look.tsx";
import { oidcSignInNative, proxySignInNative } from "./native.ts";
import { account, deviceInput, isWeb, serverBase } from "./server.ts";
import { signedOutHere, useSession } from "./session.tsx";

/**
 * The sign-in page; `error` is the OIDC callback's `?error=oidc.…` on the web (auth spec §17); `withCode` opens the
 * code view (native deep link `catodi://sign-in?with=code`).
 */
export function SignInScreen({ error, withCode }: { error?: string; withCode?: boolean }) {
  const { methods } = useSession();
  const desk = useDesk() && !isTV;
  const [code, setCode] = useState(() => !!isTV || codeInHash() || !!withCode);
  // A deep link to the page already open brings new params, not a new screen.
  useEffect(() => {
    if (withCode) setCode(true);
  }, [withCode]);
  // On the web the code view is its own history entry (#code), so browser Back returns to the form.
  useEffect(() => {
    if (!isWeb || isTV) return;
    const sync = () => setCode(codeInHash());
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);
  const pushed = useRef(false);
  const show = (on: boolean) => {
    if (!isWeb || isTV) return setCode(on);
    if (on) {
      pushed.current = true;
      location.hash = "code";
    } else if (pushed.current) history.back();
    else {
      // Opened at #code (a reload): drop the fragment in place, nothing to go back to.
      history.replaceState(history.state, "", location.pathname + location.search);
      setCode(false);
    }
  };
  if (code) return <CodeSignIn serverName={methods?.serverName} onBack={isTV ? undefined : () => show(false)} />;
  if (desk) return <SignIn error={error} beside={<CodeSignIn beside />} />;
  return <SignIn error={error} onCode={() => show(true)} />;
}

const codeInHash = () => isWeb && typeof location !== "undefined" && location.hash === "#code";

/** `beside`: drawn next to the card (the code sign-in on a desk-wide screen). */
export function SignIn({
  again,
  error,
  onCode,
  beside,
}: {
  again?: Again;
  error?: string;
  onCode?: () => void;
  beside?: ReactNode;
}) {
  const { methods, signedIn, me } = useSession();
  const [name, setName] = useState(again ? (me?.person.name ?? "") : "");
  const [password, setPassword] = useState("");
  const [forgot, setForgot] = useState(false);
  // Name and password were right and the person has TOTP on: the second field (auth spec §18).
  const [second, setSecond] = useState<string | null>(null);
  const act = useAction();
  const button = useRef<ComponentRef<typeof View>>(null);
  const proxy = !!methods?.proxyHere;
  const oidc = methods?.oidc ?? null;
  const shown = act.error ?? (error?.startsWith("oidc.") ? t(errorKey(new ApiError(error, 0))) : null);

  // The quiet proxy try: an opaque redirect (the proxy's own sign-in) or any refusal just shows the buttons.
  useEffect(() => {
    if (again || !isWeb || !proxy || signedOutHere()) return;
    fetch("/api/v1/auth/proxy", {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ device: deviceInput() }),
    })
      .then((r) => (r.status === 200 ? r.json().then(signedIn) : undefined))
      .catch(() => {});
  }, [again, proxy, signedIn]);

  const withPassword = () =>
    act.run(async () => {
      const r = await submitPassword(account, { name, password, second }, again ? "again" : deviceInput());
      if (r === "second") return setSecond("");
      if (r === "confirmed") return again?.onDone();
      await signedIn(r);
    });
  const withProxy = () =>
    isWeb
      ? location.assign("/api/v1/auth/proxy/start")
      : act.run(async () => signedIn(await proxySignInNative(serverBase())));
  const withOidc = () =>
    isWeb
      ? location.assign("/api/v1/auth/oidc/start")
      : act.run(async () => signedIn(await oidcSignInNative(serverBase())));
  const recover = () =>
    act.run(async () => {
      await account.signIn.recovery(name);
      setForgot(true);
    });

  const passwords = methods?.password !== "blocked";
  const household = proxy || !!oidc;
  const fields = (
    <>
      <Field label={t("name")} value={name} onChangeText={setName} autoComplete="username" autoFocus={!again} />
      <Field
        label={t("password")}
        value={password}
        onChangeText={setPassword}
        secureTextEntry
        autoComplete="current-password"
        autoFocus={!!again}
        error={second === null ? shown : null}
        onSubmitEditing={second === null ? withPassword : undefined}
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
          error={shown}
          onSubmitEditing={withPassword}
        />
      ) : null}
      {/* Kept above the keyboard while typing (IOS-6). */}
      <View ref={button}>
        <Button
          label={t("signIn")}
          onPress={withPassword}
          primary
          large
          disabled={act.busy || !name.trim() || !password || second === ""}
        />
      </View>
    </>
  );
  if (again)
    return (
      <Dialog label={t("stepUpSignInTitle")} onClose={again.onCancel}>
        <Panel>
          <Brand server={methods?.serverName} />
          <H1 text={t("stepUpSignInTitle")} />
          <Notice text={t("stepUpSignIn")} />
          {fields}
          <Button label={t("cancel")} onPress={again.onCancel} variant="ghost" disabled={act.busy} />
        </Panel>
      </Dialog>
    );
  const card = (
    <Panel>
      <Brand server={methods?.serverName} />
      <H1 text={t(byProduct("signInTitle", "musicSignInTitle"))} />
      {proxy ? (
        <Button label={t("signInProxy")} onPress={withProxy} primary={!passwords} large disabled={act.busy} />
      ) : null}
      {oidc ? (
        <Button
          label={t("signInOidc", { name: oidc.name })}
          onPress={withOidc}
          primary={!passwords && !proxy}
          large
          disabled={act.busy}
        />
      ) : null}
      {household && passwords ? <OrLine /> : null}
      {passwords ? fields : <Notice text={shown ?? (household ? null : t("musicNoPassword"))} danger={!!shown} />}
      {methods?.recovery && passwords ? (
        forgot ? (
          <Notice text={t("recoverySent")} />
        ) : (
          <Button label={t("forgotPassword")} onPress={recover} variant="ghost" disabled={act.busy || !name.trim()} />
        )
      ) : null}
      {onCode ? <Button label={t("signInWithCode")} onPress={onCode} variant="ghost" disabled={act.busy} /> : null}
      {/* Native: an invite link (this server's or another's) goes through Connect, as on the first run (AND-15). */}
      {isWeb ? null : (
        <Button label={t("signInInvite")} onPress={() => config().go("/connect")} variant="ghost" disabled={act.busy} />
      )}
      <LanguageField value={lang()} onChange={chosenLanguage.set} />
      <Text style={[type.caption, styles.other]}>{t("signInOther")}</Text>
    </Panel>
  );
  return (
    <Frame width={beside ? 460 + space[6] + 380 : 460} middle keep={button}>
      {beside ? (
        <View style={styles.row}>
          <View style={styles.form}>{card}</View>
          <View style={styles.beside}>{beside}</View>
        </View>
      ) : (
        card
      )}
    </Frame>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "flex-start", gap: space[6] },
  form: { flex: 1 },
  beside: { width: 380 },
  other: { color: color.dust, textAlign: "center", marginTop: space[1] },
});
