// Quick search and the keyboard shortcuts on desktop web (board DeskQuick): `/` or Cmd/Ctrl + K opens the palette
// (recently watched, recent searches on this device, titles, people, jumps; ↑ ↓ pick, Enter opens, Cmd/Ctrl + Enter
// opens a new tab), `?` the shortcut sheet, `g` + a key jumps, `m` / `p` belong to the page (usePageKeys), Esc goes
// back. Single keys only when no field has focus and no menu is open; never on TV, phones or in the player.
import type { Schemas } from "@catodi/client";
import {
  Button,
  Chip,
  color,
  Dialog,
  Focusable,
  font,
  Icon,
  isTV,
  Modal,
  mono,
  Picture,
  type PressState,
  radius,
  shadow,
  space,
  stateFill,
  type,
  useMountFocus,
} from "@catodi/ui-core";
import { useQuery } from "@tanstack/react-query";
import { type Href, router, useIsFocused, usePathname } from "expo-router";
import { Fragment, type ReactNode, useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, useWindowDimensions, View } from "react-native";
import { api, call, isWeb, serverBase } from "./api.ts";
import { t } from "./i18n.ts";
import { artUrl } from "./library.ts";
import { webTab } from "./nav.ts";
import { useScope } from "./query.tsx";
import {
  addRecent,
  bindPageKeys,
  G_WAIT_MS,
  JUMPS,
  keyAction,
  moveSel,
  type PageKeys,
  parseRecent,
  type QuickRow,
  quickSections,
  runPageKey,
} from "./quick.ts";
import { useHome, useSearch } from "./screens.ts";
import { useSession } from "./session.tsx";
import { episodeCode, timeLeft } from "./title.ts";
import { goBack } from "./ui.tsx";

/** Call in a screen that has a play button (`p`) or a My-list toggle (`m`); only while it is focused. */
export function usePageKeys(keys: PageKeys) {
  const focused = useIsFocused();
  const latest = useRef(keys);
  latest.current = keys;
  useEffect(() => (focused ? bindPageKeys(() => latest.current) : undefined), [focused]);
}

const RECENT = "catodi.quick.recent";
const readRecent = () => {
  try {
    return parseRecent(globalThis.localStorage?.getItem(RECENT) ?? null);
  } catch {
    return [];
  }
};
const saveRecent = (q: string) => {
  try {
    globalThis.localStorage?.setItem(RECENT, JSON.stringify(addRecent(readRecent(), q)));
  } catch {}
};

const typingIn = (el: EventTarget | null) => {
  const e = el as HTMLElement | null;
  return !!e && (e.tagName === "INPUT" || e.tagName === "TEXTAREA" || e.tagName === "SELECT" || e.isContentEditable);
};

/** Mounted once beside the screens: listens for the keys and shows the palette or the sheet. Web from 768 only. */
export function QuickSearch() {
  const { me } = useSession();
  const path = usePathname();
  const { width } = useWindowDimensions();
  const [open, setOpen] = useState<"quick" | "sheet" | null>(null);
  const on = isWeb && !isTV && width >= 768 && !!me && !path.startsWith("/play") && path !== "/downloads/play";
  const back = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!on) return;
    let waitUntil = 0;
    const onKey = (e: KeyboardEvent) => {
      const overlay = !!document.querySelector('[role="dialog"],[role="menu"]');
      const act = keyAction(e, typingIn(e.target), overlay, Date.now() < waitUntil);
      waitUntil = 0;
      if (!act) return;
      if ("wait" in act) waitUntil = Date.now() + G_WAIT_MS;
      // Like a tab press on the web (nav.ts `webTab`): from Home a push, so Back comes Home.
      else if ("go" in act)
        webTab(location.pathname, act.go) === "push" ? router.push(act.go as Href) : router.replace(act.go as Href);
      else if ("page" in act) {
        if (!runPageKey(act.page)) return;
      } else if ("back" in act) {
        if (!router.canGoBack()) return;
        goBack();
      } else {
        back.current = document.activeElement as HTMLElement | null;
        setOpen("quick" in act ? "quick" : "sheet");
      }
      e.preventDefault();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [on]);
  if (!on || !open) return null;
  const close = () => {
    setOpen(null);
    // Focus goes back where it was before the palette opened.
    setTimeout(() => back.current?.focus?.(), 0);
  };
  return open === "quick" ? <Palette close={close} sheet={() => setOpen("sheet")} /> : <Sheet close={close} />;
}

/** A key cap (`kbd`). */
const Kbd = ({ k }: { k: string }) => (
  <View style={styles.kbd}>
    <Text style={styles.kbdText}>{k}</Text>
  </View>
);
const Keys = ({ keys }: { keys: string[] }) => (
  <View style={styles.keys} aria-hidden>
    {keys.map((k) => (
      <Kbd key={k} k={k} />
    ))}
  </View>
);

/** Mac shows ⌘, the rest Ctrl. */
const modKey = () => (typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl");

function recentRow(c: Schemas["ContinueCard"]): QuickRow {
  const movie = c.item.kind === "movie";
  const left = c.positionMs && c.durationMs ? timeLeft(c.positionMs, c.durationMs, t) : null;
  const where = movie ? left : episodeCode(c.item, t);
  return {
    id: `recent/${c.item.id}`,
    label: c.titleName,
    caption: [t(movie ? "requestKindMovie" : "requestKindSeries"), where].filter(Boolean).join(" · "),
    href: `/title/${c.item.titleId}`,
    art: c.poster ? artUrl(c.poster.url, serverBase()) : null,
  };
}

/** The palette (board DeskQuick): a 680px `glass-layer` panel 120px from the top, over the veil. */
function Palette({ close, sheet }: { close: () => void; sheet: () => void }) {
  const scope = useScope();
  const [text, setText] = useState("");
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const [recentQ] = useState(readRecent);
  const field = useMountFocus();
  const { width } = useWindowDimensions();
  useEffect(() => {
    const id = setTimeout(() => setQ(text.trim()), 150);
    return () => clearTimeout(id);
  }, [text]);
  const home = useHome();
  const titles = useSearch(q, true, undefined);
  const people = useQuery({
    queryKey: [...scope, "people", q],
    queryFn: () => call(api().GET("/api/v1/people", { params: { query: { q, limit: 4 } } })),
    enabled: q.length > 0,
    placeholderData: (prev) => prev,
  });
  const sections = quickSections(
    q,
    {
      recent: (home.data?.continue ?? []).slice(0, 3).map(recentRow),
      titles: (q ? (titles.data?.items ?? []) : []).slice(0, 5).map((c) => ({
        id: `title/${c.id}`,
        label: c.name,
        caption: [t(c.kind === "movie" ? "requestKindMovie" : "requestKindSeries"), c.year].filter(Boolean).join(" · "),
        href: `/title/${c.id}`,
        art: c.poster ? artUrl(c.poster.url, serverBase()) : null,
      })),
      people: (q ? (people.data?.items ?? []) : []).map((p) => ({
        id: `person/${p.id}`,
        label: p.name,
        caption: t("collectionTitles", { n: p.titles }),
        href: `/person/${p.id}`,
        art: p.photo ? artUrl(p.photo.url, serverBase()) : null,
        round: true,
      })),
    },
    t,
  );
  const rows = sections.flatMap((s) => s.rows);
  const at = Math.min(sel, rows.length - 1);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new query starts at the first row
  useEffect(() => setSel(0), [q]);

  const go = (r: QuickRow, tab: boolean) => {
    if (q) saveRecent(q);
    if (tab) {
      window.open(r.href, "_blank", "noopener");
      return;
    }
    close();
    router.push(r.href as Href);
  };
  const onKeyDown = (e: KeyboardEvent & { nativeEvent: KeyboardEvent }) => {
    if (e.nativeEvent.isComposing) return; // Enter and the arrows pick a word of the keyboard's own list
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setSel(moveSel(at, e.key === "ArrowDown" ? 1 : -1, rows.length));
    } else if (e.key === "Enter") {
      const r = rows[at];
      if (!r) return;
      e.preventDefault();
      go(r, e.metaKey || e.ctrlKey);
    }
  };
  const searching = q && (titles.isFetching || people.isFetching);

  return (
    <Modal transparent visible onRequestClose={close} animationType="none">
      <Pressable
        accessible={false}
        focusable={false}
        tabIndex={-1}
        onPress={close}
        style={[StyleSheet.absoluteFill, { backgroundColor: color.veil }]}
      />
      <View style={styles.place} pointerEvents="box-none">
        <View
          role="dialog"
          aria-modal
          aria-label={t("quickTitle")}
          style={[styles.palette, { width: Math.min(680, width - 2 * space[6]) }]}
          {...({ onKeyDown } as object)}
        >
          <View style={styles.pin}>
            <Icon name="search" tint={color.sand} />
            <TextInput
              value={text}
              onChangeText={setText}
              ref={field}
              // The field keeps its keys from the dialog around it (react-native-web), so it answers them itself.
              onKeyPress={(e) => onKeyDown(e as never)}
              autoCorrect={false}
              inputMode="search"
              placeholder={t("quickPlaceholder")}
              placeholderTextColor={color.dust}
              aria-label={t("quickPlaceholder")}
              role="combobox"
              aria-expanded
              aria-controls="quick-list"
              aria-activedescendant={rows[at] ? `quick-${at}` : undefined}
              style={styles.input}
            />
            <Kbd k="Esc" />
          </View>
          <View
            nativeID="quick-list"
            {...({ role: "listbox" } as object)}
            aria-label={t("quickTitle")}
            style={styles.list}
          >
            {!q && recentQ.length ? (
              <View style={styles.psec}>
                <Text style={styles.over}>{t("quickSearches")}</Text>
                <View style={styles.chips}>
                  {recentQ.map((r) => (
                    <Chip key={r} label={r} on={false} onPress={() => setText(r)} />
                  ))}
                </View>
              </View>
            ) : null}
            {sections.map((s) => (
              <View key={s.title} style={styles.psec} role="group" aria-label={t(s.title)}>
                <Text style={styles.over} aria-hidden>
                  {t(s.title)}
                </Text>
                {s.rows.map((r) => {
                  const i = rows.indexOf(r);
                  return <QuickItem key={r.id} row={r} i={i} on={i === at} pick={() => setSel(i)} go={go} />;
                })}
              </View>
            ))}
            {/* Only the search page's row is left. */}
            {q && !searching && rows.length === 1 ? (
              <Text style={[type.body, styles.none]}>{t("quickNone", { q })}</Text>
            ) : null}
          </View>
          <View style={styles.pfoot}>
            <Foot keys={["↑", "↓"]} text={t("quickPick")} />
            <Foot keys={["Enter"]} text={t("quickOpen")} />
            <Foot keys={[modKey(), "Enter"]} text={t("quickNewTab")} />
            <View style={styles.grow} />
            <Focusable
              onPress={sheet}
              accessibilityRole="button"
              style={(s: PressState) => [styles.footBtn, { backgroundColor: stateFill(color.ink1, color.sand, s) }]}
            >
              <Foot keys={["?"]} text={t("quickAllKeys")} />
            </Focusable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const Foot = ({ keys, text }: { keys: string[]; text: string }) => (
  <View style={styles.foot}>
    <Keys keys={keys} />
    <Text style={[type.caption, { color: color.sand }]}>{text}</Text>
  </View>
);

/** One row (`mi`): poster or photo or icon, name and caption, the jump's keys; the picked row is `ink-300`. */
function QuickItem(p: {
  row: QuickRow;
  i: number;
  on: boolean;
  pick: () => void;
  go: (r: QuickRow, tab: boolean) => void;
}) {
  const r = p.row;
  return (
    <Focusable
      nativeID={`quick-${p.i}`}
      role="option"
      aria-selected={p.on}
      aria-label={`${r.label}, ${r.caption}`}
      tabIndex={-1}
      focusable={false}
      onHoverIn={p.pick}
      onPress={(e) => {
        const n = e.nativeEvent as unknown as { metaKey?: boolean; ctrlKey?: boolean };
        p.go(r, !!(n.metaKey || n.ctrlKey));
      }}
      style={(s: PressState) => [
        styles.mi,
        { backgroundColor: stateFill(p.on ? color.ink3 : color.ink2, color.cream, s) },
      ]}
    >
      {r.icon ? (
        <View style={styles.iconBox}>
          <Icon name={r.icon} tint={color.sand} />
        </View>
      ) : (
        <View style={[styles.thumb, r.round && styles.round]}>
          <Picture uri={r.art ?? null} ratio={r.round ? 1 : 2 / 3} />
        </View>
      )}
      <View style={styles.grow}>
        <Text style={type.label} numberOfLines={1}>
          {r.label}
        </Text>
        <Text style={[type.caption, { color: color.sand }]} numberOfLines={1}>
          {r.caption}
        </Text>
      </View>
      {r.keys ? <Keys keys={r.keys} /> : p.on ? <Text style={[type.caption, { color: color.dust }]}>Enter</Text> : null}
    </Focusable>
  );
}

/** The shortcut sheet (`?`, DeskQuick's aside). */
function Sheet({ close }: { close: () => void }) {
  const line = (label: string, keys: ReactNode) => (
    <View style={styles.sheetRow}>
      <Text style={type.body}>{label}</Text>
      {keys}
    </View>
  );
  return (
    <Dialog label={t("keysTitle")} onClose={close} width={360}>
      <View style={styles.sheet}>
        <Text role="heading" aria-level={2} style={styles.over}>
          {t("keysTitle")}
        </Text>
        {line(
          t("quickTitle"),
          <View style={styles.keys}>
            <Kbd k="/" />
            <Kbd k={`${modKey()} K`} />
          </View>,
        )}
        {JUMPS.map((j) => (
          <Fragment key={j.key}>{line(t(j.label), <Keys keys={["g", j.key]} />)}</Fragment>
        ))}
        {line(t("keysMyList"), <Kbd k="m" />)}
        {line(t("keysPlay"), <Kbd k="p" />)}
        {line(t("back"), <Kbd k="Esc" />)}
        <Text style={[type.caption, { color: color.dust }]}>{t("keysNote")}</Text>
        <Button label={t("done")} variant="ghost" onPress={close} autoFocus />
      </View>
    </Dialog>
  );
}

const styles = StyleSheet.create({
  place: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, alignItems: "center", paddingTop: 120 },
  palette: {
    maxHeight: "80%",
    backgroundColor: color.ink2,
    borderRadius: radius.lg,
    boxShadow: shadow.float,
    overflow: "hidden",
  },
  pin: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[3],
    height: 64,
    paddingHorizontal: 20,
    boxShadow: `inset 0 -1px 0 ${color.line}`,
  },
  input: {
    flex: 1,
    minWidth: 0,
    height: 48,
    color: color.cream,
    fontFamily: font(400),
    fontSize: 17,
    outlineStyle: "none",
  } as object,
  list: { flexShrink: 1, overflow: "scroll" } as object,
  psec: { padding: 10, boxShadow: `inset 0 1px 0 ${color.line}` },
  over: { ...type.overline, color: color.sand, paddingHorizontal: 14, paddingVertical: 6 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: space[2], paddingHorizontal: 14, paddingBottom: space[2] },
  mi: {
    minHeight: 48,
    paddingHorizontal: 14,
    paddingVertical: 6,
    flexDirection: "row",
    alignItems: "center",
    gap: space[3],
    borderRadius: 12,
  },
  thumb: { width: 32, borderRadius: 6, overflow: "hidden" },
  round: { borderRadius: 16 },
  iconBox: { width: 32, alignItems: "center" },
  grow: { flex: 1, minWidth: 0 },
  none: { color: color.sand, padding: space[5] },
  keys: { flexDirection: "row", gap: space[1] },
  kbd: {
    minWidth: 24,
    height: 24,
    paddingHorizontal: 6,
    borderRadius: 6,
    boxShadow: `inset 0 0 0 1.5px ${color.line}`,
    alignItems: "center",
    justifyContent: "center",
  },
  kbdText: { fontFamily: mono, fontSize: 12, lineHeight: 14, color: color.sand },
  pfoot: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space[4],
    paddingVertical: space[3],
    paddingHorizontal: 20,
    backgroundColor: color.ink1,
  },
  foot: { flexDirection: "row", alignItems: "center", gap: 6 },
  footBtn: { borderRadius: radius.xs, padding: 2 },
  sheet: { gap: 10, padding: space[5] },
  sheetRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[3],
    minHeight: 28,
  },
});
