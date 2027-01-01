// Admin → Users: everyone in the household, invites (link and QR, shown once) and, behind a sign-in proxy or an
// identity provider (OIDC), adding a person by the e-mail the proxy or the provider vouches for. An admin without
// TOTP is asked once per device to turn it on (auth spec §18), dismissible; nobody is forced. Board: AdminPeople.
import { type Lang, languages } from "@catodi/i18n";
import {
  Avatar,
  Button,
  Choice,
  color,
  Empty,
  Field,
  Icon,
  Notice,
  Row,
  radius,
  Section,
  space,
  type,
} from "@catodi/ui-core";
import { router } from "expo-router";
import { useState } from "react";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { signInKeys } from "../../src/admin";
import { AdminPage, Table } from "../../src/admin-ui";
import { account } from "../../src/api";
import { useAction, useLoad } from "../../src/hooks";
import { lang, languageNames, t, when } from "../../src/i18n";
import { useSession } from "../../src/session";
import { OnceLink, roleKey } from "../../src/ui";

// ponytail: web remembers the dismissal in localStorage; native asks again after an app restart. A SecureStore
// slot would make it stick there too.
const PROMPT = "catodi.totpPromptDismissed";
let dismissedHere = false;
const promptDismissed = () => dismissedHere || globalThis.localStorage?.getItem(PROMPT) === "1";
const dismissPrompt = () => {
  dismissedHere = true;
  globalThis.localStorage?.setItem(PROMPT, "1");
};

export default function Users() {
  const { me, methods } = useSession();
  const [prompt, setPrompt] = useState(() => !promptDismissed());
  const users = useLoad(() => account.people.list(), []);
  const invites = useLoad(() => account.invites.list(), []);
  const [role, setRole] = useState<"viewer" | "manager">("viewer");
  const [days, setDays] = useState(7);
  const [link, setLink] = useState<string | null>(null);
  const [inviting, setInviting] = useState(false);
  const [name, setName] = useState("");
  const [proxyEmail, setProxyEmail] = useState("");
  const [oidcEmail, setOidcEmail] = useState("");
  const [language, setLanguage] = useState<Lang>(lang());
  const act = useAction();

  const invite = () =>
    act.run(async () => {
      const made = await account.invites.create({ role, expiresInDays: days });
      setLink(made.link.url);
      setInviting(false);
      invites.reload();
    });
  const revoke = (iv: string) =>
    act.run(async () => {
      await account.invites.revoke(iv);
      invites.reload();
    });
  const add = () =>
    act.run(async () => {
      const access = {
        role: "viewer" as const,
        flags: { request: true, autoApprove: false, download: false, manageCollections: false },
        libraries: null,
      };
      await account.people.create({
        name: name.trim(),
        language,
        proxyEmail: proxyEmail.trim() || null,
        oidcEmail: oidcEmail.trim() || null,
        access,
      });
      setName("");
      setProxyEmail("");
      setOidcEmail("");
      users.reload();
    });

  const phone = useWindowDimensions().width < 768;
  const seen = (u: { lastSeenAt: string | null }) => (u.lastSeenAt ? when(u.lastSeenAt) : t("usersNever"));
  const people = users.data?.items ?? [];
  const openInvites = invites.data?.items ?? [];
  return (
    <AdminPage
      title={t("adminUsers")}
      subtitle={people.length > 1 ? t("usersCount", { n: people.length }) : null}
      loading={!users.data && !users.error}
      action={
        link || inviting ? null : (
          <Button label={t("inviteSomeone")} icon="plus" onPress={() => setInviting(true)} primary />
        )
      }
    >
      {prompt && me?.role === "admin" && me.totp && !me.totp.on ? (
        <View style={styles.prompt}>
          <Icon name="lock" size={28} tint={color.amber} />
          <View style={styles.grow}>
            <Text style={type.label}>{t("totpPromptTitle")}</Text>
            <Text style={type.meta}>{t("totpPrompt")}</Text>
          </View>
          <Button label={t("totpStart")} variant="outline" onPress={() => router.push("/settings/security")} />
          <Button
            label={t("notNow")}
            variant="ghost"
            onPress={() => {
              dismissPrompt();
              setPrompt(false);
            }}
          />
        </View>
      ) : null}
      <Table
        label={t("usersPeople")}
        columns={[
          { label: t("usersPerson"), flex: 2.4 },
          { label: t("role") },
          { label: t("usersSignIn"), flex: 1.4 },
          { label: t("devicesTitle"), flex: 0.8 },
          { label: t("usersLast") },
        ]}
        rows={people.map((u, i) => ({
          key: u.id,
          onPress: () => router.push({ pathname: "/admin/users/[us]", params: { us: u.id } }),
          // On a phone the name and one line about it; the rest is on the person's page.
          cells: [
            <View key="p" style={styles.person}>
              <Avatar name={u.name} index={i} small />
              <View style={styles.grow}>
                <Text style={type.label}>{u.name}</Text>
                <Text style={type.meta}>
                  {[
                    phone && t(roleKey[u.access.role]),
                    u.id === me?.person.id
                      ? t("usersYou")
                      : u.access.disabled
                        ? t("userDisabled")
                        : phone
                          ? seen(u)
                          : (languageNames[u.language as Lang] ?? u.language),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </Text>
              </View>
            </View>,
            ...(phone
              ? []
              : [
                  t(roleKey[u.access.role]),
                  signInKeys(u)
                    .map((k) => t(k))
                    .join(" · "),
                  String(u.devices),
                  seen(u),
                ]),
          ],
        }))}
      />
      {users.data && people.length === 1 ? <Empty title={t("usersOnlyYou")} body={t("usersOnlyYouBody")} /> : null}
      <Section title={t("inviteHeading")}>
        {link ? (
          <>
            <OnceLink url={link} title={t("inviteLink")} />
            <Button label={t("done")} onPress={() => setLink(null)} />
          </>
        ) : inviting ? (
          <>
            <Choice
              label={t("role")}
              options={[
                { value: "viewer" as const, label: t("roleViewer") },
                { value: "manager" as const, label: t("roleManager") },
              ]}
              value={role}
              onChange={setRole}
            />
            <Choice
              label={t("inviteValid")}
              options={[1, 7, 30].map((d) => ({ value: d, label: d === 1 ? t("day1") : t("days", { n: d }) }))}
              value={days}
              onChange={setDays}
            />
            <View style={styles.buttons}>
              <Button label={t("inviteMake")} icon="plus" onPress={invite} primary disabled={act.busy} />
              <Button label={t("cancel")} variant="ghost" onPress={() => setInviting(false)} />
            </View>
          </>
        ) : null}
        {invites.data && !openInvites.length && !link && !inviting ? <Notice text={t("invitesNone")} /> : null}
        {openInvites.map((i) => (
          <Row
            key={i.id}
            title={t("inviteOpen", { role: t(roleKey[i.role]) })}
            detail={t("inviteUntil", { when: when(i.expiresAt), n: i.usesLeft })}
            end={<Button label={t("revoke")} onPress={() => revoke(i.id)} danger />}
          />
        ))}
      </Section>
      {methods?.proxy || methods?.oidc ? (
        <Section title={t("userAdd")}>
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
          <Button
            label={t("userAddButton")}
            onPress={add}
            disabled={act.busy || !name.trim() || !(proxyEmail.trim() || oidcEmail.trim())}
          />
        </Section>
      ) : null}
      <Notice text={act.error ?? users.error ?? invites.error ?? null} danger />
    </AdminPage>
  );
}

const styles = StyleSheet.create({
  prompt: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space[4],
    paddingVertical: space[4],
    paddingHorizontal: space[5],
    borderRadius: radius.md,
    backgroundColor: color.glowFill,
    boxShadow: `inset 0 0 0 1.5px ${color.amber}`,
  },
  grow: { flexGrow: 1, flexShrink: 1, flexBasis: 200, minWidth: 200, gap: 2 },
  person: { flexDirection: "row", alignItems: "center", gap: space[3] },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: space[3] },
});
