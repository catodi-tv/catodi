// Settings → Playback (board SettingsPlayback, without the subtitle rows): what an intro, recap and credits part does,
// the countdown to the next episode and "Still watching?". Saved to the account at once; every app reads the same.
import type { Schemas } from "@catodi/client";
import { Choice, color, Notice, Section, space, type } from "@catodi/ui-core";
import { useState } from "react";
import { Text, View } from "react-native";
import { SidePage } from "../../src/admin-ui";
import { api, call } from "../../src/api";
import { useAction, useLoad } from "../../src/hooks";
import { t } from "../../src/i18n";
import { toast } from "../../src/toast";
import { Failed } from "../../src/ui";

type S = Schemas["PlaybackSettings"];
type Mode = S["intro"];

const modes = (): { value: Mode; label: string }[] => [
  { value: "off", label: t("skipOff") },
  { value: "button", label: t("skipButton") },
  { value: "auto", label: t("skipAuto") },
  { value: "auto-not-first", label: t("skipAutoNotFirst") },
];
const seconds = (): { value: S["autoplayNextSeconds"]; label: string }[] =>
  ([0, 5, 10, 20] as const).map((n) => ({ value: n, label: n ? t("playbackSeconds", { n }) : t("skipOff") }));
const episodes = (): { value: S["stillWatchingAfter"]; label: string }[] =>
  ([0, 2, 3, 5] as const).map((n) => ({ value: n, label: n ? String(n) : t("playbackNever") }));

export default function Playback() {
  const load = useLoad(() => call(api().GET("/api/v1/me/playback-settings")), []);
  const [mine, setMine] = useState<S | null>(null);
  const act = useAction();
  const s = mine ?? load.data;
  const set = (patch: Partial<S>) => {
    if (!s) return;
    setMine({ ...s, ...patch });
    void act.run(async () => {
      try {
        setMine(await call(api().PUT("/api/v1/me/playback-settings", { body: patch })));
        toast(t("saved"));
      } catch (e) {
        setMine(null);
        throw e;
      }
    });
  };
  const hint = (text: string) => <Text style={[type.meta, { color: color.sand }]}>{text}</Text>;
  return (
    <SidePage kind="settings" title={t("playbackTitle")} loading={!s && !load.error}>
      {s ? (
        <View style={{ gap: space[8] }}>
          <Section title={t("playbackSkipTitle")}>
            {hint(t("playbackSkipHint"))}
            {(["intro", "recap", "credits"] as const).map((k) => (
              <Choice<Mode>
                key={k}
                label={t(k === "intro" ? "playbackIntro" : k === "recap" ? "playbackRecap" : "playbackCredits")}
                value={s[k]}
                options={modes()}
                onChange={(value) => set({ [k]: value })}
              />
            ))}
          </Section>
          <Section title={t("playbackNextTitle")}>
            {/* Each hint inside its own choice: under the chips it read as the next one's label (VAPP-23). */}
            <Choice
              label={t("playbackAutoplay")}
              hint={t("playbackAutoplayHint")}
              value={s.autoplayNextSeconds}
              options={seconds()}
              onChange={(autoplayNextSeconds) => set({ autoplayNextSeconds })}
            />
            <Choice
              label={t("playbackStill")}
              hint={t("playbackStillHint")}
              value={s.stillWatchingAfter}
              options={episodes()}
              onChange={(stillWatchingAfter) => set({ stillWatchingAfter })}
            />
          </Section>
        </View>
      ) : null}
      {/* Under the sections: their empty live regions put a gap under the heading (VAPP-23). */}
      <Notice text={act.error} danger />
      <Failed of={load} />
    </SidePage>
  );
}
