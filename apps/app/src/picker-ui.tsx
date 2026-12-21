// The one folder picker of setup and Admin → Libraries (src/picker.ts has its rules), as board SetupDesk draws it:
// the suggested libraries with their count and a line on how folders group, then every other free folder in its own
// group. A row is one checkbox (the whole row is the hit area): a square box, the bold name with its language chip,
// the folders in mono; a ticked row shows its name field, a row without a language says so in the danger colour.
import {
  color,
  Focusable,
  Icon,
  isTV,
  LangChips,
  Notice,
  type PressState,
  radius,
  space,
  stateFill,
  type,
} from "@catodi/ui-core";
import { useState } from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";
import { t } from "./i18n";
import { langName } from "./library";
import type { Pick, Suggestion } from "./picker";

/** A suggestion's name in the person's words ("Filme · Deutsch", "Filme"); null when its kind is unknown. */
export const suggestionName = (s: Suggestion) =>
  s.kind
    ? [t(s.kind === "movies" ? "kindMovies" : "kindTv"), s.language && langName(s.language)].filter(Boolean).join(" · ")
    : null;

export function Picker({ picks, onChange }: { picks: Pick[]; onChange: (next: Pick[]) => void }) {
  const set = (key: string, change: Partial<Pick>) =>
    onChange(picks.map((p) => (p.key === key ? { ...p, ...change } : p)));
  const row = (p: Pick, i: number) => {
    const unknown = !p.language && (p.suggested || p.on);
    return (
      <View key={p.key} style={[styles.li, i > 0 && styles.hair]}>
        {/* The checkbox is the whole row, under the visible parts; only the name field takes its own clicks. */}
        <Focusable
          role="checkbox"
          aria-checked={p.on}
          accessibilityState={{ checked: p.on }}
          accessibilityLabel={[
            p.suggested ? p.name : p.shown.join(", "),
            [
              ...(p.suggested ? [p.shown.join(", ")] : []),
              p.language ? langName(p.language) : t("languageUnknown"),
            ].join(" · "),
          ].join(", ")}
          onPress={() => set(p.key, { on: !p.on })}
          style={(s: PressState) => [styles.hit, { backgroundColor: stateFill("transparent", color.cream, s) }]}
        />
        <View style={[styles.box, p.on && styles.boxOn, styles.pass]}>
          {p.on ? <Icon name="check" size={16} tint={color.onAmber} /> : null}
        </View>
        <View style={[styles.text, styles.through]}>
          <View style={[styles.name, styles.pass]}>
            <Text style={[type.label, styles.shrink]}>{p.name}</Text>
            {p.suggested ? <LangChips codes={[p.language ?? "??"]} /> : null}
          </View>
          {/* Sand, not the board's dust: dust falls under 4.5:1 on the row's hover fill. */}
          <Text style={[type.mono, styles.pass, { color: color.sand }]}>{p.paths.join("  ·  ")}</Text>
          {p.on ? <NameInput value={p.name} onChange={(name) => set(p.key, { name })} /> : null}
          {unknown ? (
            <Text style={[type.caption, styles.pass, { color: color.danger }]}>{t("languageUnknown")}</Text>
          ) : null}
        </View>
      </View>
    );
  };
  const suggested = picks.filter((p) => p.suggested);
  const other = picks.filter((p) => !p.suggested);
  return (
    <View style={styles.picker}>
      {picks.length === 0 ? <Notice text={t("pickerNothing")} /> : null}
      {suggested.length ? (
        <>
          <View style={styles.head}>
            <Text role="heading" aria-level={2} style={[type.label, styles.shrink]}>
              {t("pickerSuggested")}
            </Text>
            <Text style={type.meta}>{t("pickerFound", { n: suggested.length })}</Text>
          </View>
          <Text style={type.meta}>{t("pickerSuggestedHint")}</Text>
          <View style={styles.group}>{suggested.map(row)}</View>
        </>
      ) : null}
      {other.length ? (
        <>
          <Text role="heading" aria-level={2} style={[type.label, suggested.length > 0 && styles.apart]}>
            {t("pickerOther")}
          </Text>
          <View style={styles.group}>{other.map(row)}</View>
        </>
      ) : null}
    </View>
  );
}

/** A ticked row's name: a small input with "Name der Bibliothek" in front of the value (its accessible name too). */
function NameInput({ value, onChange }: { value: string; onChange: (name: string) => void }) {
  const [focused, setFocused] = useState(false);
  return (
    <View style={[styles.input, focused && styles.inputFocus]}>
      <Text style={[styles.inputText, { color: color.dust }]} aria-hidden>
        {t("pickerName")}
      </Text>
      <TextInput
        value={value}
        onChangeText={onChange}
        accessibilityLabel={t("pickerName")}
        maxLength={40}
        autoCorrect={false}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        style={[styles.inputText, styles.field]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  picker: { gap: 10, alignSelf: "stretch" },
  head: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-end", gap: space[3] },
  shrink: { flexShrink: 1 },
  apart: { marginTop: 6 },
  group: { backgroundColor: color.ink2, borderRadius: radius.md, overflow: "hidden" },
  li: {
    minHeight: 56,
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    paddingHorizontal: space[4],
    paddingVertical: 10,
  },
  hair: { boxShadow: `inset 0 1px 0 ${color.line}` },
  pass: { pointerEvents: "none" },
  through: { pointerEvents: "box-none" },
  hit: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 },
  box: {
    width: 22,
    height: 22,
    borderRadius: radius.xs,
    borderWidth: 2,
    borderColor: color.dust,
    alignItems: "center",
    justifyContent: "center",
  },
  boxOn: { backgroundColor: color.amber, borderColor: color.amber },
  text: { flex: 1, gap: 6 },
  name: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space[2] },
  input: {
    minHeight: isTV ? 72 : 40,
    paddingHorizontal: space[4],
    flexDirection: "row",
    alignItems: "center",
    gap: space[1],
    borderRadius: radius.sm,
    backgroundColor: color.ink3,
    boxShadow: `inset 0 0 0 1.5px ${color.line}`,
  },
  inputFocus: { boxShadow: `inset 0 0 0 2px ${color.amber}` },
  inputText: { ...type.body, fontSize: isTV ? 26 : 14 },
  field: { flex: 1, minWidth: 0, alignSelf: "stretch", color: color.cream },
});
