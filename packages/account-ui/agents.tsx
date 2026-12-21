// Agent tokens (auth spec §13), the same in both apps: Settings makes one (name, scopes capped by role, expiry) and
// shows it once; the lists revoke them. Admins see everyone's under Admin → Agents.
import { allowedScopes, expiryChoices, expiryFor, risky, type Scope } from "@catodi/account";
import { Button, Check, Choice, Field, mono, Notice, Row, Section, type } from "@catodi/ui-core";
import { useState } from "react";
import { Text } from "react-native";
import { CopyButton } from "./approve.tsx";
import { config, scopeLabel } from "./config.ts";
import { useAction, useLoad, useStepUp } from "./hooks.tsx";
import { t, when } from "./i18n.ts";
import { account, type Me, serverBase } from "./server.ts";

/** How an OAuth client is named everywhere (auth spec §19): verified by its host, or plainly unverified. */
export const clientName = (c: { name: string; verifiedHost: string | null }) =>
  c.verifiedHost
    ? t("consentVerified", { name: c.name, host: c.verifiedHost })
    : t("consentUnverified", { name: c.name });

/** What an assistant's MCP config needs (VAPP-22): this server's `/mcp` and the token as a Bearer header. */
export const mcpSetup = (base: string, product: string, token: string) =>
  JSON.stringify(
    {
      mcpServers: {
        [product]: { type: "http", url: `${base}/mcp`, headers: { Authorization: `Bearer ${token}` } },
      },
    },
    null,
    2,
  );

export function NewAgent({ me, onMade }: { me: Me; onMade: () => void }) {
  const allowed = allowedScopes(me);
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<Set<Scope>>(new Set(["read"]));
  const [days, setDays] = useState<30 | 90 | 365>(90);
  const [token, setToken] = useState<string | null>(null);
  const act = useStepUp();

  const make = () =>
    act.run(async (totpCode) => {
      const made = await account.agents.create({ name, scopes, days, totpCode });
      setToken(made.token);
      setName("");
      onMade();
    });

  if (token)
    return (
      <Section title={t("agentMade")}>
        <Notice text={t("agentTokenOnce")} />
        <Text selectable style={type.body} testID="agent-token">
          {token}
        </Text>
        <CopyButton text={token} label={t("agentCopyToken")} done={t("copied")} />
        <Notice text={t("agentMcpSetup", { url: `${serverBase()}/mcp` })} />
        <Text selectable style={[type.body, { fontFamily: mono }]} testID="agent-setup">
          {mcpSetup(serverBase(), config().product, token)}
        </Text>
        <CopyButton
          text={mcpSetup(serverBase(), config().product, token)}
          label={t("agentCopySetup")}
          done={t("copied")}
        />
        <Button label={t("done")} onPress={() => setToken(null)} primary />
      </Section>
    );
  return (
    <Section title={t("agentNew")}>
      <Field label={t("agentName")} hint={t("agentNameHint")} value={name} onChangeText={setName} />
      {allowed.map((s) => (
        <Check
          key={s}
          label={t(scopeLabel(s))}
          danger={risky(s)}
          checked={scopes.has(s)}
          onChange={(on) => {
            const next = new Set(scopes);
            if (on) next.add(s);
            else next.delete(s);
            setScopes(next);
          }}
        />
      ))}
      <Choice
        label={t("agentExpiry")}
        options={expiryChoices(scopes).map((d) => ({
          value: d,
          label: t("days", { n: d }),
        }))}
        value={expiryFor(scopes, days)}
        onChange={setDays}
      />
      <Button
        label={t("agentMake")}
        onPress={make}
        primary
        disabled={act.busy || act.asking || !name.trim() || scopes.size === 0}
      />
      {act.field}
      <Notice text={act.error} danger />
    </Section>
  );
}

export function AgentList({ all, reloadKey }: { all: boolean; reloadKey?: number }) {
  const list = useLoad(() => account.agents.list(all), [all, reloadKey]);
  const act = useAction();
  const revoke = (ag: string) =>
    act.run(async () => {
      await account.agents.revoke(ag);
      list.reload();
    });
  const items = list.data?.items ?? [];
  return (
    <Section title={t("agentsList")}>
      {list.data && items.length === 0 ? <Notice text={t("agentsNone")} /> : null}
      {items.map((a) => (
        <Row
          key={a.id}
          title={a.name}
          detail={[
            ...(a.client ? [t("agentVia", { name: clientName(a.client) })] : []),
            a.scopes.map((s) => t(scopeLabel(s))).join(", "),
            t("agentExpires", { when: when(a.expiresAt) }),
            a.lastUsedAt ? t("agentLastUsed", { when: when(a.lastUsedAt) }) : t("agentNeverUsed"),
          ].join(" · ")}
          end={<Button label={t("revoke")} onPress={() => revoke(a.id)} danger />}
        />
      ))}
      <Notice text={act.error ?? list.error ?? null} danger />
    </Section>
  );
}
