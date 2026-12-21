// Open an invite (auth spec §9), the same in both apps: what it joins, then name, language and an optional password.
// Joining signs this device in. The token comes from the link's fragment (web) or the scanned link (native, via
// Connect, as `token`). Board JoinPhone: the invite as a card, then the fields and the one amber Join, pinned to the
// bottom on a phone.
import type { Schemas } from "@catodi/client";
import type { Lang } from "@catodi/i18n";
import { Button, color, Empty, Field, Notice, space, type } from "@catodi/ui-core";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { config } from "./config.ts";
import { takeFragment, useAction, useLoad } from "./hooks.tsx";
import { lang, t, when } from "./i18n.ts";
import { Frame, H1, LanguageField, Over, Panel, usePhone } from "./look.tsx";
import { account, deviceInput, isWeb } from "./server.ts";
import { useSession } from "./session.tsx";

export function Join({ token: param }: { token?: string }) {
  const [token] = useState(() => takeFragment("t", param));
  const invite = useLoad<Schemas["InvitePreview"] | null>(
    async () => (token ? account.invites.inspect(token) : null),
    [token],
  );
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [language, setLanguage] = useState<Lang>(lang());
  const { signedIn, me } = useSession();
  const act = useAction();
  const phone = usePhone();

  const join = () =>
    act.run(async () => {
      const body = {
        token,
        name: name.trim(),
        language,
        ...(password ? { password } : {}),
        device: deviceInput(),
      };
      await signedIn(await account.invites.accept(body));
      config().go("/");
    });

  // A phone's browser: the installed app takes the invite over (its Connect screen), so it ends up signed in, not
  // only this browser (AND-15). Household addresses cannot be verified app links, so the app's own scheme.
  const handOver =
    isWeb && token && /Android|iPhone|iPad/.test(globalThis.navigator?.userAgent ?? "")
      ? `${config().product}://connect?link=${encodeURIComponent(`${location.origin}/join#t=${token}`)}`
      : null;

  const i = invite.data;
  if (invite.error || invite.data === null)
    return (
      // A dead invite still leads somewhere (VAPP-27): the start, which is the sign-in for someone signed out.
      <Frame width={560}>
        <Empty
          level={1}
          title={t("joinTitle")}
          body={invite.error ?? t("invite.invalid")}
          action={<Button label={t(me ? "goHome" : "signIn")} variant="outline" onPress={() => config().go("/")} />}
        />
      </Frame>
    );
  if (!i) return <Frame width={560}>{null}</Frame>;
  const button = (
    <Button
      label={t("joinButton")}
      onPress={join}
      primary
      large
      disabled={act.busy || !name.trim() || (!!password && password.length < 8)}
    />
  );
  return (
    <Frame
      width={560}
      top={72}
      haze={{ at: "80% 30% at 50% 0%", alpha: 0.14 }}
      over={phone ? <View style={styles.pinned}>{button}</View> : undefined}
    >
      <Panel gap={space[2]}>
        <Over text={t("inviteOverline")} glow />
        <H1 text={t("joinWelcome", { server: i.serverName })} style={type.t2} />
        {i.invitedBy ? (
          <Text style={[type.body, { color: color.sand }]}>{t("joinInvitedBy", { name: i.invitedBy })}</Text>
        ) : null}
        <Text style={[type.caption, { color: color.dust }]}>{t("joinExpires", { when: when(i.expiresAt) })}</Text>
      </Panel>
      <Field label={t("yourName")} value={name} onChangeText={setName} autoComplete="name" autoFocus />
      <LanguageField value={language} onChange={setLanguage} />
      {i.passwordAllowed ? (
        <Field
          label={t("passwordOptional")}
          hint={t("passwordOptionalHint")}
          placeholder={t("passwordOptionalPlaceholder")}
          value={password}
          onChangeText={setPassword}
          secureTextEntry
          autoComplete="new-password"
        />
      ) : null}
      {phone ? null : button}
      {handOver ? <Button label={t("joinOpenApp")} onPress={() => location.assign(handOver)} variant="ghost" /> : null}
      <Notice text={act.error} danger />
      {/* Room for the pinned button (52 high, 40 above the bottom) over the 72px bottom padding. */}
      {phone ? <View style={styles.room} /> : null}
    </Frame>
  );
}

const styles = StyleSheet.create({
  pinned: { position: "absolute", left: space[4], right: space[4], bottom: 40 },
  room: { height: 52 + 40 + space[6] - 72 },
});
