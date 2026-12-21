// Admin → a library's duplicates (core/files §7): byte-identical files, other encodes of the same copy, the same
// file on two titles for review. Keep both dismisses the pair for good. No trash action (D20: the apps treat the
// media as read-only); a true duplicate says to remove one copy in the file manager.
import type { Schemas } from "@catodi/client";
import { Button, Empty, Notice, Row, Section } from "@catodi/ui-core";
import { useLocalSearchParams } from "expo-router";
import { AdminPage } from "../../../src/admin-ui";
import { api, call } from "../../../src/api";
import { useAction, useLoad } from "../../../src/hooks";
import { lang, t } from "../../../src/i18n";
import { versionFacts } from "../../../src/library";

type Duplicate = Schemas["Duplicate"];
const classKey = {
  "true-duplicate": "dupTrue",
  version: "dupVersion",
  "possible-mismatch": "dupMismatch",
} as const;

export default function Duplicates() {
  const { lb } = useLocalSearchParams<{ lb: string }>();
  const list = useLoad(() => call(api().GET("/api/v1/libraries/{lb}/duplicates", { params: { path: { lb } } })), [lb]);
  const act = useAction();
  const keep = (d: Duplicate) =>
    act.run(async () => {
      await call(api().POST("/api/v1/duplicates/dismiss", { body: { a: d.a.id, b: d.b.id } }));
      list.reload();
    });

  const pairs = list.data?.items ?? [];
  return (
    <AdminPage title={t("duplicatesTitle")} loading={!list.data && !list.error}>
      <Notice text={list.error ?? act.error} danger />
      {list.data && !pairs.length ? <Empty title={t("duplicatesNone")} body={t("duplicatesNoneBody")} /> : null}
      {pairs.map((d) => (
        <Section key={`${d.a.id}-${d.b.id}`} title={t(classKey[d.class])}>
          {[d.a, d.b].map((v) => (
            <Row key={v.id} title={v.path} detail={versionFacts(v, lang()).join(" · ")} />
          ))}
          {d.class === "true-duplicate" ? <Notice text={t("dupSameHint")} /> : null}
          <Button label={t("dupKeepBoth")} onPress={() => keep(d)} disabled={act.busy} />
        </Section>
      ))}
    </AdminPage>
  );
}
