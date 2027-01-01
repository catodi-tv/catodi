// Admin → one person (derived from the video app's person page): role, disable, a recovery link (shown once), turning
// their two-step sign-in off, their devices, delete. The last admin cannot be demoted or removed (core/identity says so).
import { OnceLink } from "@catodi/account-ui";
import type { Schemas } from "@catodi/client";
import { Button, Check, Choice, Field, Notice, Row, Section } from "@catodi/ui-core";
import { useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { View } from "react-native";
import { useAction, useLoad } from "../../src/account";
import { AdminSubPage } from "../../src/admin-page";
import { account } from "../../src/api";
import { platformName, t, when } from "../../src/i18n";
import { Confirm, roleKey } from "../../src/people";
import { useSession } from "../../src/session";
import { backOr } from "../../src/shell";

/** A button as wide as its words, not as the page. */
const left = { alignSelf: "flex-start" } as const;

export default function Person() {
  const { us } = useLocalSearchParams<{ us: string }>();
  const user = useLoad(() => account.people.get(us), [us]);
  const devices = useLoad(() => account.devices.of(us), [us]);
  const { me, methods } = useSession();
  const [oidcEmail, setOidcEmail] = useState("");
  const [link, setLink] = useState<string | null>(null);
  const act = useAction();
  const u = user.data;
  const reload = () => account.people.get(us).then(user.setData);
  const setAccess = (change: Partial<Schemas["Access"]>) =>
    act.run(async () => {
      if (!u) return;
      await account.people.setAccess(us, { ...u.access, ...change });
      await reload();
    });
  return (
    <AdminSubPage title={u?.name ?? t("adminUsers")} back="/admin">
      {u ? (
        <>
          <Notice
            text={[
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
                    await reload();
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
              <View style={left}>
                <Button
                  label={t("userOidcSave")}
                  variant="outline"
                  disabled={act.busy || !oidcEmail.trim()}
                  onPress={() =>
                    act.run(async () => {
                      await account.people.setOidcEmail(us, oidcEmail.trim());
                      setOidcEmail("");
                      await reload();
                    })
                  }
                />
              </View>
            </Section>
          ) : null}
          <Section title={t("userRecovery")}>
            <Notice text={t("userRecoveryIntro")} />
            {link ? (
              <OnceLink url={link} title={t("userRecoveryLink")} />
            ) : (
              <View style={left}>
                <Button
                  label={t("userRecoveryMake")}
                  variant="outline"
                  disabled={act.busy}
                  onPress={() => act.run(async () => setLink((await account.people.recoveryLink(us)).url))}
                />
              </View>
            )}
          </Section>
          {u.totp && u.id !== me?.person.id ? (
            <Section title={t("userTotp")}>
              <Notice text={t("userTotpIntro")} />
              <Confirm
                label={t("userTotpReset")}
                ask={t("userTotpResetAsk", { name: u.name })}
                onConfirm={() =>
                  act.run(async () => {
                    await account.people.resetTotp(us);
                    await reload();
                  })
                }
              />
            </Section>
          ) : null}
          <Section title={t("devicesTitle")}>
            {devices.data?.items.length === 0 ? <Notice text={t("devicesNone")} /> : null}
            {devices.data?.items.map((d) => (
              <Row
                key={d.id}
                title={d.name}
                detail={`${platformName(d.platform)} · ${t("deviceLastSeen", { when: when(d.lastSeenAt) })}`}
                end={
                  <Button
                    label={t("signOutDevice")}
                    variant="outline"
                    onPress={() =>
                      act.run(async () => {
                        await account.devices.revokeOf(us, d.id);
                        devices.setData(await account.devices.of(us));
                      })
                    }
                  />
                }
              />
            ))}
          </Section>
          {u.id === me?.person.id ? null : (
            <Confirm
              label={t("userDelete")}
              ask={t("userDeleteAsk", { name: u.name })}
              onConfirm={() =>
                act.run(async () => {
                  await account.people.remove(us);
                  backOr("/admin")();
                })
              }
            />
          )}
        </>
      ) : null}
      <Notice text={act.error ?? user.error ?? null} danger />
    </AdminSubPage>
  );
}
