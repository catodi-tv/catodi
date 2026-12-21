// The phone as a TV's remote (Play on TV, products/video/remote/spec.md): what plays on the TV and where, −30/−10 s,
// play/pause, +10/+30 s and stop. Volume stays on the TV. The TV's state comes from its reports, read every second.
import { Button, color, Icon, Notice, Screen, SeekGlyph, space, type } from "@catodi/ui-core";
import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { errorKey } from "../../src/api";
import { t } from "../../src/i18n";
import { clock } from "../../src/player";
import { sendTv, type TvCommand, useTvs } from "../../src/remote";

const leave = () => (router.canGoBack() ? router.back() : router.replace("/"));

export default function RemotePage() {
  const { dv, title } = useLocalSearchParams<{ dv: string; title?: string }>();
  const tvs = useTvs(1000);
  const [error, setError] = useState<string | null>(null);
  const tv = tvs.data?.items.find((x) => x.id === dv);
  const st = tv?.state ?? null;
  const send = (c: TvCommand) =>
    sendTv(dv, c).then(
      () => setError(null),
      (e) => setError(t(errorKey(e))),
    );
  const gone = tvs.isSuccess && !tv;
  // Controls while the TV plays or has not reported yet (just started); stopped, only Back.
  const live = !!tv && !(st && !st.itemId);
  return (
    <Screen>
      <View style={styles.center}>
        <Icon name="cast" size={48} tint={color.sand} />
        {title ? (
          <Text role="heading" aria-level={1} style={[type.t2, styles.say]}>
            {title}
          </Text>
        ) : null}
        <Text style={[type.body, styles.say, { color: color.sand }]}>
          {gone ? t("remote.tv-not-found") : tv ? t(live ? "remoteOn" : "remoteIdle", { name: tv.name }) : ""}
        </Text>
        {st?.itemId ? (
          <Text style={[type.mono, styles.say, { color: color.sand }]} testID="remote-position">
            {clock(st.positionMs)} / {clock(st.durationMs ?? 0)}
          </Text>
        ) : null}
        {live ? (
          <>
            <View style={styles.actions}>
              {([-30_000, -10_000, 10_000, 30_000] as const).map((ms) => (
                <Button
                  key={ms}
                  label={t(
                    ms === -30_000
                      ? "remoteBack30"
                      : ms === -10_000
                        ? "playerBack10"
                        : ms === 10_000
                          ? "playerForward10"
                          : "playerForward30",
                  )}
                  glyph={<SeekGlyph icon={ms < 0 ? "rew" : "fwd"} badge={String(Math.abs(ms) / 1000)} size={24} />}
                  iconOnly
                  variant="glass"
                  large
                  onPress={() => send({ action: "seek", byMs: ms })}
                />
              ))}
            </View>
            <Button
              label={st?.paused ? t("playerPlay") : t("playerPause")}
              icon={st?.paused ? "play" : "pause"}
              primary
              large
              onPress={() => send({ action: st?.paused ? "resume" : "pause" })}
            />
            <Button label={t("remoteStop")} icon="close" variant="outline" onPress={() => send({ action: "stop" })} />
          </>
        ) : null}
        <Notice text={error} danger />
        <Button label={t("back")} icon="back" variant="ghost" onPress={leave} />
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: space[4], padding: space[6] },
  say: { textAlign: "center" },
  actions: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: space[3] },
});
