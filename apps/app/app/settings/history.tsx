// Settings → Verlauf: what the active profile finished watching, newest first, 50 at a time. A row opens the title;
// "Entfernen" takes the entry out of the history (the watched mark and the resume point stay).

import { Button, color, Empty, Notice, Picture, radius, space, type } from "@catodi/ui-core";
import { useQueryClient } from "@tanstack/react-query";
import { router } from "expo-router";
import { StyleSheet, Text, View } from "react-native";
import { SidePage } from "../../src/admin-ui";
import { api, call } from "../../src/api";
import { art } from "../../src/home-ui";
import { useAction } from "../../src/hooks";
import { lang, t } from "../../src/i18n";
import { useScope } from "../../src/query";
import { useHistory } from "../../src/screens";
import { Failed } from "../../src/ui";

const when = (iso: string) =>
  new Intl.DateTimeFormat(lang(), { day: "numeric", month: "short", year: "numeric" }).format(new Date(iso));

export default function History() {
  const h = useHistory();
  const qc = useQueryClient();
  const scope = useScope();
  const act = useAction();
  const items = h.data?.pages.flatMap((p) => p.items) ?? [];
  const remove = (it: string) =>
    act.run(async () => {
      await call(api().DELETE("/api/v1/me/history/{it}", { params: { path: { it } } }));
      await qc.invalidateQueries({ queryKey: [...scope, "history"] });
    });
  return (
    <SidePage
      kind="settings"
      title={t("settingsHistoryNav")}
      subtitle={t("settingsHistoryIntro")}
      loading={h.isPending}
    >
      <Failed of={h} />
      <Notice text={act.error} danger />
      {h.data && items.length === 0 ? <Empty title={t("historyNone")} body={t("historyNoneBody")} /> : null}
      <View style={styles.list}>
        {items.map((e) => {
          const what =
            e.episode !== null
              ? `${e.title.name} · ${t("historyEpisode", { s: e.season ?? 0, e: e.episode })}`
              : e.title.name;
          return (
            <View key={e.itemId} style={styles.row}>
              <View style={styles.poster}>
                <Picture uri={art(e.title.poster)} ratio={2 / 3} small title={e.title.name} />
              </View>
              <View style={styles.text}>
                <Text
                  role="link"
                  style={type.label}
                  numberOfLines={1}
                  onPress={() => router.push({ pathname: "/title/[ti]", params: { ti: e.title.id } })}
                >
                  {what}
                </Text>
                <Text style={type.meta}>
                  {[when(e.at), e.plays > 1 ? t("historyPlays", { n: e.plays }) : null].filter(Boolean).join(" · ")}
                </Text>
              </View>
              <Button
                label={t("historyRemove", { name: what })}
                icon="close"
                iconOnly
                variant="ghost"
                onPress={() => remove(e.itemId)}
                disabled={act.busy}
              />
            </View>
          );
        })}
      </View>
      {h.hasNextPage ? (
        <Button
          label={t("browseMore")}
          variant="outline"
          onPress={() => h.fetchNextPage()}
          disabled={h.isFetchingNextPage}
        />
      ) : null}
    </SidePage>
  );
}

const styles = StyleSheet.create({
  list: { gap: space[2] },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[4],
    padding: space[3],
    borderRadius: radius.md,
    backgroundColor: color.ink2,
  },
  poster: { width: 40 },
  text: { flex: 1, minWidth: 0, gap: 2 },
});
