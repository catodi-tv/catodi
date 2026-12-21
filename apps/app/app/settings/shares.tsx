// Share links (core/share), in the lists and sharing language (W6.6): your active guest links, newest first, each with its address and a revoke; admins can
// show everyone's. A guest playing a revoked link stops at the next heartbeat.
import { Choice, Empty, Notice, Page, Row, Section, space } from "@catodi/ui-core";
import { useState } from "react";
import { View } from "react-native";
import { api, call } from "../../src/api";
import { useAction, useLoad } from "../../src/hooks";
import { t, when } from "../../src/i18n";
import { BackTo } from "../../src/listparts";
import { useSession } from "../../src/session";
import { Confirm, Failed } from "../../src/ui";

export default function Shares() {
  const { me } = useSession();
  const [all, setAll] = useState<"true" | "false">("false");
  // ponytail: one page of 200; a person holds at most 20 active links, a household rarely more.
  const links = useLoad(
    () => call(api().GET("/api/v1/share-links", { params: { query: { all, limit: 200 } } })),
    [all],
  );
  const act = useAction();
  const revoke = (sh: string) =>
    act.run(async () => {
      await call(api().DELETE("/api/v1/share-links/{sh}", { params: { path: { sh } } }));
      links.reload();
    });

  return (
    <Page title={t("sharesTitle")} top={<BackTo to="/settings" />}>
      {me?.role === "admin" ? (
        <Choice<"true" | "false">
          label={t("sharesWhose")}
          value={all}
          onChange={setAll}
          options={[
            { value: "false", label: t("sharesMine") },
            { value: "true", label: t("sharesEveryone") },
          ]}
        />
      ) : null}
      <Section title={t("sharesActive")}>
        {links.data && !links.data.items.length ? <Empty title={t("sharesNone")} /> : null}
        <View style={{ gap: space[2] }}>
          {links.data?.items.map((l) => (
            <Row
              key={l.id}
              title={[l.name, l.lang?.toUpperCase()].filter(Boolean).join(" · ")}
              detail={[
                t("guestUntil", { date: when(l.expiresAt) }),
                l.singleUse ? t("shareSingle") : null,
                l.usedAt ? t("sharesUsed", { when: when(l.usedAt) }) : null,
                all === "true" ? t("sharesBy", { name: l.createdBy.name }) : null,
              ]
                .filter(Boolean)
                .join(" · ")
                .concat(`\n${l.url}`)}
              end={<Confirm label={t("revoke")} ask={t("sharesRevokeAsk")} onConfirm={() => revoke(l.id)} />}
            />
          ))}
        </View>
      </Section>
      <Notice text={act.error} danger />
      <Failed of={links} />
    </Page>
  );
}
