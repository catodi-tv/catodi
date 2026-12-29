// A profile's languages and subtitles (SettingsDesk "Sprachen und Untertitel für das Profil …") and the profile
// editor (Settings → Profile verwalten): what core/profiles' routes allow, nothing more. Changes save at once.
import type { Schemas } from "@catodi/client";
import { languages } from "@catodi/i18n";
import {
  Badge,
  Button,
  Chip,
  Chips,
  Choice,
  color,
  Field,
  Notice,
  radius,
  Section,
  Switch,
  space,
  type,
} from "@catodi/ui-core";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { moveLanguage } from "./admin.ts";
import { api, call } from "./api.ts";
import { useAction, useLoad } from "./hooks.ts";
import { t, tIn } from "./i18n.ts";
import { chipStore, langName } from "./library.ts";
import { useSuggestions } from "./screens.ts";
import { useSession } from "./session.tsx";
import { toast } from "./toast.ts";
import { Failed } from "./ui.tsx";
import { subSizeKey, subSizes } from "./vtt.ts";

type Profile = Schemas["Profile"];
type Patch = Schemas["ProfileInput"];

/**
 * The content languages offered: what the profile already has, the household's library languages (the chips' list,
 * which every signed-in person may read: libraries themselves are admin-only; APP-36), then the five app languages.
 */
const offered = (p: Profile, library: readonly string[]) => [
  ...new Set([...p.audioLanguages, ...p.subtitleLanguages, ...p.chips, ...library, "de", "en", "it", "fr", "es"]),
];

const subModes: Schemas["SubtitleMode"][] = ["foreign", "forced", "always", "off"];
const subModeKey = {
  off: "subModeOff",
  forced: "subModeForced",
  always: "subModeAlways",
  foreign: "subModeForeign",
} as const;

const patch = (pr: string, body: Patch) =>
  call(api().PATCH("/api/v1/profiles/{pr}", { params: { path: { pr } }, body }));

/** The language controls of one profile: audio in order, subtitles, the languages shown first. */
function LanguageControls({ profile, onSaved }: { profile: Profile; onSaved: (p: Profile) => void }) {
  const act = useAction();
  const { me, refresh } = useSession();
  const library = useSuggestions(undefined).data?.chips.langs ?? [];
  const save = (body: Patch) =>
    act.run(async () => {
      onSaved(await patch(profile.id, body));
      toast(t("saved"));
    });
  // One language shown, in the profile in use: the app speaks it too (owner, 29 Dec 2026).
  const saveShown = (chips: string[]) =>
    act.run(async () => {
      onSaved(await patch(profile.id, { chips }));
      const only = chips.length === 1 ? languages.find((l) => l === chips[0]) : undefined;
      if (only && profile.id === me?.profile?.id) {
        await call(api().PATCH("/api/v1/me", { body: { language: only } }));
        chipStore.set(null);
        await refresh();
      }
      toast(tIn(only)("saved"));
    });
  const audio = profile.audioLanguages;
  const rest = offered(profile, library).filter((c) => !audio.includes(c));
  return (
    <View style={styles.box}>
      <Text style={type.label}>{t("profileAudio")}</Text>
      <Text style={type.meta}>{t("profileAudioHint")}</Text>
      {audio.map((c, i) => (
        <View key={c} style={styles.line}>
          <Badge label={String(i + 1)} />
          <Text style={[type.body, styles.grow]}>{langName(c)}</Text>
          {i > 0 ? (
            <Button
              label={t("profileAudioUp")}
              variant="ghost"
              onPress={() => save({ audioLanguages: moveLanguage(audio, c, true) })}
              disabled={act.busy}
            />
          ) : null}
          {audio.length > 1 ? (
            <Button
              label={t("profileAudioRemove", { lang: langName(c) })}
              icon="close"
              iconOnly
              variant="ghost"
              onPress={() => save({ audioLanguages: moveLanguage(audio, c, false) })}
              disabled={act.busy}
            />
          ) : null}
        </View>
      ))}
      {rest.length ? (
        <Chips label={t("profileAudioAdd")}>
          {rest.map((c) => (
            <Chip
              key={c}
              label={`+ ${langName(c)}`}
              on={false}
              onPress={() => save({ audioLanguages: [...audio, c] })}
            />
          ))}
        </Chips>
      ) : null}
      <Choice
        label={t("profileSubtitles")}
        options={subModes.map((m) => ({ value: m, label: t(subModeKey[m]) }))}
        value={profile.subtitleMode}
        onChange={(subtitleMode) => save({ subtitleMode })}
      />
      <Text style={type.label}>{t("profileSubLangs")}</Text>
      <Text style={type.meta}>{t("profileSubLangsHint")}</Text>
      <Chips label={t("profileSubLangs")}>
        {offered(profile, library).map((c) => {
          const subs = profile.subtitleLanguages;
          const on = subs.includes(c);
          return (
            <Chip
              key={c}
              label={on ? `${subs.indexOf(c) + 1}. ${langName(c)}` : langName(c)}
              on={on}
              onPress={() => save({ subtitleLanguages: on ? subs.filter((x) => x !== c) : [...subs, c] })}
            />
          );
        })}
      </Chips>
      <Choice
        label={t("subSize")}
        options={subSizes.map((s) => ({ value: s, label: t(subSizeKey[s]) }))}
        value={profile.subtitleSize}
        onChange={(subtitleSize) => save({ subtitleSize })}
      />
      <View style={styles.line}>
        <Text style={[type.body, styles.grow]}>{t("subBox")}</Text>
        <Switch label={t("subBox")} value={profile.subtitleBox} onChange={(subtitleBox) => save({ subtitleBox })} />
      </View>
      <Text style={type.label}>{t("profileChips")}</Text>
      <Text style={type.meta}>{t("profileChipsHint")}</Text>
      <Chips label={t("profileChips")}>
        {offered(profile, library).map((c) => {
          const on = profile.chips.includes(c);
          return (
            <Chip
              key={c}
              label={langName(c)}
              on={on}
              onPress={() => saveShown(on ? profile.chips.filter((x) => x !== c) : [...profile.chips, c])}
            />
          );
        })}
      </Chips>
      <Notice text={act.error} danger />
    </View>
  );
}

/** The settings section for the profile active on this device. */
export function ProfileLanguages() {
  const { me } = useSession();
  const list = useLoad(() => call(api().GET("/api/v1/profiles")), []);
  const [changed, setChanged] = useState<Profile | null>(null);
  const items = list.data?.items ?? [];
  const found = items.find((p) => p.id === me?.profile?.id) ?? (items.length === 1 ? items[0] : undefined);
  const profile = changed?.id === found?.id ? changed : found;
  // A locked (shared demo) account changes no profile (ADMIN-25): the section is not drawn.
  if (!profile || me?.locked) return null;
  return (
    <Section title={t("profileLanguagesTitle", { name: profile.name })}>
      <LanguageControls profile={profile} onSaved={setChanged} />
    </Section>
  );
}

const ages: Schemas["KidsMaxAge"][] = [null, 0, 6, 12, 16];

/** Settings → Profile verwalten: every profile of yours, with its name, kids age, PIN and languages; add or delete. */
export function ProfileEditor() {
  const { me } = useSession();
  const list = useLoad(() => call(api().GET("/api/v1/profiles")), []);
  const [open, setOpen] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const act = useAction();
  const items = list.data?.items ?? [];
  const add = () =>
    act.run(async () => {
      const made = await call(api().POST("/api/v1/profiles", { body: { name: newName.trim() } }));
      setNewName("");
      setOpen(made.id);
      list.reload();
      toast(t("profileAdded", { name: made.name }));
    });
  return (
    <>
      {items.map((p) =>
        open === p.id ? (
          <OneProfile
            key={p.id}
            profile={p}
            last={items.length === 1}
            current={p.id === me?.profile?.id}
            onDone={() => {
              setOpen(null);
              list.reload();
            }}
          />
        ) : (
          <View key={p.id} style={styles.line}>
            <View style={styles.grow}>
              <Text style={type.label}>{p.name}</Text>
              <Text style={type.meta}>
                {[
                  p.id === me?.profile?.id ? t("profileCurrent") : null,
                  p.kidsMaxAge !== null ? t("profileKids", { age: p.kidsMaxAge }) : null,
                  p.hasPin ? t("profileHasPin") : null,
                  p.audioLanguages.map(langName).join(", "),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </Text>
            </View>
            {me?.locked ? null : <Button label={t("profileEdit")} variant="outline" onPress={() => setOpen(p.id)} />}
          </View>
        ),
      )}
      {me?.locked ? (
        <Notice text={t("accountLocked")} />
      ) : (
        <Section title={t("profileAdd")}>
          <Field label={t("name")} value={newName} onChangeText={setNewName} maxLength={40} />
          <View style={styles.buttons}>
            <Button
              label={t("profileAdd")}
              icon="plus"
              variant="outline"
              onPress={add}
              disabled={act.busy || !newName.trim()}
            />
          </View>
        </Section>
      )}
      <Notice text={act.error} danger />
      <Failed of={list} />
    </>
  );
}

function OneProfile({
  profile: start,
  last,
  current,
  onDone,
}: {
  profile: Profile;
  last: boolean;
  current: boolean;
  onDone: () => void;
}) {
  const [profile, setProfile] = useState(start);
  const [name, setName] = useState(start.name);
  const [pin, setPin] = useState("");
  const [deleting, setDeleting] = useState(false);
  const act = useAction();
  const save = (body: Patch, said = t("saved")) =>
    act.run(async () => {
      setProfile(await patch(profile.id, body));
      toast(said);
    });
  const remove = () =>
    act.run(async () => {
      await call(api().DELETE("/api/v1/profiles/{pr}", { params: { path: { pr: profile.id } } }));
      toast(t("profileDeleted", { name: profile.name }));
      onDone();
    });
  return (
    <Section title={profile.name}>
      <View style={styles.box}>
        <Field label={t("name")} value={name} onChangeText={setName} maxLength={40} />
        <View style={styles.buttons}>
          <Button
            label={t("save")}
            variant="outline"
            onPress={() => save({ name: name.trim() })}
            disabled={act.busy || !name.trim() || name.trim() === profile.name}
          />
        </View>
        <Choice
          label={t("profileKidsLabel")}
          options={ages.map((a) => ({
            value: a,
            label: a === null ? t("profileGrownUp") : t("profileKids", { age: a }),
          }))}
          value={profile.kidsMaxAge}
          onChange={(kidsMaxAge) => save({ kidsMaxAge })}
        />
        <Field
          label={profile.hasPin ? t("profilePinNew") : t("profilePin")}
          hint={t("profilePinHint")}
          value={pin}
          onChangeText={(v) => setPin(v.replace(/\D/g, ""))}
          secureTextEntry
          inputMode="numeric"
          maxLength={6}
        />
        <View style={styles.buttons}>
          <Button
            label={t("profilePinSet")}
            variant="outline"
            onPress={() => save({ pin }, t("profilePinSaved")).then(() => setPin(""))}
            disabled={act.busy || pin.length < 4}
          />
          {profile.hasPin ? (
            <Button
              label={t("profilePinRemove")}
              variant="ghost"
              onPress={() => save({ pin: null }, t("profilePinRemoved"))}
              disabled={act.busy}
            />
          ) : null}
        </View>
        <Notice text={act.error} danger />
      </View>
      <LanguageControls profile={profile} onSaved={setProfile} />
      <View style={styles.buttons}>
        <Button label={t("done")} onPress={onDone} />
        {last || current ? null : deleting ? (
          <>
            <Notice text={t("profileDeleteAsk", { name: profile.name })} />
            <Button label={t("confirmYes")} onPress={remove} danger autoFocus />
            <Button label={t("cancel")} onPress={() => setDeleting(false)} />
          </>
        ) : (
          <Button label={t("profileDelete")} onPress={() => setDeleting(true)} danger />
        )}
      </View>
    </Section>
  );
}

const styles = StyleSheet.create({
  box: { gap: space[3], padding: space[5], borderRadius: radius.md, backgroundColor: color.ink2 },
  line: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space[3],
    paddingVertical: space[3],
    paddingHorizontal: space[4],
    borderRadius: radius.md,
    backgroundColor: color.ink2,
  },
  grow: { flexGrow: 1, flexShrink: 1, flexBasis: 160, minWidth: 160, gap: 2 },
  buttons: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space[3] },
});
