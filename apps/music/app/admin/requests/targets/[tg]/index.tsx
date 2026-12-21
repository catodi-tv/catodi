// Admin → Requests → one target: the shared form of packages/account-ui.
import { RequestTargetEdit } from "@catodi/account-ui";
import { router, useLocalSearchParams } from "expo-router";
import { AdminSubPage } from "../../../../../src/admin-page";
import { t } from "../../../../../src/i18n";
import { backOr } from "../../../../../src/shell";

export default function TargetPage() {
  const { tg } = useLocalSearchParams<{ tg: string }>();
  return (
    <AdminSubPage title={t("targetsTitle")} back="/admin/requests">
      <RequestTargetEdit id={tg} open={(to) => router.push(to as never)} back={backOr("/admin/requests")} />
    </AdminSubPage>
  );
}
