import {
  Button,
  color,
  Empty,
  Screen,
  Stage,
  space,
  ToastShown,
  useDropSplash,
  useLastPage,
  useUiFonts,
} from "@catodi/ui-core";
import { router, Stack, useGlobalSearchParams, usePathname, useRootNavigationState } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { type ComponentRef, useEffect, useRef } from "react";
import { Platform, StyleSheet, TVEventControl, View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { isWeb, setServer } from "../src/api";
import { afterDone, afterWaiting, consentWaiting, rememberAfter } from "../src/consent";
import { device } from "../src/device";
import { DownloadRunner, useMySaved } from "../src/downloads";
import { t, useLanguage } from "../src/i18n";
import { usePickedLanguage } from "../src/library";
import { backHome, barFor } from "../src/nav";
import { QueryProvider } from "../src/query";
import { QuickSearch } from "../src/quick-ui";
import { RemoteListener } from "../src/remote";
import { afterPath, where } from "../src/route";
import { SessionProvider, useSession } from "../src/session";
import { LinkNotice, PageFrame, Shell, stackOptions, Toasts, useShownToast } from "../src/ui";
import { unlockOnPress } from "../src/web-video";

// AND-12: Android reopens the last page after it ended the app in the background (ui-core last-page.ts).
const lastPages = Platform.OS === "android" ? device.kv : null;
const reopen = (to: string) => router.push(to as never);

export default function RootLayout() {
  // The web build keeps its shell for offline use (public/sw.js); a browser without service workers just goes on.
  useEffect(() => {
    if (!isWeb) return;
    void navigator.serviceWorker?.register("/sw.js").catch(() => {});
    unlockOnPress();
  }, []);
  const fonts = useUiFonts();
  // Native text measured in the system font stays clipped once the real font arrives ("Catod", "Hom" in the W12.5
  // emulator tour): the first frame waits for the files, an empty ink screen, a moment.
  if (!fonts) return <View style={{ flex: 1, backgroundColor: color.ink0 }} />;
  // On a TV everything sits on the 1920 x 1080 stage (ui-core `Stage`, APP-10).
  return (
    <Stage>
      <SafeAreaProvider>
        <StatusBar style="light" />
        <SessionProvider>
          <QueryProvider>
            <Guard />
          </QueryProvider>
        </SessionProvider>
      </SafeAreaProvider>
    </Stage>
  );
}

/** Sends each page where it belongs (src/route.ts); covers the screens while loading or offline. */
function Guard() {
  useDropSplash();
  const session = useSession();
  const path = usePathname();
  const params = useGlobalSearchParams();
  const lang = useLanguage(session.me?.person.language ?? null, usePickedLanguage());
  const downloads = useMySaved().some((d) => d.state === "saved");
  // The component gallery (app/gallery.tsx) needs no session; it is only built in development or on request.
  const after = afterWaiting();
  const target = path === "/gallery" ? null : where(session, path, downloads, consentWaiting(), after);
  /** This page with its query (native: the router's params stand in for `location.search`). */
  const here = isWeb ? `${path}${window.location.search}` : afterPath(path, params);
  // Apple TV: the remote's Menu goes back (as Back does on Android TV, through BackHandler and the router) while there
  // is a page to go back to, and to Home from another tab (`backHome`, src/ui.tsx `Shell`); on Home it is tvOS's own
  // Menu, which leaves the app. Without this every Menu press left the app, even from the player. Read on every
  // stack change: a tab switch drops the page it left only once the new one landed, after the path changed.
  const stack = useRootNavigationState();
  // biome-ignore lint/correctness/useExhaustiveDependencies: each stack change changes what canGoBack says
  useEffect(() => {
    if (Platform.OS !== "ios" || !Platform.isTV) return;
    if (router.canGoBack() || backHome(path, false)) TVEventControl.enableTVMenuKey();
    else TVEventControl.disableTVMenuKey();
  }, [path, stack]);
  // The player never comes back by itself (its page under it does), nor a guest's share page.
  useLastPage(lastPages, here, !!session.me && !target, !/^\/(play|g)\//.test(path), reopen);
  useEffect(() => {
    // Signed out on a page that needs a session: remember it (with its query) for after the sign-in.
    if (target === "/sign-in" && !session.me && path !== "/") rememberAfter(here);
    if (after && session.me && after.split("?")[0] === path) afterDone();
    if (target) router.replace(target as never);
  }, [target, path, after, session.me, here]);

  // While the session loads, a library page shows its shell and skeleton at once (a first load on a slow line spent
  // a second or more on an empty screen between the splash and the page); other pages stay covered.
  const loading = session.status === "loading" && !barFor(path, 1024);
  const cover =
    path === "/gallery" ? null : loading || target ? (
      <Screen>{null}</Screen>
    ) : session.status === "offline" && !path.startsWith("/downloads") ? (
      <Screen>
        <Empty
          level={1}
          dim
          title={t("serverDown")}
          body={t("serverDownBody")}
          action={
            <View style={styles.buttons}>
              <Button label={t("retry")} onPress={session.refresh} variant="outline" autoFocus />
              {isWeb ? null : (
                <Button label={t("connectOther")} onPress={() => setServer("").then(session.refresh)} variant="ghost" />
              )}
            </View>
          }
        />
      </Screen>
    ) : null;
  const behind = useRef<ComponentRef<typeof View>>(null);
  useEffect(() => {
    // react-native-web hands the DOM node to the ref; `inert` takes it out of focus and the accessibility tree.
    if (isWeb && behind.current) (behind.current as unknown as { inert: boolean }).inert = !!cover;
  }, [cover]);
  const toast = useShownToast();
  return (
    <ToastShown.Provider value={toast}>
      <View style={styles.fill}>
        {/* The key remounts the screens when the person's language changes, so every `t` reads the new one. */}
        {/* Behind a cover the screens are inert (web) or hidden (native): one main, nothing focusable under it. */}
        <View
          ref={behind}
          style={styles.fill}
          {...(isWeb ? {} : { accessibilityElementsHidden: !!cover })}
          importantForAccessibility={cover ? "no-hide-descendants" : "auto"}
        >
          <Shell>
            {/* Each page sits in its own frame inside the animated screen (src/ui.tsx `PageFrame`). */}
            <Stack
              key={lang}
              screenOptions={stackOptions}
              screenLayout={({ route, navigation, children }) => (
                <PageFrame route={route} navigation={navigation}>
                  {children}
                </PageFrame>
              )}
            />
          </Shell>
        </View>
        <DownloadRunner />
        <RemoteListener />
        <Toasts />
        <LinkNotice />
        <QuickSearch />
        {cover ? <View style={StyleSheet.absoluteFill}>{cover}</View> : null}
      </View>
    </ToastShown.Provider>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  buttons: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: space[3] },
});
