// Admin → people (board DeskAdmin, derived from the video app's AdminPeople): who is in the household with their role,
// invites (link and QR, shown once, open ones listed and revocable), and the shared pieces of the person page.

import { OnceLink } from "@catodi/account-ui";
import { type Lang, languages } from "@catodi/i18n";
import { Button, Choice, color, Field, Notice, Row, radius, space, type } from "@catodi/ui-core";
import { router } from "expo-router";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useAction, useLoad } from "./account.tsx";
import { account } from "./api.ts";
import { lang, languageNames, t, when } from "./i18n.ts";
import { useSession } from "./session.tsx";

/** The listener's role: the shared word for it is the video app's viewer. */
export const roleKey = { viewer: "musicRoleListener", manager: "roleManager", admin: "roleAdmin" } as const;

/** A destructive button that asks once more before it runs. */
export function Confirm({ label, ask, onConfirm }: { label: string; ask: string; onConfirm: () => void }) {
  const [asking, setAsking] = useState(false);
  if (!asking)
    return (
      <View style={styles.buttons}>
        <Button label={label} onPress={() => setAsking(true)} danger variant="outline" />
      </View>
    );
  return (
    <View style={styles.stack}>
      <Notice text={ask} />
      <View style={styles.buttons}>
        <Button
          label={t("confirmYes")}
          onPress={() => {
            setAsking(false);
            onConfirm();
          }}
          danger
          autoFocus
        />
        <Button label={t("cancel")} onPress={() => setAsking(false)} variant="outline" />
      </View>
    </View>
  );
}

export function People() {
  const { me, methods } = useSession();
  const [name, setName] = useState("");
  const [proxyEmail, setProxyEmail] = useState("");
  const [oidcEmail, setOidcEmail] = useState("");
  const [language, setLanguage] = useState<Lang>(lang());
  const users = useLoad(() => account.people.list(), []);
  const invites = useLoad(() => account.invites.list(), []);
  const [role, setRole] = useState<"viewer" | "manager">("viewer");
  const [link, setLink] = useState<string | null>(null);
  const act = useAction();
  const invite = () =>
    act.run(async () => {
      const made = await account.invites.create({ role, uses: 1, expiresInDays: 3 });
      setLink(made.link.url);
      invites.reload();
    });
  const revoke = (iv: string) =>
    act.run(async () => {
      await account.invites.revoke(iv);
      invites.reload();
    });
  // Someone who signs in through the proxy or the identity provider: by name and the e-mail it vouches for.
  const add = () =>
    act.run(async () => {
      await account.people.create({
        name: name.trim(),
        language,
        proxyEmail: proxyEmail.trim() || null,
        oidcEmail: oidcEmail.trim() || null,
        access: {
          role: "viewer",
          flags: { request: true, autoApprove: false, download: false, manageCollections: false },
          libraries: null,
        },
      });
      setName("");
      setProxyEmail("");
      setOidcEmail("");
      users.reload();
    });
  return (
    <>
      <View style={styles.group}>
        <Text role="heading" aria-level={2} style={type.t2}>
          {t("adminUsers")}
        </Text>
        {users.data?.items.map((u) => (
          <Row
            key={u.id}
            title={u.name}
            detail={[
              t(roleKey[u.access.role]),
              u.id === me?.person.id ? t("usersYou") : u.access.disabled ? t("userDisabled") : null,
              u.lastSeenAt ? t("deviceLastSeen", { when: when(u.lastSeenAt) }) : t("usersNever"),
            ]
              .filter(Boolean)
              .join(" · ")}
            onPress={() => router.push({ pathname: "/admin/[us]", params: { us: u.id } })}
          />
        ))}
        <Notice text={users.error ?? null} danger />
      </View>
      <View style={styles.group}>
        <Text role="heading" aria-level={2} style={type.t2}>
          {t("inviteTitle")}
        </Text>
        {link ? <OnceLink url={link} title={t("inviteLink")} /> : null}
        <Choice
          label={t("role")}
          options={(["viewer", "manager"] as const).map((r) => ({ value: r, label: t(roleKey[r]) }))}
          value={role}
          onChange={setRole}
        />
        <View style={styles.buttons}>
          <Button label={t("inviteMake")} icon="plus" onPress={invite} primary disabled={act.busy} />
        </View>
        {invites.data && !invites.data.items.length && !link ? <Notice text={t("invitesNone")} /> : null}
        {invites.data?.items.map((i) => (
          <Row
            key={i.id}
            title={t("inviteOpen", { role: t(roleKey[i.role]) })}
            detail={t("inviteUntil", { when: when(i.expiresAt), n: i.usesLeft })}
            end={<Button label={t("revoke")} variant="outline" onPress={() => revoke(i.id)} />}
          />
        ))}
        <Notice text={act.error} danger />
      </View>
      {methods?.proxy || methods?.oidc ? (
        <View style={styles.group}>
          <Text role="heading" aria-level={2} style={type.t2}>
            {t("userAdd")}
          </Text>
          <Notice text={t("userAddIntro")} />
          <Field label={t("name")} value={name} onChangeText={setName} />
          {methods.proxy ? (
            <Field
              label={t("userProxyEmail")}
              value={proxyEmail}
              onChangeText={setProxyEmail}
              keyboardType="email-address"
              autoCapitalize="none"
            />
          ) : null}
          {methods.oidc ? (
            <Field
              label={t("userOidcEmail")}
              value={oidcEmail}
              onChangeText={setOidcEmail}
              keyboardType="email-address"
              autoCapitalize="none"
            />
          ) : null}
          <Choice
            label={t("language")}
            options={languages.map((l) => ({ value: l, label: languageNames[l] }))}
            value={language}
            onChange={setLanguage}
          />
          <View style={styles.buttons}>
            <Button
              label={t("userAddButton")}
              variant="outline"
              onPress={add}
              disabled={act.busy || !name.trim() || !(proxyEmail.trim() || oidcEmail.trim())}
            />
          </View>
        </View>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  group: { gap: space[3], padding: space[4], borderRadius: radius.md, backgroundColor: color.ink2, maxWidth: 960 },
  stack: { gap: space[3] },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: space[3] },
});
