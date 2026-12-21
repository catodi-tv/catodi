// Admin → Requests → add a target: the shared form of packages/account-ui; then the key page.
import { RequestTargetEdit } from "@catodi/account-ui";
import { router } from "expo-router";
import { AdminPage } from "../../../../src/admin-ui";
import { t } from "../../../../src/i18n";
import { backOr } from "../../../../src/ui";

export default function NewTarget() {
  return (
    <AdminPage title={t("targetNew")}>
      <RequestTargetEdit id={null} open={(to) => router.replace(to as never)} back={backOr("/admin/requests")} />
    </AdminPage>
  );
}
