// Admin → Requests → add a target: the shared form of packages/account-ui; then the key page.
import { RequestTargetEdit } from "@catodi/account-ui";
import { router } from "expo-router";
import { AdminSubPage } from "../../../../src/admin-page";
import { t } from "../../../../src/i18n";
import { backOr } from "../../../../src/shell";

export default function NewTarget() {
  return (
    <AdminSubPage title={t("targetNew")} back="/admin/requests">
      <RequestTargetEdit id={null} open={(to) => router.replace(to as never)} back={backOr("/admin/requests")} />
    </AdminSubPage>
  );
}
