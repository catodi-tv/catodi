// Who is signed in, for every screen of both apps: the server's sign-in methods and Me, loaded once and after every
// sign-in.
import { ApiError, call } from "@catodi/account";
import type { Schemas } from "@catodi/client";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useState } from "react";
import { config } from "./config.ts";
import {
  account,
  api,
  forgetSignIn,
  isWeb,
  keepSignIn,
  loadSaved,
  type Me,
  onSessionLost,
  type SignedIn,
  serverBase,
} from "./server.ts";

export type Methods = Schemas["SignInMethods"];
/** `no-server`: a native app that has not found its server yet. `offline`: the server did not answer. */
export type Status = "loading" | "no-server" | "offline" | "ready";

export type Session = {
  status: Status;
  methods: Methods | null;
  me: Me | null;
  /** True after a sign-in of a person with several profiles, until the picker ran (Catodi only). */
  pick: boolean;
  picked: () => void;
  refresh: () => Promise<void>;
  signedIn: (s: SignedIn) => Promise<void>;
  signOut: () => Promise<void>;
};

export const OFFLINE_RETRY_MS = 10_000;

const Ctx = createContext<Session | null>(null);
export const useSession = () => useContext(Ctx) as Session;

/** The web skips the quiet proxy sign-in after someone signed out on this browser (auth spec §5). */
const signedOutKey = () => `${config().product}.signedOut`;
export const signedOutHere = () => isWeb && globalThis.localStorage?.getItem(signedOutKey()) === "1";

export function SessionProvider({ children }: { children: ReactNode }) {
  const [pick, setPick] = useState(false);
  const [state, setState] = useState<Pick<Session, "status" | "methods" | "me">>({
    status: "loading",
    methods: null,
    me: null,
  });

  const refresh = useCallback(async () => {
    await loadSaved();
    if (!serverBase()) return setState({ status: "no-server", methods: null, me: null });
    try {
      const methods = await call(api().GET("/api/v1/auth/methods"));
      const me = await call(api().GET("/api/v1/me")).catch((e) => {
        if (e instanceof ApiError && e.status === 401) return null;
        throw e;
      });
      setState({ status: "ready", methods, me });
    } catch {
      setState((s) => ({ ...s, status: "offline" }));
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // Server unreachable: look again on its own, every 10 s and at once when the browser is back online, so the
  // "Cannot reach your server" page goes away by itself when the server or the network returns.
  const offline = state.status === "offline";
  useEffect(() => {
    if (!offline) return;
    const timer = setInterval(refresh, OFFLINE_RETRY_MS);
    const online = () => void refresh();
    globalThis.addEventListener?.("online", online);
    return () => {
      clearInterval(timer);
      globalThis.removeEventListener?.("online", online);
    };
  }, [offline, refresh]);

  // The server no longer knows this session (revoked elsewhere): forget it, so the shell sends to sign-in.
  const signedInNow = !!state.me;
  useEffect(() => {
    onSessionLost(() => {
      if (!signedInNow) return;
      forgetSignIn().then(refresh, refresh);
    });
    return () => onSessionLost(() => {});
  }, [signedInNow, refresh]);

  const signedIn = useCallback(
    async (s: SignedIn) => {
      await keepSignIn(s);
      if (isWeb) globalThis.localStorage?.removeItem(signedOutKey());
      if (config().profiles) {
        const profiles = await call(api().GET("/api/v1/profiles")).catch(() => ({ items: [] }));
        setPick(profiles.items.length > 1);
      }
      await refresh();
    },
    [refresh],
  );

  const signOut = useCallback(async () => {
    await account.signIn.signOut().catch(() => {});
    await forgetSignIn();
    if (isWeb) globalThis.localStorage?.setItem(signedOutKey(), "1");
    // Out at once: without the server `refresh` keeps who was in, and the apps would go on as that person.
    setState((s) => ({ ...s, me: null }));
    await refresh();
  }, [refresh]);

  const picked = useCallback(() => setPick(false), []);
  return <Ctx.Provider value={{ ...state, pick, picked, refresh, signedIn, signOut }}>{children}</Ctx.Provider>;
}
