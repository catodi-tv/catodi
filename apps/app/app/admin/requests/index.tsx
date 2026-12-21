// Admin → Requests: the request targets (core/requests spec §3), the shared screen of packages/account-ui: each with
// its health, key and active requests, the way to add, change, test and key one by hand.
import { RequestTargets } from "@catodi/account-ui";
import { router } from "expo-router";
import { AdminPage } from "../../../src/admin-ui";
import { t } from "../../../src/i18n";

export default function RequestTargetsPage() {
  return (
    <AdminPage title={t("adminRequests")}>
      <RequestTargets open={(to) => router.push(to as never)} />
    </AdminPage>
  );
}
