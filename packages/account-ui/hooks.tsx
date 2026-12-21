// The hooks every account screen uses, the same in both apps: load data, run an action with a busy flag and a
// translated error, "Confirm it's you", and the one-time value of a link's fragment.
import { attempt, call, errorKey, fragment, jobLine, type Need } from "@catodi/account";
import { Button, Field, Notice } from "@catodi/ui-core";
import { createContext, type DependencyList, useCallback, useContext, useEffect, useRef, useState } from "react";
import { useEvents } from "./events.ts";
import { lang, t } from "./i18n.ts";
import { api, isWeb } from "./server.ts";
import { useSession } from "./session.tsx";

/**
 * Whether the page around a screen has finished sliding in (the video app's PageFrame provides it; true elsewhere).
 * A page's first data landing mid-slide swapped its skeleton for the whole page (rows, posters decoding) while the
 * native slide ran: the stutter on a page's first visit (round 3, 30 Nov).
 */
export const Landed = createContext(true);

/**
 * `data` once the page has landed: data already there at the first render (a cached query) shows at once, data that
 * arrives while the page still slides in waits for the end of the slide, so the skeleton stays until then.
 */
export function useHeld<T>(data: T): T | undefined {
  const landed = useContext(Landed);
  const early = useRef(data !== undefined);
  return landed || early.current ? data : undefined;
}

/** Loads on mount and when `deps` change; `loading` while a load runs (a Retry button waits on it). */
export function useLoad<T>(load: () => Promise<T>, deps: DependencyList) {
  // `error` is translated; `failure` is the error itself (a Retry that tries again on its own reads its code).
  const [state, setState] = useState<{ data?: T; error?: string; failure?: unknown; loading?: boolean }>({
    loading: true,
  });
  const latest = useRef(load);
  latest.current = load;
  // A failed reload keeps what was shown (with the error beside it): never a flash to an empty page.
  const reload = useCallback(() => {
    setState((s) => ({ ...s, loading: true }));
    latest.current().then(
      (data) => setState({ data }),
      (e) => setState((s) => ({ data: s.data, error: t(errorKey(e)), failure: e })),
    );
  }, []);
  const setData = useCallback((data: T) => setState({ data }), []);
  const key = deps.map(String).join("\u0000");
  // biome-ignore lint/correctness/useExhaustiveDependencies: loads again when the caller's dependencies change
  useEffect(reload, [reload, key]);
  return { ...state, data: useHeld(state.data), setData, reload };
}

export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(t(errorKey(e)));
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, setError, run };
}

/**
 * "Back up now" (Admin → Backups): `start` queues it, `reload` reads the list again when its job ended. `note` says it
 * runs, then why it failed (`failed`); nothing once the list shows it.
 */
export function useBackupNow(reload: () => void) {
  const job = useRef<string | null>(null);
  const [state, setState] = useState<{ note: string | null; failed: boolean }>({ note: null, failed: false });
  useEvents(["job.finished"], (e) => {
    if (e.subject !== job.current) return;
    const end = e.data as { state: string; error?: string };
    const failed = end.state === "failed";
    const row = { ...end, error: end.error ?? null, progress: null, startedAt: null };
    setState({ note: failed ? jobLine(row, Date.now(), lang()) : null, failed });
    reload();
  });
  const start = async () => {
    job.current = (await call(api().POST("/api/v1/backups"))).jobId;
    setState({ note: t("backupStarted"), failed: false });
    // One that ended before its ID was here is in the list already.
    reload();
  };
  return { ...state, start };
}

/** The sign-in form over a page (link step-up need "sign-in"): done once the server confirmed it, or cancelled. */
export type Again = { onDone: () => void; onCancel: () => void };

type Action = (code?: string, need?: Need) => Promise<unknown>;

/**
 * "Confirm it's you" (auth spec §7, §13, §17, §18): an action runs once without a code; when the server asks for the
 * authenticator code (a step-up on a session older than 10 minutes, or the second factor for admin agent scopes), a
 * code field appears and the same action runs again with it. Linking or unlinking a sign-in may ask for the sign-in
 * form instead: `again` is set, the screen opens SignIn's form over the page with it, and once that confirmed it's
 * them the same action runs again; cancelled, nothing happened and they are still signed in. No password field of
 * its own (rule 3).
 */
export function useStepUp() {
  const { me } = useSession();
  const act = useAction();
  const [pending, setPending] = useState<{ action: Action; need: "totp" | "sign-in" } | null>(null);
  const [code, setCode] = useState("");

  const run = (action: Action) =>
    act.run(async () => {
      const need = await attempt(action, !!me?.totp?.on);
      if (need === "done") return setPending(null);
      setCode("");
      setPending({ action, need });
    });
  const confirm = () =>
    act.run(async () => {
      if (!pending) return;
      // The form over the page closes once it confirmed; a wrong code keeps the code field.
      if (pending.need === "sign-in") setPending(null);
      await pending.action(code, pending.need);
      setPending(null);
    });
  const again: Again | null =
    pending?.need === "sign-in" ? { onDone: confirm, onCancel: () => setPending(null) } : null;

  const field =
    pending?.need === "totp" ? (
      <>
        <Notice text={t("stepUpAsk")} />
        <Field
          label={t("totpCode")}
          value={code}
          onChangeText={(v) => setCode(v.replace(/\D/g, "").slice(0, 6))}
          inputMode="numeric"
          autoComplete="one-time-code"
          autoFocus
          onSubmitEditing={confirm}
        />
        <Button label={t("continue")} onPress={confirm} primary disabled={act.busy || code.length !== 6} />
      </>
    ) : null;
  return { ...act, run, field, again, asking: !!pending };
}

const taken = new Map<string, string>();
/**
 * A one-time value from the page's URL fragment (web) or route parameter (native), read once. On the web the
 * fragment is then cleared, so a token does not stay in the address bar or the history.
 */
export function takeFragment(key: string, param: string | string[] | undefined): string {
  if (typeof param === "string" && param) return param;
  if (!isWeb || typeof location === "undefined") return "";
  const value = fragment(location.hash, key) || (taken.get(location.pathname + key) ?? "");
  if (value) {
    taken.set(location.pathname + key, value);
    // After the router has written its first URL, or it puts the fragment back.
    setTimeout(() => history.replaceState(history.state, "", location.pathname + location.search), 0);
  }
  return value;
}
