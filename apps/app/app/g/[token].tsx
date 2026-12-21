// A guest link's page (core/share/spec.md "Guest page", board GuestDesk): no sign-in, no app chrome. It shows what was shared, by
// whom and until when, and plays it with the app's player over the guest calls; the token in the path is the only
// capability, and no session token ever goes into a URL. The server marks every response noindex (core/kernel/robots.ts).
import { Backdrop, Button, color, Empty, Glyph, Picture, space, type } from "@catodi/ui-core";
import { useQuery } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { api, call, errorKey, passing, serverBase } from "../../src/api";
import { t, when } from "../../src/i18n";
import { artUrl, langName } from "../../src/library";
import { guestFacts } from "../../src/lists";
import { clock, startProfile } from "../../src/player";
import { deviceProfile, type PlayerIo, Playing } from "../play/[it]";

const guestIo = (token: string): PlayerIo => {
  const path = (ps: string) => ({ params: { path: { token, ps } } });
  return {
    start: (startMs, fallback, maxHeight, refused) =>
      call(
        api().POST("/api/v1/guest/{token}/playback-sessions", {
          params: { path: { token } },
          body: {
            startMs,
            deviceProfile: startProfile({ ...deviceProfile(), ...(maxHeight ? { maxHeight } : {}) }, fallback, refused),
          },
        }),
      ),
    beat: (ps, body) => call(api().PATCH("/api/v1/guest/{token}/playback-sessions/{ps}", { ...path(ps), body })),
    tracks: (ps, body) =>
      call(api().POST("/api/v1/guest/{token}/playback-sessions/{ps}/tracks", { ...path(ps), body })),
    end: (ps) => call(api().DELETE("/api/v1/guest/{token}/playback-sessions/{ps}", path(ps))),
    guest: true,
  };
};

export default function GuestPage() {
  const { token } = useLocalSearchParams<{ token: string }>();
  const [playing, setPlaying] = useState(false);
  const { width } = useWindowDimensions();
  const share = useQuery({
    queryKey: ["guest", token],
    queryFn: () => call(api().GET("/api/v1/guest/{token}", { params: { path: { token } } })),
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
  });
  const g = share.data;
  if (g && playing)
    return (
      <Playing
        itemId=""
        copyId=""
        startMs={0}
        title={g.name}
        next={null}
        art={g.backdrop?.url ?? null}
        io={guestIo(token)}
      />
    );
  const phone = width < 768;
  const brand = (
    <View style={[styles.brand, { right: phone ? space[4] : space[12] }]} aria-hidden>
      <Glyph size={23} />
      <Text style={[type.caption, { color: color.cream }]}>{t("appName")}</Text>
    </View>
  );
  if (!g)
    return (
      <View role="main" style={[styles.page, styles.centre]}>
        {brand}
        {share.error ? (
          <Empty
            title={t(errorKey(share.error))}
            action={
              passing(share.error) ? (
                <Button
                  label={t("retry")}
                  variant="outline"
                  onPress={() => void share.refetch()}
                  disabled={share.isFetching}
                />
              ) : null
            }
          />
        ) : (
          <Text style={[type.body, { color: color.sand }]}>{t("loading")}</Text>
        )}
      </View>
    );
  const art = (i: typeof g.poster) => (i ? artUrl(i.url, serverBase()) : null);
  const backdrop = art(g.backdrop);
  return (
    <ScrollView style={styles.page} contentContainerStyle={styles.fill}>
      <View role="main" style={styles.fill}>
        <Backdrop uri={backdrop} phone={phone} />
        {brand}
        <View
          style={[
            styles.content,
            phone
              ? { padding: space[4], paddingTop: 160, gap: space[6] }
              : { paddingHorizontal: 96, paddingBottom: 96, paddingTop: 120 },
          ]}
        >
          <View style={[styles.poster, { width: phone ? 140 : 240 }]}>
            <Picture uri={art(g.poster)} ratio={2 / 3} title={g.name} />
          </View>
          <View style={styles.text}>
            <Text style={[type.body, { color: color.sand }]}>{t("guestSharedBy", { name: g.sharedBy })}</Text>
            <Text role="heading" aria-level={1} style={phone ? type.displaySm : type.display}>
              {g.name}
            </Text>
            <Text style={[type.body, { color: color.sand }]}>{guestFacts(g, langName, clock)}</Text>
            {g.overview ? <Text style={[type.bodyLg, { color: color.sand }]}>{g.overview}</Text> : null}
            <View style={styles.actions}>
              <Button
                label={t("guestPlay")}
                icon="play"
                onPress={() => setPlaying(true)}
                primary
                large
                glow
                autoFocus
              />
              <Text style={[type.caption, { color: color.sand }]}>{t("guestUntil", { date: when(g.expiresAt) })}</Text>
            </View>
          </View>
        </View>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: color.ink0 },
  fill: { flexGrow: 1 },
  centre: { alignItems: "center", justifyContent: "center", padding: space[6] },
  brand: { position: "absolute", top: space[8], flexDirection: "row", alignItems: "center", gap: space[2] },
  content: {
    flexGrow: 1,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "flex-end",
    alignContent: "flex-end",
    gap: space[12],
  },
  poster: { boxShadow: "0 24px 60px rgba(0,0,0,0.6)" },
  text: { flex: 1, minWidth: 260, maxWidth: 620, gap: space[4] },
  actions: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space[4], marginTop: space[2] },
});
