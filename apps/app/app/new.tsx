// Neu und bald (board DeskNew): what is coming out, in tabs (new episodes, new in Catodi, trending, in cinemas, coming
// soon), each entry with the one thing to do with it; beside it, the person's own requests. A kids profile gets no
// wish buttons and no titles the library lacks (the server sends none).
import { Button, Chip, Chips, color, Empty, gutter, isTV, radius, space, type } from "@catodi/ui-core";
import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { t } from "../src/i18n";
import { NewRow, Status } from "../src/new-ui";
import { canRequest, newTabs, statusText } from "../src/requests";
import { useRequests } from "../src/requests-ui";
import { type NewTab, useNewTab } from "../src/screens";
import { useSession } from "../src/session";
import { Failed } from "../src/ui";

export default function New() {
  const { me } = useSession();
  const { tab: link } = useLocalSearchParams<{ tab?: NewTab }>();
  const [want, setTab] = useState<NewTab>(link ?? "added");
  // Any tab's answer carries `wish`; until it is known only episodes and added show, and a hidden tab (a link to
  // trending without a request target) opens the first. The query follows the shown tab, so it settles on its own.
  const [wish, setWish] = useState<readonly string[]>();
  const { tabs, tab } = newTabs(wish, want);
  const q = useNewTab(tab);
  if (q.data?.wish && q.data.wish !== wish) setWish(q.data.wish);
  const { width } = useWindowDimensions();
  const phone = width < 768;
  const wide = width >= 1024;
  const may = canRequest(me);
  const mine = useRequests({ mine: true }, may);
  const wishes = (mine.data?.items ?? []).slice(0, 3);
  const items = q.data?.tab === tab ? q.data.items : [];
  return (
    <ScrollView style={styles.page}>
      <View
        role="main"
        style={[
          styles.column,
          { paddingHorizontal: gutter(width, isTV), paddingTop: phone ? space[4] : 40, paddingBottom: space[16] },
        ]}
      >
        <View style={styles.head}>
          <Text role="heading" aria-level={1} style={[type.t1, !phone && styles.bigTitle]}>
            {t("navNew")}
          </Text>
          <Text style={[type.body, { color: color.sand }]}>
            {t(may && tabs.length > 2 ? "newLead" : "newLeadPlain")}
          </Text>
        </View>
        <Chips label={t("navNew")}>
          {tabs.map((x) => (
            <Chip
              key={x.tab}
              label={t(x.label)}
              on={x.tab === tab}
              focus={x.tab === tab}
              onPress={() => {
                setTab(x.tab);
                router.setParams({ tab: x.tab }); // a reload or Back keeps the tab
              }}
            />
          ))}
        </Chips>
        <View style={[styles.columns, wide && styles.wide]}>
          <View style={styles.list}>
            <Failed of={q} />
            {q.data && items.length === 0 ? <Empty title={t("newEmpty")} /> : null}
            {items.length ? (
              <View style={styles.group}>
                {items.map((e, i) => (
                  <NewRow key={`${e.subject ?? e.titleId}`} e={e} tab={tab} first={i === 0} />
                ))}
              </View>
            ) : null}
          </View>
          {may && wishes.length ? (
            <View style={[styles.side, wide && { width: isTV ? 480 : 340 }]}>
              <View style={styles.sideHead}>
                <Text role="heading" aria-level={2} style={type.t3}>
                  {t("requestsMine")}
                </Text>
                <Button label={t("filterSeenAll")} variant="ghost" onPress={() => router.push("/requests")} />
              </View>
              {wishes.map((r) => (
                <View key={r.id} style={styles.wish}>
                  <Text style={type.label}>{r.year ? `${r.name} (${r.year})` : r.name}</Text>
                  <Status tone={r.status === "available" ? "ok" : "info"} text={statusText(r, t)} />
                </View>
              ))}
            </View>
          ) : null}
        </View>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  column: { width: "100%", maxWidth: isTV ? 1920 : 1600, alignSelf: "center", gap: space[5] },
  head: { gap: space[1] },
  bigTitle: { fontSize: 40, lineHeight: 44 },
  columns: { gap: space[6] },
  wide: { flexDirection: "row", alignItems: "flex-start", gap: space[8] },
  list: { flex: 1, minWidth: 0, gap: space[3] },
  group: { borderRadius: radius.md, backgroundColor: color.ink2, overflow: "hidden" },
  side: { gap: space[3], padding: space[5], borderRadius: radius.md, backgroundColor: color.ink2 },
  sideHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  wish: { gap: 2 },
});
