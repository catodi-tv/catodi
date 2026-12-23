// Who is watching (board ProfilesDesk, core/profiles spec): one tile per profile; a profile with a PIN asks for it in
// a card. Selecting is a session attribute, so it changes only this device. Right after a sign-in, a device that
// opens one profile by default (D20, src/profiles.ts) selects it without showing the tiles; its PIN is still asked.
// "Remember on this device" under the tiles makes the next pick that default. The PIN card floats at the bottom
// right (a phone: at the bottom), four boxes (up to six for a longer PIN) over one hidden field.
import type { Schemas } from "@catodi/client";
import {
  avatarColor,
  Button,
  Check,
  color,
  Focusable,
  focusScale,
  hoverOutline,
  hyphens,
  isTV,
  Notice,
  type PressState,
  radius,
  shadow,
  space,
  type,
  useMountFocus,
} from "@catodi/ui-core";
import { router } from "expo-router";
import { useEffect, useState } from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";
import { api, call } from "../src/api";
import { useAction, useLoad } from "../src/hooks";
import { t } from "../src/i18n";
import { Frame, H1, usePhone } from "../src/onboarding-ui";
import { afterSignIn, defaultChange } from "../src/profiles";
import { loadDeviceProfiles, saveDeviceDefault } from "../src/profiles-ui";
import { useSession } from "../src/session";
import { Failed } from "../src/ui";

type Profile = Schemas["Profile"];

export default function Profiles() {
  const { me, pick, picked, refresh } = useSession();
  const load = useLoad(loadDeviceProfiles, []);
  const [asking, setAsking] = useState<Profile | null>(null);
  const [pin, setPin] = useState("");
  const [remember, setRemember] = useState<boolean | null>(null);
  // Only right after a sign-in: the device's default skips the tiles.
  const [auto, setAuto] = useState(pick);
  const act = useAction();
  const phone = usePhone();
  const d = load.data;
  const kids = me?.profile?.kidsMaxAge != null;
  const keep = remember ?? !!d?.mine;

  const select = (p: Profile, withPin?: string) =>
    act.run(async () => {
      // The default first, while the session is still the profile allowed to change it (a kids profile is not).
      const diff = !auto && !kids && d ? defaultChange(keep, d.mine?.id ?? null, p.id) : null;
      if (diff && d) await saveDeviceDefault(d.key, "put" in diff ? diff.put : null);
      await call(
        api().POST("/api/v1/profiles/{pr}/select", {
          params: { path: { pr: p.id } },
          body: withPin ? { pin: withPin } : {},
        }),
      );
      picked();
      await refresh();
      router.replace("/");
    });

  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once the list is in
  useEffect(() => {
    if (!auto || (!d && !load.error)) return;
    const next = afterSignIn(d?.mine ?? null);
    if (next === "select" && d?.mine) select(d.mine).finally(() => setAuto(false));
    else {
      if (next === "pin" && d?.mine) ask(d.mine);
      setAuto(false);
    }
  }, [auto, d, load.error]);

  const ask = (p: Profile) => {
    setPin("");
    setAsking(p);
  };
  const meta = (p: Profile) =>
    [
      p.id === d?.mine?.id ? t("profileDefault") : p.id === me?.profile?.id ? t("profileCurrent") : null,
      p.hasPin ? t("profileHasPin") : null,
      p.kidsMaxAge !== null ? t("profileKids", { age: p.kidsMaxAge }) : null,
    ]
      .filter(Boolean)
      .join(" · ");

  if (auto) return <View style={styles.blank} />;
  const tile = phone ? 112 : isTV ? 200 : 152;
  const marked = d?.mine?.id ?? me?.profile?.id;
  const first = d?.items.some((p) => p.id === marked) ? marked : d?.items[0]?.id;
  return (
    <Frame
      width={1000}
      haze={{ at: "50% 40% at 50% 45%", alpha: 0.1 }}
      over={
        asking ? (
          <View role="dialog" aria-label={t("profilePin")} style={[styles.card, phone ? styles.sheet : styles.dialog]}>
            <Text style={type.label}>{t("profilePinFor", { name: asking.name })}</Text>
            <PinBoxes
              value={pin}
              onChange={setPin}
              error={act.error}
              onSubmit={() => pin.length >= 4 && select(asking, pin)}
            />
            <View style={styles.buttons}>
              <View style={styles.grow}>
                <Button
                  label={t("continue")}
                  onPress={() => select(asking, pin)}
                  primary
                  disabled={act.busy || pin.length < 4}
                />
              </View>
              <View style={styles.grow}>
                <Button label={t("cancel")} onPress={() => setAsking(null)} />
              </View>
            </View>
          </View>
        ) : undefined
      }
    >
      <View style={[styles.center, { paddingTop: phone ? 0 : 78 }]}>
        <H1 text={t("profilesTitle")} style={phone ? type.t1 : styles.display} />
        <View style={[styles.tiles, { gap: phone ? space[6] : 40 }]}>
          {(d?.items ?? []).map((p, i) => (
            <Focusable
              key={p.id}
              focusInside
              hasTVPreferredFocus={p.id === first}
              accessibilityRole="button"
              aria-label={[p.name, meta(p)].filter(Boolean).join(", ")}
              onPress={() => (p.hasPin ? ask(p) : select(p))}
              disabled={act.busy}
              style={[styles.tile, { width: tile + (isTV ? 88 : 16) }]}
            >
              {(s: PressState) => (
                <>
                  <View
                    style={[
                      styles.face,
                      { width: tile, height: tile, borderRadius: tile / 3.8, backgroundColor: avatarColor(i) },
                      p.id === marked && styles.ring,
                      s.hovered && p.id !== marked && hoverOutline,
                      isTV && s.focused && styles.faceTv,
                    ]}
                  >
                    <Text style={[styles.initial, { fontSize: phone ? 44 : 56 }]}>
                      {p.name.trim().charAt(0).toUpperCase() || "?"}
                    </Text>
                  </View>
                  <Text style={[type.t3, styles.text, s.hovered && styles.underline]} numberOfLines={2}>
                    {hyphens(p.name)}
                  </Text>
                  {meta(p) ? <Text style={[type.caption, styles.text, { color: color.sand }]}>{meta(p)}</Text> : null}
                </>
              )}
            </Focusable>
          ))}
        </View>
        {/* Not while the sign-in still waits for a pick: routing (src/route.ts) keeps it on this page. */}
        {d && !kids && !pick && !me?.locked ? (
          <Button label={t("profilesManage")} variant="outline" onPress={() => router.push("/settings/profiles")} />
        ) : null}
        {d && d.items.length > 1 && !kids ? (
          <View style={styles.remember}>
            <Check
              label={t("profileRemember")}
              detail={t("profileRememberHint")}
              checked={keep}
              onChange={setRemember}
            />
          </View>
        ) : null}
        {asking ? null : <Notice text={act.error} danger />}
        {asking ? null : <Failed of={load} />}
      </View>
    </Frame>
  );
}

/**
 * The PIN as boxes (`input code`): one hidden field takes the digits (4 to 6), the boxes show a dot per digit and the
 * next box's amber border while it has focus. An error draws the boxes' danger border and says what to do.
 */
function PinBoxes({
  value,
  onChange,
  error,
  onSubmit,
}: {
  value: string;
  onChange: (pin: string) => void;
  error: string | null;
  onSubmit: () => void;
}) {
  const [focused, setFocused] = useState(false);
  const field = useMountFocus();
  const boxes = Math.max(4, Math.min(6, value.length));
  return (
    <View style={styles.pin}>
      <View style={styles.boxes}>
        {Array.from({ length: boxes }, (_, i) => (
          <View
            // biome-ignore lint/suspicious/noArrayIndexKey: boxes are positions
            key={i}
            style={[
              styles.box,
              error ? styles.boxError : focused && i === Math.min(value.length, boxes - 1) && styles.boxFocus,
            ]}
          >
            <Text style={styles.dot}>{i < value.length ? "●" : ""}</Text>
          </View>
        ))}
        <TextInput
          value={value}
          onChangeText={(v) => onChange(v.replace(/\D/g, "").slice(0, 6))}
          accessibilityLabel={t("profilePin")}
          aria-invalid={!!error}
          secureTextEntry
          inputMode="numeric"
          maxLength={6}
          ref={field}
          caretHidden
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onSubmitEditing={onSubmit}
          style={styles.hidden}
        />
      </View>
      {error ? (
        <Text aria-live="polite" style={[type.caption, { color: color.danger }]}>
          {error}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  blank: { flex: 1, backgroundColor: color.ink0 },
  center: { alignItems: "center", gap: space[12] },
  display: { ...type.display, fontSize: 48, lineHeight: 52, textAlign: "center" },
  tiles: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center" },
  tile: { alignItems: "center", gap: isTV ? 24 : 14 },
  face: { alignItems: "center", justifyContent: "center" },
  // TV: amber is where the remote is, so the profile in use has a cream ring there.
  ring: { boxShadow: `0 0 0 3px ${color.ink0}, 0 0 0 6px ${isTV ? color.cream : color.amber}` },
  faceTv: { transform: [{ scale: focusScale.card }], boxShadow: shadow.tvFocus },
  initial: { fontFamily: type.t1.fontFamily, color: color.onAvatar },
  text: { textAlign: "center" },
  underline: { textDecorationLine: "underline" },
  remember: { width: "100%", maxWidth: isTV ? 800 : 520, alignSelf: "center" },
  card: { backgroundColor: color.ink2, borderRadius: radius.lg, padding: space[6], gap: space[4] },
  dialog: { position: "absolute", right: 72, bottom: 72, width: 340 },
  sheet: { position: "absolute", left: space[4], right: space[4], bottom: space[4] },
  buttons: { flexDirection: "row", gap: 10 },
  grow: { flex: 1 },
  pin: { gap: 6 },
  boxes: { flexDirection: "row", gap: 10 },
  box: {
    flex: 1,
    minHeight: isTV ? 72 : 48,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.sm,
    backgroundColor: color.ink3,
    boxShadow: `inset 0 0 0 1.5px ${color.line}`,
  },
  boxFocus: { boxShadow: `inset 0 0 0 2px ${color.amber}` },
  boxError: { boxShadow: `inset 0 0 0 2px ${color.danger}` },
  dot: { ...type.t2, fontSize: 24, lineHeight: 30 },
  hidden: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, opacity: 0, color: "transparent" },
});
