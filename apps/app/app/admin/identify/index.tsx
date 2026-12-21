// Admin → Identify: titles known by their file names only (no TMDB match), newest first; each opens its candidates.
import { Empty, Notice, Row } from "@catodi/ui-core";
import { router } from "expo-router";
import { AdminPage } from "../../../src/admin-ui";
import { api, call } from "../../../src/api";
import { useLoad } from "../../../src/hooks";
import { t } from "../../../src/i18n";

export default function Unmatched() {
  const list = useLoad(() => call(api().GET("/api/v1/unmatched-titles", { params: { query: { limit: 100 } } })), []);
  const items = list.data?.items ?? [];
  return (
    <AdminPage title={t("identifyListTitle")}>
      <Notice text={list.error ?? null} danger />
      {list.data && !items.length ? <Empty title={t("identifyNone")} body={t("identifyNoneBody")} /> : null}
      {items.map((u) => (
        <Row
          key={u.title.id}
          title={u.title.name}
          detail={[u.path, t("identifyFiles", { n: u.files })].join("\n")}
          onPress={() => router.push({ pathname: "/admin/identify/[ti]", params: { ti: u.title.id } })}
        />
      ))}
    </AdminPage>
  );
}
