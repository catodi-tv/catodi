// The OAuth consent page (auth spec §19), the same in both apps: a remote MCP client (claude.ai, an unverified app) asks to act as the
// signed-in person. Shows who asks, where the browser goes back to (the host in bold), and one box per right the
// person's role allows; admin rights start unticked and red. Not signed in: the sign-in screen first, then back here.
import {
  ApiError,
  consentAnswered,
  consentAnsweredLately,
  consentDone,
  consentGone,
  risky,
  type Scope,
  takeConsent,
} from "@catodi/account";
import type { Schemas } from "@catodi/client";
import { Button, Check, Field, Notice, Page, type } from "@catodi/ui-core";
import { useEffect, useState } from "react";
import { Text } from "react-native";
import { clientName } from "./agents.tsx";
import { scopeLabel } from "./config.ts";
import { useLoad, useStepUp } from "./hooks.tsx";
import { t, when } from "./i18n.ts";
import { account } from "./server.ts";
import { useSession } from "./session.tsx";
import { SignInScreen } from "./sign-in.tsx";

export function ConsentPage() {
  const { me } = useSession();
  // Keep the consent before sign-in: the proxy and OIDC buttons leave the page and come back on `/`, where the guard
  // returns a waiting consent here (review of 26 Nov).
  useState(() => takeConsent(typeof location === "undefined" ? "" : location.hash));
  return me ? <Consent /> : <SignInScreen />;
}

function Consent() {
  const [cs] = useState(() => takeConsent(typeof location === "undefined" ? "" : location.hash));
  // Answered here a moment ago (a reload, or Back from the client): say so, not "expired".
  const [answered, setAnswered] = useState(() => !cs && consentAnsweredLately());
  // Back from the client restores this page from the browser's cache, still saying "going back": say done instead.
  useEffect(() => {
    if (typeof addEventListener === "undefined") return;
    const shown = (e: Event) => {
      if ((e as PageTransitionEvent).persisted && consentAnsweredLately()) setAnswered(true);
    };
    addEventListener("pageshow", shown);
    return () => removeEventListener("pageshow", shown);
  }, []);
  const load = useLoad(
    // Gone (expired, answered elsewhere, a restart): this tab forgets it, so `/` no longer leads back here. A network
    // error, a 5xx or a 401 keeps it: the request may still be waiting.
    () =>
      cs
        ? account.consent.get(cs).catch((e) => {
            if (consentGone(e)) consentDone();
            throw e;
          })
        : Promise.reject(new ApiError("oauth.consent-not-found", 404)),
    [cs],
  );
  const c = load.data;
  const [ticked, setTicked] = useState<Set<Scope> | null>(null);
  const [name, setName] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const act = useStepUp();
  const boxes = ticked ?? new Set((c?.scopes ?? []).filter((s) => s.ticked).map((s) => s.scope));
  const label = name ?? c?.client.name ?? "";

  const go = (redirectUrl: string) => {
    consentAnswered();
    setLeaving(true);
    location.assign(redirectUrl);
  };
  const approve = () =>
    act.run(async (totpCode) => {
      const body = { scopes: [...boxes], name: label.trim(), totpCode };
      go((await account.consent.approve(cs ?? "", body)).redirectUrl);
    });
  const deny = () => act.run(async () => go((await account.consent.deny(cs ?? "")).redirectUrl));

  const needsTotp = [...boxes].some(risky) && c?.secondFactor === "unavailable";
  return (
    <Page title={t("consentTitle")} alone>
      {c && !answered ? (
        <>
          <Text style={[type.section]}>{clientName(c.client)}</Text>
          <Notice text={t("consentAs", { person: c.person })} />
          <Text style={type.body}>
            {t("consentBack")} <Text style={{ fontWeight: "700" }}>{c.client.redirectHost}</Text>
          </Text>
          {leaving ? (
            <Notice text={t("consentDone")} />
          ) : (
            <>
              {c.scopes.length ? <Notice text={t("consentRights")} /> : <Notice text={t("consentNone")} danger />}
              {c.scopes.map((s: Schemas["Consent"]["scopes"][number]) => (
                <Check
                  key={s.scope}
                  label={t(scopeLabel(s.scope))}
                  danger={risky(s.scope)}
                  checked={boxes.has(s.scope)}
                  onChange={(on) => {
                    const next = new Set(boxes);
                    if (on) next.add(s.scope);
                    else next.delete(s.scope);
                    setTicked(next);
                  }}
                />
              ))}
              {c.scopes.length ? (
                <Field label={t("agentName")} hint={t("agentNameHint")} value={label} onChangeText={setName} />
              ) : null}
              {needsTotp ? <Notice text={t("consentTotpUnavailable")} danger /> : null}
              <Notice text={t("approvalExpires", { when: when(c.expiresAt) })} />
              {c.scopes.length ? (
                <Button
                  label={t("consentAllow")}
                  onPress={approve}
                  primary
                  disabled={act.busy || act.asking || boxes.size === 0 || !label.trim() || needsTotp}
                />
              ) : null}
              <Button label={t("deny")} onPress={deny} danger disabled={act.busy} />
              {act.field}
            </>
          )}
        </>
      ) : null}
      {/* What happened and where to start again, nothing to press: the app the person came from starts it again. */}
      {answered ? <Notice text={t("consentClosed")} /> : load.error ? <Notice text={load.error} /> : null}
      <Notice text={act.error ?? null} danger />
    </Page>
  );
}
