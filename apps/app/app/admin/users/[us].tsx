// Admin → one person: role and flags, disable, the e-mail their identity provider vouches for (OIDC), a recovery
// link (shown once), turning their TOTP off, their devices, delete.
import type { Schemas } from "@catodi/client";
import { Button, Check, Choice, Field, Notice, Row, Section } from "@catodi/ui-core";
import { useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { AdminPage } from "../../../src/admin-ui";
import { account } from "../../../src/api";
import { useAction, useLoad } from "../../../src/hooks";
import { platformName, t, when } from "../../../src/i18n";
import { useSession } from "../../../src/session";
import { backOr, Confirm, OnceLink, roleKey } from "../../../src/ui";

type Access = Schemas["Access"];
const flagKey = {
  request: "flagRequest",
  autoApprove: "flagAutoApprove",
  download: "flagDownload",
  manageCollections: "flagManageCollections",
} as const;

export default function User() {
  const { us } = useLocalSearchParams<{ us: string }>();
  const user = useLoad(() => account.people.get(us), [us]);
  const devices = useLoad(() => account.devices.of(us), [us]);
  const { me } = useSession();
  const [link, setLink] = useState<string | null>(null);
  const [oidcEmail, setOidcEmail] = useState("");
  const { methods } = useSession();
  const act = useAction();
  const u = user.data;

  const setAccess = (change: Partial<Access>) =>
    act.run(async () => {
      if (!u) return;
      await account.people.setAccess(us, { ...u.access, ...change });
      user.reload();
    });
  const linkOidc = (email: string | null) =>
    act.run(async () => {
      await account.people.setOidcEmail(us, email);
      setOidcEmail("");
      user.reload();
    });
  const recovery = () => act.run(async () => setLink((await account.people.recoveryLink(us)).url));
  const revoke = (dv: string) =>
    act.run(async () => {
      await account.devices.revokeOf(us, dv);
      devices.reload();
    });
  const resetTotp = () =>
    act.run(async () => {
      await account.people.resetTotp(us);
      user.reload();
    });
  const remove = () =>
    act.run(async () => {
      await account.people.remove(us);
      backOr("/admin")();
    });

  return (
    <AdminPage title={u?.name ?? t("adminUsers")}>
      {u ? (
        <>
          <Notice
            text={[
              u.proxyEmail ? t("userProxyLinked", { email: u.proxyEmail }) : null,
              u.oidc.linked ? t("userOidcLinked") : null,
              u.oidc.email ? t("userOidcWaiting", { email: u.oidc.email }) : null,
              u.hasPassword ? t("userHasPassword") : t("userNoPassword"),
              u.totp ? t("userTotpOn") : null,
              u.lastSeenAt ? t("deviceLastSeen", { when: when(u.lastSeenAt) }) : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          />
          <Section title={t("userAccess")}>
            <Choice
              label={t("role")}
              options={(["viewer", "manager", "admin"] as const).map((r) => ({ value: r, label: t(roleKey[r]) }))}
              value={u.access.role}
              onChange={(role) => setAccess({ role })}
            />
            {(Object.keys(flagKey) as (keyof typeof flagKey)[]).map((f) => (
              <Check
                key={f}
                label={t(flagKey[f])}
                checked={u.access.flags[f]}
                onChange={(on) => setAccess({ flags: { ...u.access.flags, [f]: on } })}
              />
            ))}
            <Check
              label={t("userDisable")}
              detail={t("userDisableHint")}
              checked={u.access.disabled}
              onChange={(disabled) => setAccess({ disabled })}
            />
            {u.id === me?.person.id ? null : (
              <Check
                label={t("userLock")}
                detail={t("userLockHint")}
                checked={u.locked}
                onChange={(locked) =>
                  act.run(async () => {
                    await account.people.setLocked(us, locked);
                    user.reload();
                  })
                }
              />
            )}
          </Section>
          {methods?.oidc || u.oidc.linked || u.oidc.email ? (
            <Section title={t("oidcTitle")}>
              <Field
                label={t("userOidcEmail")}
                value={oidcEmail}
                onChangeText={setOidcEmail}
                keyboardType="email-address"
                autoCapitalize="none"
              />
              <Button
                label={t("userOidcSave")}
                onPress={() => linkOidc(oidcEmail.trim())}
                disabled={act.busy || !oidcEmail.trim()}
              />
              {u.oidc.linked || u.oidc.email ? (
                <Button label={t("userOidcUnlink")} onPress={() => linkOidc(null)} danger disabled={act.busy} />
              ) : null}
            </Section>
          ) : null}
          <Section title={t("userRecovery")}>
            <Notice text={t("userRecoveryIntro")} />
            {link ? (
              <OnceLink url={link} title={t("userRecoveryLink")} />
            ) : (
              <Button label={t("userRecoveryMake")} onPress={recovery} disabled={act.busy} />
            )}
          </Section>
          {u.totp && u.id !== me?.person.id ? (
            <Section title={t("userTotp")}>
              <Notice text={t("userTotpIntro")} />
              <Confirm label={t("userTotpReset")} ask={t("userTotpResetAsk", { name: u.name })} onConfirm={resetTotp} />
            </Section>
          ) : null}
          <Section title={t("devicesTitle")}>
            {devices.data?.items.length === 0 ? <Notice text={t("devicesNone")} /> : null}
            {(devices.data?.items ?? []).map((d) => (
              <Row
                key={d.id}
                title={d.name}
                detail={`${platformName(d.platform)} · ${t("deviceLastSeen", { when: when(d.lastSeenAt) })}`}
                end={<Button label={t("signOutDevice")} onPress={() => revoke(d.id)} danger />}
              />
            ))}
          </Section>
          <Confirm label={t("userDelete")} ask={t("userDeleteAsk", { name: u.name })} onConfirm={remove} />
        </>
      ) : null}
      <Notice text={act.error ?? user.error ?? null} danger />
    </AdminPage>
  );
}
