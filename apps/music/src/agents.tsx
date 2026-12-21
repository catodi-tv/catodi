// Settings → AI agents (boards DeskSettings, PhoneSettings): the person's own agent tokens, with the same form and
// list as the Catodi app (packages/account-ui): how each was made, what it may do, when it expires and when it was
// last used, a button to revoke it, and a new one made here (name, scopes capped by role, expiry; shown once).
import { AgentList, NewAgent } from "@catodi/account-ui";
import { color, radius, space, type } from "@catodi/ui-core";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { t } from "./i18n.ts";
import { useSession } from "./session.tsx";

export function Agents() {
  const { me } = useSession();
  const [made, setMade] = useState(0);
  return (
    <View style={styles.group}>
      <Text role="heading" aria-level={2} style={[type.overline, { color: color.dust }]}>
        {t("musicAgentsTitle")}
      </Text>
      <Text style={type.meta}>{t("musicAgentsIntro")}</Text>
      {me ? <NewAgent me={me} onMade={() => setMade((n) => n + 1)} /> : null}
      <AgentList all={false} reloadKey={made} />
    </View>
  );
}

const styles = StyleSheet.create({
  group: { gap: space[3], padding: space[4], borderRadius: radius.md, backgroundColor: color.ink2, maxWidth: 640 },
});
