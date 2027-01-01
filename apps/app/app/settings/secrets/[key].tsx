// The secret page (auth spec §13, core/settings spec): an admin types a secret setting here, never through an agent
// or with other settings. The value is never shown back; the page says only whether one is set.
import { Button, buttonRows, Field, Notice } from "@catodi/ui-core";
import { useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { SidePage } from "../../../src/admin-ui";
import { api, call } from "../../../src/api";
import { useAction, useLoad } from "../../../src/hooks";
import { t } from "../../../src/i18n";
import { useSession } from "../../../src/session";
import { useStepUp } from "../../../src/stepup";

export default function Secret() {
  const { key } = useLocalSearchParams<{ key: string }>();
  const { me } = useSession();
  const settings = useLoad(() => call(api().GET("/api/v1/settings")), []);
  const [value, setValue] = useState("");
  const [done, setDone] = useState<string | null>(null);
  const act = useAction();
  const put = useStepUp();
  const item = settings.data?.items.find((i) => i.key === key && i.secret);

  const store = () =>
    put.run(async (totpCode) => {
      await call(api().PUT("/api/v1/settings/secrets/{key}", { params: { path: { key } }, body: { value, totpCode } }));
      setValue("");
      setDone(t("secretStored"));
      settings.reload();
    });
  const clear = () =>
    act.run(async () => {
      await call(api().DELETE("/api/v1/settings/secrets/{key}", { params: { path: { key } } }));
      setDone(t("secretCleared"));
      settings.reload();
    });

  return (
    <SidePage kind="settings" title={t("secretTitle")}>
      {me?.role !== "admin" ? (
        <Notice text={t("access.forbidden")} danger />
      ) : settings.data && !item ? (
        <Notice text={t("settings.unknown-key")} danger />
      ) : item ? (
        <>
          <Notice text={t("secretFor", { key })} />
          <Notice text={item.set ? t("secretIsSet") : t("secretNotSet")} />
          <Field
            label={t("secretValue")}
            value={value}
            onChangeText={setValue}
            secureTextEntry
            autoComplete="off"
            autoCapitalize="none"
            autoFocus
          />
          {buttonRows(
            <Button label={t("secretStore")} onPress={store} primary disabled={put.busy || put.asking || !value} />,
          )}
          {put.field}
          {item.set ? buttonRows(<Button label={t("secretClear")} onPress={clear} danger disabled={act.busy} />) : null}
        </>
      ) : null}
      <Notice
        text={put.error ?? act.error ?? settings.error ?? done}
        danger={!!(put.error ?? act.error ?? settings.error)}
      />
    </SidePage>
  );
}
