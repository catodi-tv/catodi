// Settings (boards PhoneSettings, DeskSettings), in sections: who is signed in (no button), my devices, the theme of
// this device (Cinema, Paper, Contrast; stored, shown from the next start so the music never stops), for admins the
// way to Verwaltung, the AI agents (list, revoke), the version, and Abmelden last. Playback (levelling, gapless,
// crossfade, keep playing), ListenBrainz/Last.fm and the speakers are src/preferences.tsx. ponytail: the equalizer is not built.
import { canDeleteAccount, DeleteAccount, SourceLinks } from "@catodi/account-ui";
import type { Lang } from "@catodi/i18n";
import { Button, color, Field, Notice, radius, space, type } from "@catodi/ui-core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { Platform, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { LanguageField, useAction } from "../../src/account";
import { Agents } from "../../src/agents";
import { account, api, call, deviceInput, errorKey, isWeb } from "../../src/api";
import { Appearance } from "../../src/appearance";
import { t, tIn, when } from "../../src/i18n";
import { scopeOf, waiting } from "../../src/outbox";
import { Password } from "../../src/password";
import { Connections, PlaybackSettings, Speakers } from "../../src/preferences";
import { Security } from "../../src/security";
import { useSession } from "../../src/session";
import { go, useToast } from "../../src/shell";
import { Scroll, useOnce } from "../../src/ui";

export default function Settings() {
  const { width } = useWindowDimensions();
  const { me, refresh, signOut } = useSession();
  const toast = useToast();
  const back = useLocalSearchParams<{ lastfm?: string; token?: string }>();
  const qc = useQueryClient();
  // null = untouched: the field shows the account's name even when the session arrives after the first render.
  const [typed, setName] = useState<string | null>(null);
  const name = typed ?? me?.person.name ?? "";
  const act = useAction();
  const { once } = useOnce();
  const waitingCount = waiting(scopeOf(me));
  // A locked (shared demo) account changes nothing about how it signs in (ADMIN-25): those controls are not drawn.
  const locked = !!me?.locked;
  const save = (body: { name?: string; language?: string }) =>
    act.run(async () => {
      await call(api().PATCH("/api/v1/me", { body }));
      await refresh();
      toast(tIn(body.language)("saved"));
    });
  const devices = useQuery({ queryKey: ["me", "devices"], queryFn: () => account.devices.mine() });
  const revoke = once(async (dv: string) => {
    try {
      await account.devices.revokeMine(dv);
    } catch (e) {
      toast(t(errorKey(e)));
    }
    await qc.invalidateQueries({ queryKey: ["me", "devices"] });
  });
  const revokeOthers = once(async () => {
    try {
      await account.devices.revokeOthers();
      toast(t("othersSignedOut"));
    } catch (e) {
      toast(t(errorKey(e)));
    }
    await qc.invalidateQueries({ queryKey: ["me", "devices"] });
  });
  return (
    <Scroll width={width}>
      <Text role="heading" aria-level={1} style={[type.t1, { fontSize: width < 768 ? 26 : 30 }]}>
        {t("musicNavSettings")}
      </Text>
      <View style={styles.group}>
        <Text role="heading" aria-level={2} style={[type.overline, { color: color.dust }]}>
          {t("musicAccount")}
        </Text>
        <Text style={type.body}>{t("musicSignedInAs", { name: me?.person.name ?? "" })}</Text>
        {locked ? <Notice text={t("accountLocked")} /> : null}
        {locked ? null : <Field label={t("name")} value={name} onChangeText={setName} autoComplete="name" />}
        <LanguageField value={(me?.person.language ?? "en") as Lang} onChange={(language) => save({ language })} />
        {locked ? null : (
          <View style={styles.row}>
            <Button
              label={t("save")}
              variant="outline"
              onPress={() => save({ name: name.trim() })}
              disabled={act.busy || !name.trim() || name.trim() === me?.person.name}
            />
          </View>
        )}
        <Notice text={act.error} danger />
      </View>
      <PlaybackSettings />
      {locked ? null : (
        <Connections lastfm={back.lastfm && back.token ? { state: back.lastfm, token: back.token } : undefined} />
      )}
      {/* iPhone and iPad cast with AirPlay only (D33): the household's UPnP speakers mean nothing there. */}
      {Platform.OS === "ios" ? null : <Speakers />}
      <View style={styles.group}>
        <Text role="heading" aria-level={2} style={[type.overline, { color: color.dust }]}>
          {t("devicesTitle")}
        </Text>
        {devices.data?.items.map((d) => (
          <View key={d.id} style={styles.dev}>
            <View style={styles.grow}>
              <Text style={type.label}>{d.current ? t("deviceThis", { name: d.name }) : d.name}</Text>
              <Text style={type.meta}>{t("deviceLastSeen", { when: when(d.lastSeenAt) })}</Text>
            </View>
            {d.current || locked ? null : (
              <Button label={t("signOutDevice")} variant="outline" onPress={() => revoke(d.id)} />
            )}
          </View>
        ))}
        {(devices.data?.items.length ?? 0) > 1 && !locked ? (
          <View style={styles.row}>
            <Button label={t("signOutOthers")} variant="outline" onPress={revokeOthers} />
          </View>
        ) : null}
      </View>
      {locked ? null : (
        <>
          <Password />
          <Security />
          <Agents />
        </>
      )}
      {me?.role === "admin" ? (
        <View style={styles.group}>
          <Text role="heading" aria-level={2} style={[type.overline, { color: color.dust }]}>
            {t("adminTitle")}
          </Text>
          <View style={styles.row}>
            <Button label={t("musicAdmin")} variant="outline" onPress={() => go("/admin")} />
          </View>
        </View>
      ) : null}
      {isWeb ? <Appearance /> : null}
      {waitingCount ? <Notice text={t("outboxWaiting", { n: waitingCount })} /> : null}
      <View style={styles.group}>
        <Text role="heading" aria-level={2} style={[type.overline, { color: color.dust }]}>
          {t("aboutLicences")}
        </Text>
        <SourceLinks />
      </View>
      <Text style={type.meta}>{t("musicVersion", { version: deviceInput().appVersion })}</Text>
      <View style={styles.row}>
        <Button label={t("signOut")} variant="outline" onPress={signOut} />
      </View>
      {canDeleteAccount(me) ? (
        <View style={styles.group}>
          <Text role="heading" aria-level={2} style={[type.overline, { color: color.dust }]}>
            {t("deleteAccountTitle")}
          </Text>
          <DeleteAccount />
        </View>
      ) : null}
    </Scroll>
  );
}

const styles = StyleSheet.create({
  group: { gap: space[3], padding: space[4], borderRadius: radius.md, backgroundColor: color.ink2, maxWidth: 640 },
  row: { flexDirection: "row" },
  dev: { flexDirection: "row", alignItems: "center", gap: space[3], flexWrap: "wrap" },
  grow: { flex: 1, minWidth: 180, gap: 2 },
});
