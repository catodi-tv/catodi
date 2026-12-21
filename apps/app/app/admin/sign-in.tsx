// Admin → Sign-in: the password mode, the household's sign-in proxy and its identity provider (auth spec §§4-5, 17).
// Secrets are typed on the secret page only; the proxy secret comes only from the server's environment (ADMIN-18). Saving is all or nothing; `blocked` without a working proxy or OIDC is
// refused by the server.

import type { Schemas } from "@catodi/client";
import { Button, Choice, Field, Notice, Section } from "@catodi/ui-core";
import { router } from "expo-router";
import { useEffect, useState } from "react";
import { AdminPage } from "../../src/admin-ui";
import { ApiError, api, call, errorKey } from "../../src/api";
import { useAction, useLoad } from "../../src/hooks";
import { t } from "../../src/i18n";
import { useSession } from "../../src/session";

type Mode = "everyone" | "admins" | "blocked";

export default function SignInSettings() {
  const { refresh, methods } = useSession();
  const settings = useLoad(() => call(api().GET("/api/v1/settings")), []);
  const value = (key: string) => settings.data?.items.find((i) => i.key === key);
  const [mode, setMode] = useState<Mode>("everyone");
  const [header, setHeader] = useState("");
  const [trusted, setTrusted] = useState("");
  const [oidc, setOidc] = useState({ issuer: "", clientId: "", name: "", allowed: "", admins: "" });
  const [tested, setTested] = useState<Schemas["OidcTest"] | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const act = useAction();

  useEffect(() => {
    if (!settings.data) return;
    const v = (key: string) => {
      const i = settings.data?.items.find((x) => x.key === key);
      return i?.value ?? i?.default;
    };
    setMode(v("auth.passwordMode") as Mode);
    setHeader(String(v("auth.proxyHeader") ?? ""));
    setTrusted(((v("auth.proxyTrusted") as string[] | undefined) ?? []).join(", "));
    setOidc({
      issuer: String(v("auth.oidcIssuer") ?? ""),
      clientId: String(v("auth.oidcClientId") ?? ""),
      name: String(v("auth.oidcName") ?? ""),
      allowed: ((v("auth.oidcAllowedGroups") as string[] | undefined) ?? []).join(", "),
      admins: ((v("auth.oidcAdminGroups") as string[] | undefined) ?? []).join(", "),
    });
  }, [settings.data]);

  const list = (s: string) =>
    s
      .split(/[\s,]+/)
      .map((x) => x.trim())
      .filter(Boolean);
  const groups = (s: string) =>
    s
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean);

  const save = () =>
    act.run(async () => {
      const values = {
        "auth.passwordMode": mode,
        "auth.proxyHeader": header.trim(),
        "auth.proxyTrusted": list(trusted),
        "auth.oidcIssuer": oidc.issuer.trim(),
        "auth.oidcClientId": oidc.clientId.trim(),
        "auth.oidcName": oidc.name.trim() || "OIDC",
        "auth.oidcAllowedGroups": groups(oidc.allowed),
        "auth.oidcAdminGroups": groups(oidc.admins),
      };
      await call(api().PATCH("/api/v1/settings", { body: { values } }));
      setSaved(t("saved"));
      settings.reload();
      await refresh();
    });

  const test = () =>
    act.run(async () => {
      setTested(null);
      setTested(await call(api().POST("/api/v1/auth/oidc/test")));
    });
  const field = (key: keyof typeof oidc) => (v: string) => setOidc((o) => ({ ...o, [key]: v }));

  const oidcSecretSet = !!value("auth.oidcClientSecret")?.set;
  const publicUrl = String(value("server.publicUrl")?.value ?? "");
  const publicEnv = value("server.publicUrl")?.env;
  return (
    <AdminPage title={t("adminSignIn")}>
      {settings.data ? (
        <Section title={t("publicAddress")}>
          {/* Read-only (ADMIN-5): it comes from the environment or from setup, never typed here. */}
          <Notice
            text={
              !publicUrl
                ? t("publicAddressUnknown")
                : publicEnv
                  ? t("publicAddressFromEnv", { url: publicUrl, env: publicEnv })
                  : t("publicAddressFromSetup", { url: publicUrl })
            }
          />
        </Section>
      ) : null}
      <Section title={t("passwordMode")}>
        <Choice
          label={t("passwordModeLabel")}
          options={[
            { value: "everyone" as const, label: t("modeEveryone") },
            { value: "admins" as const, label: t("modeAdmins") },
            { value: "blocked" as const, label: t("modeBlocked") },
          ]}
          value={mode}
          onChange={setMode}
        />
        <Notice
          text={t(mode === "everyone" ? "modeEveryoneHint" : mode === "admins" ? "modeAdminsHint" : "modeBlockedHint")}
        />
      </Section>
      <Section title={t("proxyTitle")}>
        <Notice text={t("proxyIntro")} />
        <Field
          label={t("proxyTrusted")}
          hint={t("proxyTrustedHint")}
          value={trusted}
          onChangeText={setTrusted}
          autoCapitalize="none"
        />
        <Field
          label={t("proxyHeader")}
          hint={t("proxyHeaderHint")}
          value={header}
          onChangeText={setHeader}
          autoCapitalize="none"
        />
        {/* Read-only: CATODI_PROXY_SECRET is the only place the secret is set; methods.proxy says whether it is in force. */}
        <Notice text={methods?.proxy ? t("proxySecretSet") : t("proxySecretNotSet")} />
      </Section>
      <Section title={t("oidcTitle")}>
        <Notice text={t("oidcIntro")} />
        {publicUrl ? (
          <Notice text={t("oidcCallback", { url: `${publicUrl}/api/v1/auth/oidc/callback` })} />
        ) : (
          <Notice text={t("oidcNeedsPublicUrl")} danger />
        )}
        <Field
          label={t("oidcIssuer")}
          hint={t("oidcIssuerHint")}
          value={oidc.issuer}
          onChangeText={field("issuer")}
          autoCapitalize="none"
        />
        <Field label={t("oidcClientId")} value={oidc.clientId} onChangeText={field("clientId")} autoCapitalize="none" />
        <Notice text={oidcSecretSet ? t("oidcSecretSet") : t("oidcSecretNotSet")} />
        <Button
          label={t("oidcSecretEdit")}
          onPress={() => router.push({ pathname: "/settings/secrets/[key]", params: { key: "auth.oidcClientSecret" } })}
        />
        <Field label={t("oidcName")} hint={t("oidcNameHint")} value={oidc.name} onChangeText={field("name")} />
        <Field
          label={t("oidcAllowedGroups")}
          hint={t("oidcAllowedGroupsHint")}
          value={oidc.allowed}
          onChangeText={field("allowed")}
          autoCapitalize="none"
        />
        <Field
          label={t("oidcAdminGroups")}
          hint={t("oidcAdminGroupsHint")}
          value={oidc.admins}
          onChangeText={field("admins")}
          autoCapitalize="none"
        />
        <Button label={t("oidcTest")} onPress={test} disabled={act.busy} />
        {tested ? (
          <Notice
            text={
              tested.ok
                ? t("oidcTestOk", { issuer: tested.issuer ?? "" })
                : t(errorKey(new ApiError(tested.error ?? "", 0)))
            }
            danger={!tested.ok}
          />
        ) : null}
      </Section>
      <Button label={t("save")} onPress={save} primary disabled={act.busy || !settings.data} />
      <Notice text={act.error ?? settings.error ?? saved} danger={!!(act.error ?? settings.error)} />
    </AdminPage>
  );
}
