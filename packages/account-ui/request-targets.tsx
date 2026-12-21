// Admin → Requests (core/requests spec §3), the same in both apps: the request targets (each a request service's
// address for a kind and language) with their health and webhook, and the form that adds or changes one by hand:
// name, kind, language, address, the libraries, on/off, the webhook and remove. What the download apps get (quality,
// folders, keys) lives in the service's config file. The token has its own page (RequestTargetSecret, step-up).
// Each app wraps these in its own page frame and hands `open` (its router's push).
import {
  ApiError,
  call,
  defaultLibraries,
  errorKey,
  formOf,
  kindLibraries,
  TARGET_KINDS,
  type Target,
  type TargetForm,
  type TargetKind,
  targetInput,
  targetPatch,
} from "@catodi/account";
import type { Key } from "@catodi/i18n";
import { languages } from "@catodi/i18n";
import { languageName } from "@catodi/lang/streams";
import { Button, Check, Choice, Field, Notice, Row, Section, space, type } from "@catodi/ui-core";
import { type ReactNode, useState } from "react";
import { Share, StyleSheet, Text, View } from "react-native";
import { byProduct, config } from "./config.ts";
import { useAction, useLoad, useStepUp } from "./hooks.tsx";
import { t } from "./i18n.ts";
import { api, isWeb } from "./server.ts";
import { useSession } from "./session.tsx";
import { SignIn } from "./sign-in.tsx";

type Open = (path: string) => void;
const BASE = "/admin/requests/targets";

const KIND: Record<TargetKind, Key> = {
  movie: "requestKindMovie",
  series: "requestKindSeries",
  album: "requestKindAlbum",
  track: "requestKindTrack",
  artist: "requestKindArtist",
};

const healthLine = (x: Target) => {
  const h = x.config?.health;
  return h?.ok == null
    ? t("targetHealthUnknown")
    : h.ok
      ? t("targetHealthOk")
      : t("targetHealthBad", { code: h.code ?? "" }) + (h.message ? `: ${h.message}` : "");
};

/** A refused test shows the service's own words after the translated code (servers/requests spec §2: what to fix). */
const withDetail = (setError: (s: string) => void) => (e: unknown) => {
  if (!(e instanceof ApiError) || !e.detail) throw e;
  setError(`${t(errorKey(e))}: ${e.detail}`);
};

const loadTargets = () => call(api().GET("/api/v1/request-targets"));
const loadLibraries = () => call(api().GET("/api/v1/libraries"));

function Buttons({ children }: { children: ReactNode }) {
  return <View style={styles.buttons}>{children}</View>;
}

/** The targets: each with kind, language, on/off, key, health and its actions; and the way to add one. */
export function RequestTargets({ open }: { open: Open }) {
  const targets = useLoad(loadTargets, []);
  const act = useAction();
  // The last test's answer, shown at its own row (the row's health line reloads with it).
  const [tested, setTested] = useState<{ id: string; text: string; bad: boolean } | null>(null);
  const items = targets.data?.items ?? [];

  const test = (targetId: string) =>
    act.run(async () => {
      setTested(null);
      try {
        const r = await call(api().POST("/api/v1/request-targets/test", { body: { targetId } }));
        const text = t("targetTestOk", { app: r.app, version: r.version }).replace(/ {2,}/g, " ");
        setTested({ id: targetId, text, bad: false });
      } catch (e) {
        if (!(e instanceof ApiError)) throw e;
        const text = e.detail ? `${t(errorKey(e))}: ${e.detail}` : t(errorKey(e));
        setTested({ id: targetId, text, bad: true });
      } finally {
        targets.reload();
      }
    });

  return (
    <>
      <Notice text={t(byProduct("targetsHint", "musicTargetsHint"))} />
      {targets.data && items.length === 0 ? <Notice text={t("targetsNone")} /> : null}
      <Section title={t("targetsTitle")}>
        {items.map((x) => {
          const c = x.config;
          const said = tested?.id === x.id ? tested : null;
          return (
            <View key={x.id} style={styles.group}>
              <Row
                title={x.name}
                detail={[
                  [t(KIND[x.kind]), x.language ? languageName(x.language) : t("targetAnyLanguage"), c?.url]
                    .filter(Boolean)
                    .join(" · "),
                  [
                    x.enabled ? t("targetEnabled") : t("targetDisabled"),
                    c?.hasSecret ? t("targetKeySet") : t("targetKeyMissing"),
                    healthLine(x),
                    c?.active ? t("targetActive", { n: c.active }) : null,
                  ]
                    .filter(Boolean)
                    .join(" · "),
                ].join("\n")}
                end={
                  <Buttons>
                    <Button label={t("targetChange")} onPress={() => open(`${BASE}/${x.id}`)} variant="outline" />
                    <Button
                      label={t("targetSetKey")}
                      onPress={() => open(`${BASE}/${x.id}/secret`)}
                      primary={!c?.hasSecret}
                      variant={c?.hasSecret ? "outline" : "primary"}
                    />
                    <Button
                      label={t("targetTest")}
                      onPress={() => test(x.id)}
                      disabled={act.busy || !c?.hasSecret}
                      variant="outline"
                    />
                  </Buttons>
                }
              />
              {said ? <Notice text={said.text} danger={said.bad} /> : null}
            </View>
          );
        })}
      </Section>
      <Buttons>
        <Button label={t("targetAdd")} icon="plus" onPress={() => open(`${BASE}/new`)} primary />
      </Buttons>
      <Notice text={act.error ?? targets.error ?? null} danger />
      <Text style={type.meta}>{t("targetsMcp")}</Text>
    </>
  );
}

/** Add a target (`id` null) or change one; `back` returns to the list. */
export function RequestTargetEdit({ id, open, back }: { id: string | null; open: Open; back: () => void }) {
  const libraries = useLoad(loadLibraries, []);
  const targets = useLoad(() => (id ? loadTargets() : Promise.resolve(null)), [id]);
  const target = targets.data?.items.find((x) => x.id === id);
  const kinds: readonly TargetKind[] = TARGET_KINDS[config().product];

  const error = libraries.error ?? targets.error;
  if (error) return <Notice text={error} danger />;
  if (id && targets.data && !target) return <Notice text={t("request.target-not-found")} danger />;
  if ((id && !target) || !libraries.data) return null;
  return (
    <TargetFormView
      key={target?.id ?? "new"}
      initial={formOf(kinds[0] as TargetKind, target)}
      kinds={kinds}
      target={target ?? null}
      libraries={libraries.data.items}
      open={open}
      back={back}
      saved={(t) => targets.setData({ items: [t] })}
    />
  );
}

type Lib = { id: string; name: string; language: string | null; paths: string[] };

function TargetFormView({
  initial,
  kinds,
  target,
  libraries,
  open,
  back,
  saved,
}: {
  initial: TargetForm;
  kinds: readonly TargetKind[];
  target: Target | null;
  libraries: Lib[];
  open: Open;
  back: () => void;
  saved: (t: Target) => void;
}) {
  const [f, setF] = useState(initial);
  const [libsTouched, setLibsTouched] = useState(!!target);
  const [answered, setAnswered] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const act = useAction();
  const tester = useAction();
  const fit = kindLibraries(libraries, f.kind);
  const set = (patch: Partial<TargetForm>) => {
    setDone(null);
    setF((x) => ({ ...x, ...patch }));
  };
  // A new target ticks the libraries in its language until the admin ticks some themselves.
  const relang = (language: string | null, kind = f.kind) =>
    set({
      language,
      kind,
      ...(libsTouched ? {} : { libraries: defaultLibraries(kindLibraries(libraries, kind), language) }),
    });

  const c = target?.config;
  const service = c?.service ? `${c.service.name} ${c.service.version}` : null;
  const test = () =>
    tester.run(async () => {
      if (!target) return;
      setAnswered(null);
      const r = await call(api().POST("/api/v1/request-targets/test", { body: { targetId: target.id } })).catch(
        withDetail(tester.setError),
      );
      if (!r) return;
      setAnswered(t("targetTestOk", { app: r.app, version: r.version }).replace(/ {2,}/g, " "));
    });

  const create = () =>
    act.run(async () => {
      const made = await call(api().POST("/api/v1/request-targets", { body: targetInput(f) }));
      open(`${BASE}/${made.id}/secret`);
    });
  const save = () =>
    act.run(async () => {
      if (!target) return;
      const next = await call(
        api().PATCH("/api/v1/request-targets/{tg}", { params: { path: { tg: target.id } }, body: targetPatch(f) }),
      );
      saved(next);
      setF(formOf(next.kind, next));
      setDone(t("targetSaved"));
    });
  const hook = (on: boolean) =>
    act.run(async () => {
      if (!target) return;
      const params = { params: { path: { tg: target.id } } };
      const next = await call(
        on
          ? api().POST("/api/v1/request-targets/{tg}/hook", params)
          : api().DELETE("/api/v1/request-targets/{tg}/hook", params),
      );
      saved(next);
      setDone(on ? t("targetHookConnected") : t("targetSaved"));
    });
  const remove = () =>
    act.run(async () => {
      if (!target) return;
      await call(api().DELETE("/api/v1/request-targets/{tg}", { params: { path: { tg: target.id } } }));
      back();
    });
  const copy = (url: string) => {
    if (isWeb && navigator.clipboard)
      void navigator.clipboard.writeText(url).then(
        () => setDone(t("targetCopied")),
        () => {},
      );
    else void Share.share({ message: url }).catch(() => {});
  };

  const langs = [...new Set([...languages, ...libraries.flatMap((l) => (l.language ? [l.language] : []))])];
  const urlChanged = !!target && f.url.trim() !== c?.url;

  return (
    <>
      <Section title={target ? target.name : t("targetNew")}>
        <Field label={t("targetName")} value={f.name} onChangeText={(name) => set({ name })} maxLength={40} />
        {target ? (
          <Text style={type.meta}>{t(KIND[f.kind])}</Text>
        ) : kinds.length > 1 ? (
          <Choice
            label={t("targetKind")}
            options={kinds.map((k) => ({ value: k, label: t(KIND[k]) }))}
            value={f.kind}
            onChange={(kind) => relang(f.language, kind)}
          />
        ) : null}
        {/* Music has no languages to ask for (core/requests spec §4a). */}
        {f.kind === "movie" || f.kind === "series" ? (
          <Choice
            label={t("targetLanguage")}
            options={[
              { value: null as string | null, label: t("targetLanguageAny") },
              ...langs.map((l) => ({ value: l as string | null, label: languageName(l) })),
            ]}
            value={f.language}
            onChange={(l) => relang(l)}
          />
        ) : null}
        <Field
          label={t("targetUrl")}
          hint={t(byProduct("targetUrlHint", "musicTargetUrlHint"))}
          value={f.url}
          onChangeText={(url) => set({ url })}
          autoCapitalize="none"
          inputMode="url"
          maxLength={512}
        />
        {urlChanged && c?.hasSecret ? <Notice text={t("targetUrlClearsKey")} /> : null}
        {target ? (
          <>
            <Check
              label={t("targetOn")}
              detail={c?.hasSecret ? undefined : t("targetOnNeedsKey")}
              checked={f.enabled}
              onChange={(enabled) => (c?.hasSecret ? set({ enabled }) : undefined)}
            />
            <Text style={type.meta}>
              {[service, c?.hasSecret ? t("targetKeySet") : t("targetKeyMissing"), healthLine(target)]
                .filter(Boolean)
                .join(" · ")}
            </Text>
            <Buttons>
              <Button
                label={t("targetSetKey")}
                onPress={() => open(`${BASE}/${target.id}/secret`)}
                variant={c?.hasSecret ? "outline" : "primary"}
              />
              <Button
                label={t("targetTest")}
                onPress={test}
                disabled={tester.busy || !c?.hasSecret}
                variant="outline"
              />
            </Buttons>
            <Notice text={tester.error ?? answered} danger={!!tester.error} />
          </>
        ) : null}
      </Section>

      <Section title={t("targetLibraries")}>
        <Text style={type.meta}>{t("targetLibrariesHint")}</Text>
        {fit.map((l) => (
          <Check
            key={l.id}
            label={l.name}
            detail={[l.language ? languageName(l.language) : null, ...l.paths].filter(Boolean).join(" · ")}
            checked={f.libraries.includes(l.id)}
            onChange={(on) => {
              setLibsTouched(true);
              set({ libraries: on ? [...f.libraries, l.id] : f.libraries.filter((x) => x !== l.id) });
            }}
          />
        ))}
      </Section>

      {c?.hasSecret ? (
        <Section title={t("targetWebhook")}>
          {c.webhooks ? (
            <>
              <Text style={type.body}>
                {c.hookConnectedAt ? t("targetHookConnected") : t("targetHookNotConnected")}
              </Text>
              <Buttons>
                <Button
                  label={c.hookConnectedAt ? t("targetHookAgain") : t("targetHookConnect")}
                  onPress={() => hook(true)}
                  variant={c.hookConnectedAt ? "outline" : "primary"}
                  disabled={act.busy}
                />
                {c.hookConnectedAt ? (
                  <Button label={t("targetHookDisconnect")} onPress={() => hook(false)} variant="outline" />
                ) : null}
              </Buttons>
              <Text selectable style={type.meta} testID="target-hook">
                {t("targetHook", { url: c.hookUrl })}
              </Text>
              <Text style={type.meta}>{t("targetHookHint")}</Text>
              <Buttons>
                <Button label={t("targetCopy")} icon="copy" onPress={() => copy(c.hookUrl)} variant="outline" />
              </Buttons>
              <Field
                label={t("targetHookBase")}
                hint={t("targetHookBaseHint")}
                value={f.hookBase}
                onChangeText={(hookBase) => set({ hookBase })}
                autoCapitalize="none"
                inputMode="url"
                placeholder="http://catodi:7787"
                maxLength={512}
              />
            </>
          ) : (
            <Text style={type.meta}>{t("targetHookNone")}</Text>
          )}
        </Section>
      ) : null}

      <Notice text={act.error ?? done} danger={!!act.error} />
      <Buttons>
        {target ? (
          <Button label={t("save")} onPress={save} primary disabled={act.busy || !f.name.trim() || !f.url.trim()} />
        ) : (
          <Button
            label={t("targetCreate")}
            onPress={create}
            primary
            disabled={act.busy || !f.name.trim() || !f.url.trim()}
          />
        )}
        <Button label={t("cancel")} onPress={back} variant="outline" />
      </Buttons>
      {target ? (
        asking ? (
          <View style={styles.group}>
            <Notice
              text={
                c?.active
                  ? t("targetRemoveAsk", { name: target.name, n: c.active })
                  : t("targetRemoveAskNone", { name: target.name })
              }
            />
            <Buttons>
              <Button
                label={t("confirmYes")}
                onPress={() => {
                  setAsking(false);
                  remove();
                }}
                danger
                autoFocus
              />
              <Button label={t("cancel")} onPress={() => setAsking(false)} variant="outline" />
            </Buttons>
          </View>
        ) : (
          <Buttons>
            <Button label={t("targetRemove")} onPress={() => setAsking(true)} danger variant="outline" />
          </Buttons>
        )
      ) : null}
    </>
  );
}

/**
 * A target's token page: typed here, never through an agent, behind "Confirm it's you"; stored only once the service
 * answers with it (the pairing). Then back to the target.
 */
export function RequestTargetSecret({ id, open }: { id: string; open: Open }) {
  const { me } = useSession();
  const admin = me?.role === "admin";
  const targets = useLoad(() => (admin ? loadTargets() : Promise.resolve(null)), [admin]);
  const [value, setValue] = useState("");
  const act = useStepUp();
  const target = targets.data?.items.find((x) => x.id === id);

  const store = () =>
    act.run(async (totpCode) => {
      await call(
        api().PUT("/api/v1/request-targets/{tg}/secret", { params: { path: { tg: id } }, body: { value, totpCode } }),
      );
      setValue("");
      open(`${BASE}/${id}`);
    });

  if (!admin) return <Notice text={t("access.forbidden")} danger />;
  if (targets.data && !target) return <Notice text={t("request.target-not-found")} danger />;
  if (!target) return <Notice text={targets.error ?? null} danger />;
  return (
    <>
      <Notice text={t("targetSecretFor", { name: target.name, url: target.config?.url ?? "" })} />
      <Notice text={target.config?.hasSecret ? t("secretIsSet") : t("secretNotSet")} />
      <Field
        label={t("targetKey")}
        value={value}
        onChangeText={setValue}
        secureTextEntry
        autoComplete="off"
        autoCapitalize="none"
        autoFocus
      />
      <Buttons>
        <Button label={t("secretStore")} onPress={store} primary disabled={act.busy || act.asking || !value} />
      </Buttons>
      {act.field}
      {act.again ? <SignIn again={act.again} /> : null}
      <Notice text={act.error} danger />
    </>
  );
}

const styles = StyleSheet.create({
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: space[2], alignItems: "center" },
  group: { gap: space[2] },
});
