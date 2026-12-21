// Admin → identify one title: TMDB candidates for its parsed name and year, or for a name and year typed here; the
// pick is locked against automatic matching. When another title already had that match, the files move there.
import { Button, Field, Notice, Row, Section } from "@catodi/ui-core";
import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { AdminPage } from "../../../src/admin-ui";
import { api, call } from "../../../src/api";
import { useAction, useLoad } from "../../../src/hooks";
import { t } from "../../../src/i18n";
import { queryClient } from "../../../src/query";

export default function Identify() {
  const { ti } = useLocalSearchParams<{ ti: string }>();
  const [name, setName] = useState("");
  const [year, setYear] = useState("");
  const [asked, setAsked] = useState<{ q?: string; year?: number }>({});
  const found = useLoad(
    () => call(api().GET("/api/v1/titles/{ti}/candidates", { params: { path: { ti }, query: asked } })),
    [ti, asked.q, asked.year],
  );
  const act = useAction();
  const search = () => {
    const y = Number(year);
    setAsked({ q: name.trim() || undefined, year: Number.isInteger(y) && y > 1800 ? y : undefined });
  };
  const pick = (tmdb: { kind: "movie" | "tv"; id: number }) =>
    act.run(async () => {
      const title = await call(
        api().POST("/api/v1/titles/{ti}/identify", { params: { path: { ti } }, body: { tmdb } }),
      );
      // Every cached screen may show the old name or card.
      await queryClient.invalidateQueries();
      router.replace({ pathname: "/title/[ti]", params: { ti: title.id } });
    });

  return (
    <AdminPage title={t("identifyTitle")}>
      <Section title={t("identifySearch")}>
        <Field label={t("identifyName")} value={name} onChangeText={setName} onSubmitEditing={search} />
        <Field label={t("identifyYear")} value={year} onChangeText={setYear} inputMode="numeric" maxLength={4} />
        <Button label={t("navSearch")} onPress={search} />
      </Section>
      <Notice text={found.error ?? act.error} danger />
      <Section title={t("identifyCandidates")}>
        {found.data && !found.data.items.length ? <Notice text={t("identifyNoCandidates")} /> : null}
        {found.data?.items.map((c) => (
          <Row
            key={`${c.tmdb.kind}:${c.tmdb.id}`}
            title={[c.name, c.year].filter(Boolean).join(" · ")}
            detail={[
              c.originalName && c.originalName !== c.name ? c.originalName : null,
              t(c.tmdb.kind === "tv" ? "identifyShow" : "identifyMovie"),
              c.inLibrary ? t("identifyInLibrary") : null,
              c.overview,
            ]
              .filter(Boolean)
              .join("\n")}
            end={<Button label={t("identifyPick")} onPress={() => pick(c.tmdb)} disabled={act.busy} />}
          />
        ))}
      </Section>
    </AdminPage>
  );
}
