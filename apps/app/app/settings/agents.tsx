// The consent page (Settings → Agents): make an agent token for an AI assistant, and see or revoke your own.
import { Notice } from "@catodi/ui-core";
import { useState } from "react";
import { SidePage } from "../../src/admin-ui";
import { AgentList, NewAgent } from "../../src/agents";
import { t } from "../../src/i18n";
import { useSession } from "../../src/session";

export default function Agents() {
  const { me } = useSession();
  const [made, setMade] = useState(0);
  if (!me) return null;
  return (
    <SidePage kind="settings" title={t("agentsTitle")}>
      <Notice text={t("agentsIntro")} />
      <NewAgent me={me} onMade={() => setMade((n) => n + 1)} />
      <AgentList all={false} reloadKey={made} />
    </SidePage>
  );
}
