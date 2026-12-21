// Admin → Requests → one target: the shared form of packages/account-ui (options from the service, libraries, path
// map, webhook, on/off, remove).
import { RequestTargetEdit } from "@catodi/account-ui";
import { router, useLocalSearchParams } from "expo-router";
import { AdminPage } from "../../../../../src/admin-ui";
import { t } from "../../../../../src/i18n";
import { backOr } from "../../../../../src/ui";

export default function TargetPage() {
  const { tg } = useLocalSearchParams<{ tg: string }>();
  return (
    <AdminPage title={t("targetsTitle")}>
      <RequestTargetEdit id={tg} open={(to) => router.push(to as never)} back={backOr("/admin/requests")} />
    </AdminPage>
  );
}
