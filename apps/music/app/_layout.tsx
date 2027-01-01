// The root: theme (index.ts), fonts, session, query cache, player and the shell. Signed out, every page sends to
// /sign-in; a native app without a server to /connect.
import { retryOnce } from "@catodi/account";
import { config, configureAccount } from "@catodi/account-ui/config";
import { Button, color, Empty, Screen, space, useDropSplash, useLastPage, useUiFonts } from "@catodi/ui-core";
import { QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import { router, Stack, useGlobalSearchParams, usePathname } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { type RefObject, useEffect, useRef, useState } from "react";
import { Platform, StyleSheet, useWindowDimensions, View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import "../src/api";
import { MusicBrand } from "../src/brand";
import { layoutFor, retryWhileDown } from "../src/home";
import { t, useLanguage } from "../src/i18n";
import { consentWaiting, keepReturn, returnDone, returnWaiting } from "../src/links";
import { flushOutbox, scopeOf } from "../src/outbox";
import { outboxStore } from "../src/outbox-store";
import { PlayerProvider } from "../src/player";
import { nextTurn, OPEN, playingScreen, type Turn, where } from "../src/route";
import { SessionProvider, useSession } from "../src/session";
import { PageFrame, Shell, stackOptions } from "../src/shell";
import { theme } from "../src/theme-boot";

// The shared account screens show Music's own logo row (src/api.ts configured the rest).
configureAccount({ ...config(), Brand: MusicBrand });

/**
 * Whether someone is signed in: until then every query waits (a signed-out load fired the library's reads only to get
 * 401s, APP-56). Guard opens it and refetches what waited; a query's own `enabled` still decides for it.
 */
let signedIn = false;

// AND-12: Android reopens the last page after it ended the app in the background (ui-core last-page.ts), kept in the
// documents folder like the outbox.
const lastPages =
  Platform.OS === "android"
    ? {
        get: async (k: string) => outboxStore.getItem(k),
        set: async (k: string, v: string) => outboxStore.setItem(k, v),
      }
    : null;
const reopen = (to: string) => router.push(to as never);

const newClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 60_000,
        retry: retryOnce,
        refetchInterval: retryWhileDown,
        enabled: () => signedIn,
        // Without a network a request fails at once, as on a phone: the browser's "offline" only paused it, so the
        // page kept its placeholders and never said why. Back online everything stale loads again.
        networkMode: "always",
        refetchOnReconnect: true,
      },
      mutations: { networkMode: "always" },
    },
  });

export default function RootLayout() {
  const fonts = useUiFonts();
  // Native text measured in the system font stays clipped once the real font arrives (the video app's W12.5 finding):
  // the first frame waits for the files, an empty ink screen, a moment. Below the hooks, so their order never changes.
  if (!fonts) return <View style={{ flex: 1, backgroundColor: color.ink0 }} />;
  return (
    <SafeAreaProvider>
      <StatusBar style={theme === "paper" ? "dark" : "light"} />
      <SessionProvider>
        <PerPerson />
      </SessionProvider>
    </SafeAreaProvider>
  );
}

/** The player and the query cache start afresh for the next person or profile (`nextTurn`): nothing of the last one stays. */
function PerPerson() {
  const owner = scopeOf(useSession().me);
  const [held, setHeld] = useState<Turn>({ owner, turn: 0 });
  const next = nextTurn(held, owner);
  if (next !== held) setHeld(next);
  // Read by the leaving player's cleanup: gone with its person, or only with the app's screens.
  const turn = useRef(0);
  turn.current = next.turn;
  return <ForOne key={next.turn} turn={turn} />;
}

function ForOne({ turn }: { turn: RefObject<number> }) {
  const [client] = useState(newClient);
  return (
    <QueryClientProvider client={client}>
      <PlayerProvider turn={turn}>
        <Guard first={turn.current === 0} />
      </PlayerProvider>
    </QueryClientProvider>
  );
}

/** `first`: nobody was signed in before this person since the app started, so the kept last page is theirs. */
function Guard({ first }: { first: boolean }) {
  const session = useSession();
  const path = usePathname();
  const { code } = useGlobalSearchParams<{ code?: string }>();
  // What follows the path: the query and fragment on the web; native has neither, only the router's code (a scanned
  // /approve-tv?code= link), which must survive the sign-in.
  const rest = globalThis.location
    ? globalThis.location.search + globalThis.location.hash
    : typeof code === "string"
      ? `?code=${encodeURIComponent(code)}`
      : "";
  const { width } = useWindowDimensions();
  // The side nav or rail carries the splash's brand; on a phone the page's own header does (PageFrame).
  useDropSplash(layoutFor(width) !== "phone");
  const lang = useLanguage(session.me?.person.language ?? null);
  const qc = useQueryClient();
  const known = session.status === "ready" && !!session.me;
  if (!session.me) signedIn = false;
  useEffect(() => {
    signedIn = known;
    if (known) qc.invalidateQueries();
  }, [known, qc]);
  const target = where(
    session.status,
    !!session.me,
    path,
    !!session.methods?.setupNeeded,
    consentWaiting(),
    returnWaiting(),
  );
  // What was done offline goes out when the person is in, the server answers again, and every minute until it is empty.
  // Per profile: a session sends only what was done offline on its own profile (outbox.ts scopeOf).
  const scope = scopeOf(session.me);
  useEffect(() => {
    if (!scope || session.status !== "ready") return;
    const send = () => void flushOutbox(scope);
    send();
    globalThis.addEventListener?.("online", send);
    const timer = setInterval(send, 60_000);
    return () => {
      globalThis.removeEventListener?.("online", send);
      clearInterval(timer);
    };
  }, [scope, session.status]);
  const [pages] = useState(() => (first ? lastPages : lastPages && { ...lastPages, get: async () => null }));
  useLastPage(pages, `${path}${rest}`, known && !target, !path.startsWith("/g/"), reopen);
  useEffect(() => {
    if (target === "/sign-in") keepReturn(path, rest, first);
    if (target && target === returnWaiting()) returnDone();
    if (target) router.replace(target as never);
  }, [target, path, rest, first]);
  // While the session loads, a library page shows its shell and skeleton at once (a first load on a slow line spent
  // a second or more on an empty screen between the splash and the page); sign-in, admin and settings stay covered.
  const loading = session.status === "loading" && (OPEN.includes(path) || /^\/(admin|settings)(\/|$)/.test(path));
  const cover =
    loading || target ? (
      <Screen>{null}</Screen>
    ) : session.status === "offline" ? (
      <Screen>
        <Empty
          level={1}
          dim
          title={t("serverDown")}
          body={t("serverDownBody")}
          action={
            <View style={styles.buttons}>
              <Button label={t("retry")} onPress={session.refresh} variant="outline" autoFocus />
            </View>
          }
        />
      </Screen>
    ) : null;
  return (
    <View style={styles.fill}>
      <Shell>
        {/* Each page sits in its own frame inside the animated screen (src/shell.tsx `PageFrame`). */}
        <Stack
          key={lang}
          screenOptions={stackOptions}
          screenLayout={({ route, navigation, children }) => (
            <PageFrame route={route} navigation={navigation}>
              {children}
            </PageFrame>
          )}
        >
          <Stack.Screen name="playing" options={playingScreen(layoutFor(width) === "phone", Platform.OS === "web")} />
        </Stack>
      </Shell>
      {cover ? <View style={StyleSheet.absoluteFill}>{cover}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: color.ink0 },
  buttons: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: space[3] },
});
