// Your own settings (boards SettingsDesk, SettingsPhone): on a phone first the profile block (avatar, Wer schaut?,
// Wünsche, sign in a TV, Verwaltung); then you (name, language, recovery e-mail), the active profile's languages and
// subtitles, password, signed-in devices, your problem reports, sign out. Two-step sign-in, share links and agents
// have their own pages (sidebar; the phone's block links them), so this page does not repeat them (VAPP-23).
import { canDeleteAccount, DeleteAccount, SourceLinks } from "@catodi/account-ui";
import { languages } from "@catodi/i18n";
import {
  Avatar,
  Badge,
  Button,
  Choice,
  color,
  Field,
  Icon,
  type IconName,
  Notice,
  Row,
  radius,
  Section,
  space,
  type,
} from "@catodi/ui-core";
import { type Href, router } from "expo-router";
import { useState } from "react";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { SidePage } from "../../src/admin-ui";
import { account, api, call } from "../../src/api";
import { useAction, useLoad } from "../../src/hooks";
import { problemKey, reportStateKey } from "../../src/household";
import { lang, languageNames, platformName, t, tIn, when } from "../../src/i18n";
import { chipStore } from "../../src/library";
import { settingsSections } from "../../src/nav";
import { ProfileLanguages } from "../../src/profile-ui";
import { DeviceProfile } from "../../src/profiles-ui";
import { canManage, canRequest, showRequests } from "../../src/requests";
import { useRequestCounts, useTargets } from "../../src/requests-ui";
import { useSession } from "../../src/session";
import { useStepUp } from "../../src/stepup";
import { toast } from "../../src/toast";
import { Failed, roleKey } from "../../src/ui";

const platformIcon = (p: string): IconName =>
  p === "web" ? "film" : ["webos", "tizen", "android-tv", "tvos"].includes(p) ? "tv" : "device";

export default function Settings() {
  const { me, methods, refresh, signOut } = useSession();
  const phone = useWindowDimensions().width < 768;
  // null = untouched: the field shows the account's name even when the session arrives after the first render.
  const [name, setName] = useState<string | null>(null);
  const [email, setEmail] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const devices = useLoad(() => account.devices.mine(), []);
  const reports = useLoad(
    () => call(api().GET("/api/v1/me/content-reports", { params: { query: { limit: 20 } } })),
    [],
  );
  const act = useAction();
  const pw = useStepUp();
  const you = useStepUp();
  if (!me) return null;

  const save = (body: { language: string }) =>
    act.run(async () => {
      await call(api().PATCH("/api/v1/me", { body }));
      chipStore.keepLanguage();
      await refresh();
      toast(tIn(body.language)("saved"));
    });
  // A new recovery e-mail is a step-up like the password (it can reset it); unchanged, it is not sent.
  const saveYou = () => {
    const mail = (email ?? me.person.email ?? "").trim() || null;
    you.run(async (totpCode) => {
      const body = {
        name: (name ?? me.person.name).trim(),
        ...(mail !== me.person.email ? { email: mail, totpCode } : {}),
      };
      await call(api().PATCH("/api/v1/me", { body }));
      await refresh();
      toast(t("saved"));
    });
  };
  const changePassword = () =>
    pw.run(async (totpCode) => {
      await account.signIn.setPassword({ password, totpCode });
      setPassword("");
      toast(t("passwordChanged"));
    });
  const revoke = (dv: string) =>
    act.run(async () => {
      await account.devices.revokeMine(dv);
      devices.reload();
      toast(t("deviceSignedOut"));
    });
  const revokeOthers = () =>
    act.run(async () => {
      await account.devices.revokeOthers();
      devices.reload();
      toast(t("othersSignedOut"));
    });
  const passwordAllowed = methods?.password === "everyone" || (methods?.password === "admins" && me.role === "admin");
  // A locked (shared demo) account changes nothing about how it signs in (ADMIN-25): those controls are not drawn.
  const locked = !!me.locked;

  return (
    <SidePage kind="settings" title={t("settingsTitle")} top={phone ? <PhoneBlock /> : null}>
      <Section title={t("settingsYou")}>
        {locked ? <Notice text={t("accountLocked")} /> : null}
        <View style={styles.pair}>
          {locked ? null : (
            <View style={styles.half}>
              <Field label={t("name")} value={name ?? me.person.name} onChangeText={setName} autoComplete="name" />
            </View>
          )}
          <View style={styles.half}>
            <Choice
              label={t("language")}
              options={languages.map((l) => ({ value: l, label: languageNames[l] }))}
              value={lang()}
              onChange={(language) => save({ language })}
            />
          </View>
        </View>
        {locked ? null : (
          <>
            <Field
              label={t("settingsEmail")}
              hint={t("settingsEmailHint")}
              value={email ?? me.person.email ?? ""}
              onChangeText={setEmail}
              autoComplete="email"
              keyboardType="email-address"
              autoCapitalize="none"
            />
            <View style={styles.buttons}>
              <Button
                label={t("save")}
                onPress={saveYou}
                primary
                disabled={you.busy || you.asking || !(name ?? me.person.name).trim()}
              />
            </View>
            {you.field}
            <Notice text={you.error} danger />
          </>
        )}
        <Notice text={act.error} danger />
      </Section>
      <ProfileLanguages />
      <DeviceProfile />
      {passwordAllowed && !locked ? (
        <Section title={t("password")}>
          <Field
            label={t("passwordNew")}
            hint={t("passwordHint")}
            value={password}
            onChangeText={setPassword}
            secureTextEntry
            autoComplete="new-password"
          />
          <View style={styles.buttons}>
            <Button
              label={t("passwordChange")}
              onPress={changePassword}
              variant="outline"
              disabled={pw.busy || pw.asking || password.length < 8}
            />
          </View>
          {pw.field}
          <Notice text={pw.error} danger />
        </Section>
      ) : null}
      <Section title={t("devicesTitle")}>
        {(devices.data?.items ?? []).map((d) => (
          <View key={d.id} style={styles.line}>
            <Icon name={platformIcon(d.platform)} size={28} tint={color.sand} />
            <View style={styles.grow}>
              <Text style={type.label}>{d.current ? t("deviceThis", { name: d.name }) : d.name}</Text>
              <Text style={type.meta}>
                {`${platformName(d.platform)} · ${t("deviceLastSeen", { when: when(d.lastSeenAt) })}`}
              </Text>
            </View>
            {d.current || locked ? null : <Button label={t("signOutDevice")} onPress={() => revoke(d.id)} danger />}
          </View>
        ))}
        {(devices.data?.items.length ?? 0) > 1 && !locked ? (
          <View style={styles.buttons}>
            <Button label={t("signOutOthers")} onPress={revokeOthers} variant="outline" disabled={act.busy} />
          </View>
        ) : null}
        <Failed of={devices} />
      </Section>
      <Section title={t("contentMine")}>
        {reports.data && !reports.data.items.length ? <Notice text={t("contentMineNone")} /> : null}
        {reports.data?.items.map((r) => (
          <Row
            key={r.id}
            title={`${r.name} · ${t(problemKey[r.problem])}`}
            detail={[`${t(reportStateKey[r.state])} · ${when(r.createdAt)}`, r.resolution].filter(Boolean).join("\n")}
          />
        ))}
      </Section>
      <Section title={t("aboutLicences")}>
        <SourceLinks />
      </Section>
      <View style={styles.buttons}>
        <Button label={t("signOut")} onPress={signOut} danger />
      </View>
      {canDeleteAccount(me) ? (
        <Section title={t("deleteAccountTitle")}>
          <DeleteAccount />
        </Section>
      ) : null}
    </SidePage>
  );
}

const Next = () => <Icon name="next" tint={color.dust} />;

/** The phone's profile block (SettingsPhone): who you are, then the places the desktop reaches from the bar. */
function PhoneBlock() {
  const { me } = useSession();
  const manage = canManage(me);
  const counts = useRequestCounts(manage);
  const targets = useTargets(canRequest(me));
  if (!me) return null;
  const n = counts.data?.pending ?? 0;
  const link = (label: string, icon: IconName, href: Href, end?: React.ReactNode) => (
    <Row
      key={label}
      title={label}
      onPress={() => router.push(href)}
      end={
        <View style={styles.rowEnd}>
          <Icon name={icon} tint={color.sand} />
          {end}
          <Next />
        </View>
      }
    />
  );
  return (
    <View style={styles.block}>
      <View style={styles.line}>
        <Avatar name={me.person.name} />
        <View style={styles.grow}>
          <Text style={type.t2}>{me.person.name}</Text>
          <Text style={type.meta}>{t(roleKey[me.role])}</Text>
        </View>
        <Button label={t("profilesTitle")} variant="outline" onPress={() => router.push("/profiles")} />
      </View>
      <View style={styles.group}>
        {showRequests(me, targets.data?.items)
          ? link(t("requestsTitle"), "wish", "/requests", n > 0 ? <Badge label={String(n)} kind="count" /> : null)
          : null}
        {link(t("approveTvTitle"), "tv", "/approve-tv")}
        {link(t("dlList"), "download", "/downloads")}
        {me.role === "admin" ? link(t("adminTitle"), "gear", "/admin") : null}
      </View>
      {/* The desktop sidebar's pages (VAPP-28); "You" is this page itself. */}
      <View style={styles.group}>
        {settingsSections(false)
          .flatMap((s) => s.items)
          .filter((i) => i.href !== "/settings")
          .map((i) => link(t(i.key), i.icon, i.href))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  pair: { flexDirection: "row", flexWrap: "wrap", gap: space[4] },
  half: { flexGrow: 1, flexBasis: 240 },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: space[3], alignItems: "center" },
  line: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space[4],
    paddingVertical: space[3],
    paddingHorizontal: space[4],
    borderRadius: radius.md,
    backgroundColor: color.ink2,
  },
  grow: { flexGrow: 1, flexShrink: 1, flexBasis: 180, minWidth: 180, gap: 2 },
  block: { gap: space[5] },
  group: { gap: space[1] },
  rowEnd: { flexDirection: "row", alignItems: "center", gap: space[2] },
});
