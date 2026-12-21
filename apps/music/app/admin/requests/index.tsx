// Admin → Requests: the request targets (request services), the shared screen of packages/account-ui (the same as Catodi's).
import { RequestTargets } from "@catodi/account-ui";
import { router } from "expo-router";
import { AdminSubPage } from "../../../src/admin-page";
import { t } from "../../../src/i18n";

export default function RequestTargetsPage() {
  return (
    <AdminSubPage title={t("adminRequests")} back="/admin">
      <RequestTargets open={(to) => router.push(to as never)} />
    </AdminSubPage>
  );
}
