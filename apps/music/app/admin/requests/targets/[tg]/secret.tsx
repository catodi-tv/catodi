// A request target's key page (core/requests spec §3; `request_targets_manage set-secret` answers this address): the
// shared page of packages/account-ui, behind "Confirm it's you". The key is never shown back.
import { RequestTargetSecret } from "@catodi/account-ui";
import { router, useLocalSearchParams } from "expo-router";
import { AdminSubPage } from "../../../../../src/admin-page";
import { t } from "../../../../../src/i18n";

export default function TargetSecret() {
  const { tg } = useLocalSearchParams<{ tg: string }>();
  return (
    <AdminSubPage title={t("secretTitle")} back={`/admin/requests/targets/${tg}` as never}>
      <RequestTargetSecret id={tg} open={(to) => router.replace(to as never)} />
    </AdminSubPage>
  );
}
