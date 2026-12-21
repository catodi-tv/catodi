// Settings → Startseite (board SettingsHome): which Home rows this profile sees and in which order, saved at once to
// the account (the TV reads the same). Weiterschauen stays at the top; the hero is no row. Order: up and down arrows
// (focusable, always there); there is no drag handle yet.
import type { Key } from "@catodi/i18n";
import { Button, color, Icon, Notice, Row, radius, Switch, space, type } from "@catodi/ui-core";
import { StyleSheet, Text, View } from "react-native";
import { SidePage } from "../../src/admin-ui";
import { DEFAULT_HOME_ROWS, type HomeRow, moveRow, switchRow } from "../../src/discover";
import { t } from "../../src/i18n";
import { wishShown } from "../../src/requests";
import { queryError, useHomeRows, useNewTab } from "../../src/screens";
import { Failed } from "../../src/ui";

const WORDS: Record<HomeRow["key"], { title: Key; note: Key }> = {
  arrivals: { title: "homeRowArrivals", note: "homeRowArrivalsNote" },
  recent: { title: "homeRowRecent", note: "homeRowRecentNote" },
  because: { title: "homeRowBecause", note: "homeRowBecauseNote" },
  collections: { title: "homeRowCollections", note: "homeRowCollectionsNote" },
  genres: { title: "homeRowGenres", note: "homeRowGenresNote" },
  trending: { title: "homeRowTrending", note: "homeRowTrendingNote" },
  tonight: { title: "homeTonight", note: "homeRowTonightNote" },
  top: { title: "homeRowTop", note: "homeRowTopNote" },
};

export default function HomeRows() {
  const { rows, save } = useHomeRows();
  // Home's own trending query (cached): its `wish` says whether a request target takes films or series.
  const trending = useNewTab("trending");
  const wish = trending.data?.wish;
  const all = rows.data?.rows ?? DEFAULT_HOME_ROWS;
  // "Gerade beliebt" lists titles to wish for: no row to offer while no request target takes films or series.
  const hidden = wishShown(wish, ["movie", "series"]) ? [] : all.filter((r) => r.key === "trending");
  const list = all.filter((r) => !hidden.includes(r));
  const put = (next: HomeRow[]) => save.mutate([...next, ...hidden]);
  return (
    <SidePage
      kind="settings"
      title={t("settingsHomeNav")}
      subtitle={t("settingsHomeIntro")}
      loading={rows.isPending || trending.isPending}
    >
      <Failed of={rows} />
      <Notice text={save.error ? queryError(save) : null} danger />
      <View style={styles.group}>
        <Row title={t("rowContinue")} detail={t("homeRowAlways")} />
        {list.map((r, i) => {
          const name = t(WORDS[r.key].title);
          return (
            <Row
              key={r.key}
              title={name}
              detail={t(WORDS[r.key].note)}
              end={
                <View style={styles.end}>
                  <Button
                    label={t("homeRowUp", { row: name })}
                    icon="up"
                    iconOnly
                    variant="ghost"
                    disabled={i === 0}
                    onPress={() => put(moveRow(list, r.key, -1))}
                  />
                  <Button
                    label={t("homeRowDown", { row: name })}
                    icon="down"
                    iconOnly
                    variant="ghost"
                    disabled={i === list.length - 1}
                    onPress={() => put(moveRow(list, r.key, 1))}
                  />
                  <Switch
                    label={t("homeRowSwitch", { row: name })}
                    value={r.on}
                    onChange={() => put(switchRow(list, r.key))}
                  />
                </View>
              }
            />
          );
        })}
      </View>
      <View style={styles.foot}>
        <Button label={t("homeRowsReset")} variant="ghost" onPress={() => put(DEFAULT_HOME_ROWS)} />
        <View style={styles.saved}>
          <Icon name="check" size={14} tint={color.available} />
          <Text style={[type.meta, { color: color.available }]}>{t("homeRowsSaved")}</Text>
        </View>
      </View>
      <Text style={[type.meta, { color: color.dust }]}>{t("homeRowsHero")}</Text>
    </SidePage>
  );
}

const styles = StyleSheet.create({
  group: { maxWidth: 760, borderRadius: radius.md, backgroundColor: color.ink2, overflow: "hidden" },
  saved: { flexDirection: "row", alignItems: "center", gap: space[1] },
  end: { flexDirection: "row", alignItems: "center", gap: space[1] },
  foot: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space[4] },
});
