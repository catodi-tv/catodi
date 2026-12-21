// A request target's secret page (core/requests spec §3): the admin types the target's API key here, never through
// an agent (`request_targets_manage set-secret` answers this page's address). The key is never shown back.
import { Button, Field, Notice, Page } from "@catodi/ui-core";
import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { api, call } from "../../../../../src/api";
import { useLoad } from "../../../../../src/hooks";
import { t } from "../../../../../src/i18n";
import { useSession } from "../../../../../src/session";
import { useStepUp } from "../../../../../src/stepup";
import { Back } from "../../../../../src/ui";

export default function TargetSecret() {
  const { tg } = useLocalSearchParams<{ tg: string }>();
  const { me } = useSession();
  const admin = me?.role === "admin";
  const targets = useLoad(() => (admin ? call(api().GET("/api/v1/request-targets")) : Promise.resolve(null)), [admin]);
  const [value, setValue] = useState("");
  const act = useStepUp();
  const target = targets.data?.items.find((x) => x.id === tg);

  const store = () =>
    act.run(async (totpCode) => {
      await call(
        api().PUT("/api/v1/request-targets/{tg}/secret", { params: { path: { tg } }, body: { value, totpCode } }),
      );
      setValue("");
      // On to the target: with its key, its options load from the service (the next step of adding one).
      router.replace({ pathname: "/admin/requests/targets/[tg]", params: { tg } });
    });

  return (
    <Page
      title={t("secretTitle")}
      top={<Back to={admin ? { pathname: "/admin/requests/targets/[tg]", params: { tg } } : "/"} />}
    >
      {!admin ? (
        <Notice text={t("access.forbidden")} danger />
      ) : targets.data && !target ? (
        <Notice text={t("request.target-not-found")} danger />
      ) : target ? (
        <>
          <Notice text={t("targetSecretFor", { name: target.name, url: target.config?.url ?? "" })} />
          <Notice text={target.config?.hasSecret ? t("secretIsSet") : t("secretNotSet")} />
          <Field
            label={t("targetKey")}
            value={value}
            onChangeText={setValue}
            secureTextEntry
            autoComplete="off"
            autoCapitalize="none"
            autoFocus
          />
          <Button label={t("secretStore")} onPress={store} primary disabled={act.busy || act.asking || !value} />
          {act.field}
        </>
      ) : null}
      <Notice text={act.error ?? targets.error ?? null} danger={!!(act.error ?? targets.error)} />
    </Page>
  );
}
