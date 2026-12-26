// The card menus (README "Desktop interactions"): what the ⋯ button, a right-click, Shift + F10 and a long press
// offer on a card. `useTitleMenu` is the one set of items on every grid and row: "Auf meine Liste" / "Auf meiner
// Liste", "Hinzufügen zu …" (films; series only into manual collections), "Auf {lang} wünschen" for each language a
// target takes that the title lacks, and "Als gesehen markieren". Its `upNext` is the Continue watching card's: "Zur
// Titelseite" / "Zur Serie" first, the same items for the card's item, and "Aus Weiterschauen entfernen" last. Each
// action says what happened in a toast.
import type { CardMenu, MenuItem } from "@catodi/ui-core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { router } from "expo-router";
import { type ReactNode, useState } from "react";
import { AddTo } from "./addto.tsx";
import { api, call, errorKey } from "./api.ts";
import type { Card } from "./cards.tsx";
import type { NextUp } from "./home.ts";
import { t } from "./i18n.ts";
import { langName } from "./library.ts";
import { Sheet } from "./listparts.tsx";
import { queryClient, useScope } from "./query.tsx";
import { canRequest, subjectOf, wishLangs } from "./requests.ts";
import { useTargets } from "./requests-ui.tsx";
import { useTitleScreen } from "./screens.ts";
import { useSession } from "./session.tsx";
import { markWatched, setOnList } from "./title.ts";
import { toast } from "./toast.ts";
import { playOver } from "./ui.tsx";

/** My list's title refs: one read for every card on the screen (the toggle's label). */
export function useMyList() {
  const scope = useScope();
  const qc = useQueryClient();
  const key = [...scope, "watchlist", "refs"];
  const refs = useQuery({
    queryKey: key,
    // An array, not a Set: the query cache is persisted as JSON.
    queryFn: async () => {
      const lists = await call(api().GET("/api/v1/me/lists"));
      const mine = lists.items.find((l) => l.kind === "watchlist");
      if (!mine) return [] as string[];
      // ponytail: the first 200 entries; page on when a profile keeps a longer My list.
      const page = await call(
        api().GET("/api/v1/me/lists/{ls}/entries", { params: { path: { ls: mine.id }, query: { limit: 200 } } }),
      );
      return page.items.map((e) => e.ref);
    },
  });
  const on = (ti: string) => !!refs.data?.includes(ti);
  const toggle = async (ti: string) => {
    const was = on(ti);
    const p = { params: { path: { ref: ti } } };
    // At once (optimistic), back again when the server refuses.
    const write = (now: boolean) => {
      qc.setQueryData<string[]>(key, (xs = []) =>
        now ? [...xs.filter((x) => x !== ti), ti] : xs.filter((x) => x !== ti),
      );
      setOnList(qc, scope, ti, now);
    };
    write(!was);
    try {
      await call(was ? api().DELETE("/api/v1/me/watchlist/{ref}", p) : api().PUT("/api/v1/me/watchlist/{ref}", p));
      toast(t(was ? "homeRemovedFrom" : "addedTo", { name: t("myList") }));
    } catch (e) {
      write(was);
      toast(t(errorKey(e)), true);
    }
  };
  return { on, toggle };
}

/** Runs an action and toasts its outcome; a refusal shows the server's reason. */
async function act(go: () => Promise<unknown>, done: string) {
  try {
    await go();
    toast(done);
  } catch (e) {
    toast(t(errorKey(e)), true);
  }
}

/**
 * The card menu for a screen's grids and rows, and the sheet it may open ("Hinzufügen zu …"), which the screen
 * renders once anywhere.
 */
export function useTitleMenu(): {
  menu: (c: Card) => CardMenu;
  upNext: (n: NextUp) => CardMenu;
  sheet: ReactNode;
} {
  const scope = useScope();
  const { me } = useSession();
  const requests = canRequest(me);
  const list = useMyList();
  const targets = useTargets(requests);
  const [adding, setAdding] = useState<Card | null>(null);
  const refresh = (what: string) => queryClient.invalidateQueries({ queryKey: [...scope, what] });
  const myList = (ti: string): MenuItem => ({
    label: t(list.on(ti) ? "cardListOn" : "myListAdd"),
    icon: list.on(ti) ? "check" : "plus",
    onPress: () => void list.toggle(ti),
  });

  const menu = (c: Card): CardMenu => {
    const name = c.name;
    const items: MenuItem[] = [myList(c.id)];
    if (c.kind === "movie" || me?.flags.manageCollections)
      items.push({ label: t("cardAddTo"), icon: "list", onPress: () => setAdding(c) });
    if (requests)
      for (const lang of wishLangs(c, targets.data?.items ?? []))
        items.push({
          label: t("requestIn", { lang: langName(lang) }),
          icon: "wish",
          onPress: () =>
            act(
              async () => {
                const s = await call(api().GET("/api/v1/screens/title/{ti}", { params: { path: { ti: c.id } } }));
                const subject = subjectOf(s.title.kind, s.title.externalIds.tmdb);
                if (!subject) throw new Error("no subject");
                await call(api().POST("/api/v1/requests", { body: { subject, language: lang } }));
                await refresh("requests");
              },
              t("cardRequested", { lang: langName(lang) }),
            ),
        });
    items.push({
      label: t("cardWatched"),
      icon: "check",
      onPress: () =>
        act(
          () =>
            markWatched(queryClient, scope, { ti: c.id, to: null, watched: true }, () =>
              call(
                api().POST("/api/v1/me/titles/{ti}/watched", {
                  params: { path: { ti: c.id } },
                  body: { watched: true },
                }),
              ),
            ),
          t("cardWatchedDone", { name }),
        ),
    });
    return { label: t("cardMore", { name }), items };
  };

  // The card's item, not its title: marking an episode watched leaves the rest of the series alone.
  const upNext = (n: NextUp): CardMenu => {
    const path = { params: { path: { it: n.item.id } } };
    const gone = () => Promise.all([refresh("screen"), refresh("next-up")]);
    return {
      label: t("homeCardMore", { name: n.titleName }),
      items: [
        {
          label: t(n.item.kind === "episode" ? "homeToSeries" : "homeToTitle"),
          icon: "next",
          onPress: () => router.push({ pathname: "/title/[ti]", params: { ti: n.item.titleId } }),
        },
        ...(n.reason === "resume" && n.positionMs
          ? [{ label: t("playStartOver"), icon: "rew" as const, onPress: () => playOver(n.item, { start: "0" }) }]
          : []),
        myList(n.item.titleId),
        {
          label: t("cardWatched"),
          icon: "check",
          onPress: () =>
            act(
              () =>
                markWatched(queryClient, scope, { ti: n.item.titleId, to: { item: n.item.id }, watched: true }, () =>
                  call(api().POST("/api/v1/me/play-states/{it}/watched", { ...path, body: { watched: true } })),
                ),
              t("homeMarkedWatched"),
            ),
        },
        {
          label: t("homeHideContinue"),
          icon: "close",
          onPress: () =>
            act(
              async () => {
                await call(api().DELETE("/api/v1/me/next-up/{it}", path));
                await gone();
              },
              t("homeHidden", { name: n.titleName }),
            ),
        },
      ],
    };
  };

  const sheet = adding ? <AddToSheet card={adding} onClose={() => setAdding(null)} /> : null;
  return { menu, upNext, sheet };
}

/** "Hinzufügen zu …" from a card: the title page's playlist and collection picker, in a sheet. */
function AddToSheet({ card, onClose }: { card: Card; onClose: () => void }) {
  const screen = useTitleScreen(card.id, undefined);
  const s = screen.data;
  return (
    <Sheet title={`${t("addToTitle")}: ${card.name}`} onClose={onClose}>
      {s ? <AddTo ti={card.id} itemId={s.title.kind === "movie" ? (s.copies[0]?.itemId ?? null) : null} /> : null}
    </Sheet>
  );
}
