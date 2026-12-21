// Admin → Agents: everyone's agent tokens, revocable.

import { AdminPage } from "../../src/admin-ui";
import { AgentList } from "../../src/agents";
import { t } from "../../src/i18n";

export default function AdminAgents() {
  return (
    <AdminPage title={t("adminAgents")}>
      <AgentList all />
    </AdminPage>
  );
}
