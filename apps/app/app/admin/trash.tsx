// Admin → Trash (products/video/cleanup/spec.md): what was deleted, by title, the next to go for good first; Restore,
// or Delete for good at once.
import { bytesText } from "@catodi/account";
import type { Schemas } from "@catodi/client";
import { Button, Empty, Notice, Row, space } from "@catodi/ui-core";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { AdminPage } from "../../src/admin-ui";
import { api, call } from "../../src/api";
import { useFileChanges } from "../../src/file-change";
import { useLoad } from "../../src/hooks";
import { lang, t } from "../../src/i18n";
import { queryClient } from "../../src/query";

const PAGE = 50;

export default function Trash() {
  const [pages, setPages] = useState(1);
  const list = useLoad(async () => {
    const items: Schemas["TrashTitle"][] = [];
    let cursor: string | undefined;
    for (let i = 0; i < pages; i++) {
      const query = { limit: PAGE, cursor };
      const page = await call(api().GET("/api/v1/trash/titles", { params: { query } }));
      items.push(...page.items);
      cursor = page.nextCursor ?? undefined;
      if (!cursor) break;
    }
    return { items, more: !!cursor };
  }, [pages]);
  const files = useFileChanges(() => {
    list.reload();
    void queryClient.invalidateQueries();
  });
  const day = (iso: string) => new Date(iso).toLocaleDateString(lang(), { dateStyle: "medium" });
  return (
    <AdminPage title={t("adminTrash")} subtitle={t("trashHint")} loading={!list.data && !list.error}>
      <Notice text={list.error ?? null} danger />
      {files.view}
      {list.data && !list.data.items.length ? <Empty title={t("trashNone")} /> : null}
      <View style={styles.list}>
        {list.data?.items.map((x) => {
          const of = x.title ? { title: x.title } : { file: x.file ?? "" };
          return (
            <Row
              key={x.title ?? x.file}
              title={x.name}
              detail={t("trashLine", { n: x.files, size: bytesText(x.bytes), date: day(x.purgeAt) })}
              end={
                <View style={styles.end}>
                  <Button
                    label={t("filesRestore")}
                    name={`${t("filesRestore")}: ${x.name}`}
                    variant="outline"
                    onPress={() => files.ask({ change: { action: "restore", ...of }, name: x.name })}
                  />
                  <Button
                    label={t("filesPurge")}
                    name={`${t("filesPurge")}: ${x.name}`}
                    danger
                    onPress={() => files.ask({ change: { action: "purge", ...of }, name: x.name })}
                  />
                </View>
              }
            />
          );
        })}
      </View>
      {list.data?.more ? (
        <Button label={t("browseMore")} variant="outline" onPress={() => setPages(pages + 1)} disabled={list.loading} />
      ) : null}
    </AdminPage>
  );
}

const styles = StyleSheet.create({
  list: { gap: space[2] },
  end: { flexDirection: "row", flexWrap: "wrap", gap: space[2] },
});
