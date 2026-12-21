// The approval page (auth spec §13, Tier 2), the same in both apps: an agent asks to do something critical; its owner
// sees the server's summary and the agent's name, then approves (step-up) or denies. A result the agent must not see
// (a recovery or invite link) is shown here once, after Approve. Styled like board ApprovePhone: the request as a card.
import { call } from "@catodi/account";
import type { Schemas } from "@catodi/client";
import { Button, color, Notice, Qr, Section, space, type } from "@catodi/ui-core";
import { useState } from "react";
import { Share, StyleSheet, Text, View } from "react-native";
import { config } from "./config.ts";
import { copyText } from "./copy.ts";
import { useLoad, useStepUp } from "./hooks.tsx";
import { t, when } from "./i18n.ts";
import { Frame, H1, Panel } from "./look.tsx";
import { api, isWeb } from "./server.ts";

/**
 * A link shown once (an invite or recovery link an agent must not see): the text, a copy button (web: the clipboard;
 * a phone: the share sheet, which copies too) and its QR.
 */
export function OnceLink({ url, title }: { url: string; title: string }) {
  return (
    <Section title={title}>
      <Notice text={t("linkOnce")} />
      <Text selectable style={type.body} testID="once-link">
        {url}
      </Text>
      <CopyButton text={url} label={t("targetCopy")} done={t("linkCopied")} />
      <Qr value={url} size={240} label={t("qrLabel")} />
    </Section>
  );
}

/**
 * Copies `text` (web: the clipboard; a phone: the share sheet, which copies too); `done` once it is on the web
 * clipboard, a line saying to copy by hand when the browser refused.
 */
export function CopyButton({ text, label, done }: { text: string; label: string; done: string }) {
  const [copied, setCopied] = useState<boolean | null>(null);
  const copy = () => {
    if (isWeb) void copyText(text).then(setCopied);
    else void Share.share({ message: text }).catch(() => {});
  };
  return (
    <>
      <Button label={copied ? done : label} icon="copy" variant="outline" onPress={copy} />
      <Notice text={copied === false ? t("copyFailed") : null} danger />
    </>
  );
}

export function Approve({ ap }: { ap: string }) {
  const load = useLoad(() => call(api().GET("/api/v1/approvals/{ap}", { params: { path: { ap } } })), [ap]);
  const [decided, setDecided] = useState<Schemas["Approval"] | null>(null);
  const act = useStepUp();
  const a = decided ?? load.data;

  const decide = (approve: boolean) =>
    act.run(async (totpCode) => {
      const path = { params: { path: { ap } } };
      setDecided(
        approve
          ? await call(api().POST("/api/v1/approvals/{ap}/approve", { ...path, body: { totpCode } }))
          : await call(api().POST("/api/v1/approvals/{ap}/deny", path)),
      );
    });

  const url = (a?.result as { url?: unknown } | undefined)?.url;
  return (
    <Frame width={560}>
      <View style={styles.head}>
        <Button label={t("back")} icon="back" iconOnly variant="ghost" onPress={() => config().go("/")} />
        <H1 text={t("approvalTitle")} style={styles.title} />
      </View>
      {a ? (
        <Panel gap={space[4]}>
          <Text style={[type.caption, { color: color.sand }]}>{t("approvalAgent", { agent: a.agentName })}</Text>
          <Text style={type.label}>{a.summary}</Text>
          {a.state === "pending" ? (
            <>
              <Notice text={t("approvalExpires", { when: when(a.expiresAt) })} />
              <View style={styles.buttons}>
                <Button label={t("approve")} onPress={() => decide(true)} primary large autoFocus disabled={act.busy} />
                <Button label={t("deny")} onPress={() => decide(false)} variant="filled" large disabled={act.busy} />
              </View>
              {act.field}
            </>
          ) : (
            <Notice
              text={t(
                a.state === "approved" || a.state === "used"
                  ? "approvalApproved"
                  : a.state === "denied"
                    ? "approvalDenied"
                    : "approvalExpired",
              )}
            />
          )}
          {typeof url === "string" ? <OnceLink url={url} title={t("approvalResult")} /> : null}
        </Panel>
      ) : null}
      <Notice text={act.error ?? load.error ?? null} danger />
    </Frame>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: "row", alignItems: "center", gap: space[2] },
  title: { ...type.t3, flex: 1 },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
});
