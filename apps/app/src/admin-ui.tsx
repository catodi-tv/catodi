// The Admin and Settings frame of the boards (AdminPeople, SettingsDesk): the grouped sidebar from 1024 (below it
// Back and a section menu above the page), a header with the h1, one sand line and the page's one primary action, skeleton rows
// while the first load runs, and the two dense pieces the admin boards share: a stat tile and a table that turns
// into stacked rows on a phone.
import {
  BackButton,
  Button,
  backPlace,
  buttonRows,
  color,
  gutter,
  MenuPopover,
  Notice,
  radius,
  SideNav,
  Skeleton,
  space,
  type,
} from "@catodi/ui-core";
import { type Href, router, usePathname } from "expo-router";
import { type ReactNode, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { t } from "./i18n.ts";
import { adminCurrent, adminSections, settingsCurrent, settingsSections } from "./nav.ts";
import { useSession } from "./session.tsx";
import { backOr } from "./ui.tsx";

type Sections = readonly { title?: string; items: { label: string; current: boolean; onPress: () => void }[] }[];

/** Which sidebar a page sits in: Admin's (Haushalt, Mediathek, Wiedergabe) or Settings'. */
function useSections(kind: "admin" | "settings"): { title: string; back: Href; sections: Sections } {
  const path = usePathname();
  const { me } = useSession();
  const go = (href: Href) => () => router.replace(href);
  if (kind === "admin")
    return {
      title: t("adminTitle"),
      back: "/settings",
      sections: adminSections.map((s) => ({
        title: t(s.title),
        items: s.items.map((i) => ({
          label: t(i.key),
          icon: i.icon,
          current: adminCurrent(path, i.href),
          onPress: go(i.href),
        })),
      })),
    };
  return {
    title: t("settingsTitle"),
    back: "/",
    sections: settingsSections(me?.role === "admin").map((s) => ({
      title: s.title ? t(s.title) : undefined,
      items: s.items.map((i) => ({
        label: t(i.key),
        icon: i.icon,
        current: settingsCurrent(path, i.href),
        onPress: go(i.href),
      })),
    })),
  };
}

/**
 * A page of Admin or Settings. `subtitle` is the sand line under the h1, `action` the page's one primary button.
 * `loading` shows skeleton rows (after 300 ms, no spinner) until the first answer. Admin pages refuse non-admins.
 */
export function SidePage({
  kind,
  title,
  subtitle,
  action,
  loading = false,
  top,
  children,
}: {
  kind: "admin" | "settings";
  title: string;
  subtitle?: string | null;
  action?: ReactNode;
  loading?: boolean;
  /** Above the header on every width (a phone-only block, say). */
  top?: ReactNode;
  children: ReactNode;
}) {
  const { me } = useSession();
  const { width } = useWindowDimensions();
  const side = width >= 1024;
  const phoneSettings = kind === "settings" && width < 768;
  const path = usePathname();
  const nav = useSections(kind);
  const allowed = kind === "settings" || me?.role === "admin";
  const pad = side ? space[16] : gutter(width);
  // On a phone Settings sits under the tab bar: its index needs no way back, its pages one to it.
  const back = !side && !(phoneSettings && path === "/settings");
  // Back at the shared place (README build default 7): the row starts at its top, its left edge on the gutter.
  const at = backPlace(width);
  const page = (
    <ScrollView
      style={styles.fill}
      contentContainerStyle={{
        paddingHorizontal: pad,
        paddingVertical: space[12],
        paddingTop: back ? at.top : undefined,
      }}
    >
      <View role="main" style={styles.column}>
        {side || (phoneSettings && !back) ? null : (
          <View style={[styles.narrowNav, { marginLeft: at.left - pad }]}>
            {back ? (
              <BackButton label={t("back")} width={width} onPress={backOr(phoneSettings ? "/settings" : nav.back)} />
            ) : null}
            {/* Below the sidebar's width the sections are a menu beside Back, never a tab bar with it. */}
            {phoneSettings ? null : <SectionMenu title={nav.title} sections={nav.sections} />}
          </View>
        )}
        {top}
        <View style={styles.header}>
          <View style={styles.headText}>
            <Text role="heading" aria-level={1} style={type.pageTitle}>
              {title}
            </Text>
            {subtitle ? <Text style={[type.body, { color: color.sand }]}>{subtitle}</Text> : null}
          </View>
          {allowed ? action : null}
        </View>
        {!allowed ? (
          <Notice text={t("access.forbidden")} danger />
        ) : loading ? (
          <View style={styles.skeleton} aria-label={t("loading")}>
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} style={styles.skelRow} />
            ))}
          </View>
        ) : (
          buttonRows(children)
        )}
      </View>
    </ScrollView>
  );
  return <View style={styles.fill}>{page}</View>;
}

/**
 * The frame of Admin or Settings, mounted once by `app/admin/_layout.tsx` and `app/settings/_layout.tsx`: the sidebar
 * stays the same DOM node while the pages (the `<Slot />`) change beside it.
 */
export function SideFrame({ kind, children }: { kind: "admin" | "settings"; children: ReactNode }) {
  const nav = useSections(kind);
  const side = useWindowDimensions().width >= 1024;
  return (
    <View style={styles.row}>
      {side ? (
        <SideNav title={nav.title} back={{ label: t("back"), onPress: backOr(nav.back) }} sections={nav.sections} />
      ) : null}
      <View style={styles.fill}>{children}</View>
    </View>
  );
}

/** The current section as a button that opens every section as a menu (a sheet on a phone), grouped as the sidebar. */
function SectionMenu({ title, sections }: { title: string; sections: Sections }) {
  const [open, setOpen] = useState(false);
  const current = sections.flatMap((s) => s.items).find((i) => i.current);
  return (
    <>
      <Button
        label={t("sectionPick", { name: current?.label ?? title })}
        icon="list"
        variant="outline"
        onPress={() => setOpen(true)}
      />
      <MenuPopover
        label={title}
        at={open ? { x: 0, y: 0, from: "touch" } : null}
        onClose={() => setOpen(false)}
        sections={sections.map((s) => ({
          title: s.title,
          items: s.items.map((i) => ({ label: i.label, selected: i.current, onPress: i.onPress })),
        }))}
      />
    </>
  );
}

/** An admin page (see SidePage). */
export const AdminPage = (p: Omit<Parameters<typeof SidePage>[0], "kind">) => <SidePage kind="admin" {...p} />;

/** A stat tile (AdminHealth): a label, a big number in a status colour, one line under it. */
export function Stat({
  label,
  value,
  note,
  tint = color.cream,
  action,
}: {
  label: string;
  value: string;
  note?: string;
  tint?: string;
  /** The one thing to do about this count (W14.8), a small button under the note. */
  action?: ReactNode;
}) {
  return (
    <View style={styles.stat}>
      <Text style={type.meta}>{label}</Text>
      <Text style={[styles.statValue, { color: tint }]}>{value}</Text>
      {note ? <Text style={[type.caption, { color: color.dust }]}>{note}</Text> : null}
      {buttonRows(action)}
    </View>
  );
}

/** Stat tiles side by side: four in a row from 1024, two on a tablet, one under the other on a phone. */
export function Stats({ children }: { children: ReactNode }) {
  return <View style={styles.stats}>{children}</View>;
}

export type Column = { label: string; flex?: number };

/**
 * A table (`table` in bundle.css): a header row and one row per entry, from 768. On a phone each entry is a
 * stacked row: the first cell, then the others on lines of their own with their column's name. Text wraps.
 */
export function Table({
  label,
  columns,
  rows,
}: {
  label: string;
  columns: readonly Column[];
  rows: readonly { key: string; cells: readonly ReactNode[]; onPress?: () => void }[];
}) {
  const wide = useWindowDimensions().width >= 768;
  const cell = (c: ReactNode, i: number) => (
    <View key={i} role="cell" style={wide ? { flex: columns[i]?.flex ?? 1 } : styles.stackCell}>
      {!wide && i > 0 ? <Text style={type.meta}>{columns[i]?.label}</Text> : null}
      {typeof c === "string" ? <Text style={[type.body, i > 0 && { color: color.sand }]}>{c}</Text> : c}
    </View>
  );
  return (
    <View role="table" aria-label={label} style={styles.table}>
      {wide ? (
        <View role="row" style={[styles.tr, styles.thead]}>
          {columns.map((c) => (
            <Text key={c.label} role="columnheader" style={[type.overline, { flex: c.flex ?? 1, color: color.sand }]}>
              {c.label}
            </Text>
          ))}
        </View>
      ) : null}
      {rows.map((r) => {
        const body = r.cells.map(cell);
        const style = [styles.tr, !wide && styles.stack];
        return r.onPress ? (
          <Pressable
            key={r.key}
            role="row"
            onPress={r.onPress}
            style={({ hovered, pressed }: { hovered?: boolean; pressed: boolean }) => [
              style,
              (hovered || pressed) && { backgroundColor: color.ink3 },
            ]}
          >
            {body}
          </Pressable>
        ) : (
          <View key={r.key} role="row" style={style}>
            {body}
          </View>
        );
      })}
    </View>
  );
}

/** A status pill with its word (`status ok|danger`): never colour alone. */
export function Status({ text, kind }: { text: string; kind: "ok" | "danger" | "plain" }) {
  const tint = kind === "ok" ? color.available : kind === "danger" ? color.danger : color.sand;
  return (
    <View style={styles.statusLine}>
      <View style={[styles.status, { borderColor: tint }]}>
        <Text style={[type.caption, { color: tint, fontWeight: "700" }]}>{text}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: color.ink0 },
  row: { flex: 1, flexDirection: "row", backgroundColor: color.ink0 },
  column: { width: "100%", maxWidth: 1100, gap: space[8] },
  header: { flexDirection: "row", flexWrap: "wrap", alignItems: "flex-end", gap: space[4] },
  headText: { flexGrow: 1, flexShrink: 1, flexBasis: 280, minWidth: 200, gap: space[1] },
  narrowNav: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    alignItems: "center",
    gap: space[3],
  },
  skeleton: { gap: space[3] },
  skelRow: { height: 56, borderRadius: radius.md },
  stats: { flexDirection: "row", flexWrap: "wrap", gap: space[4] },
  stat: {
    flexGrow: 1,
    flexBasis: 200,
    gap: space[1],
    padding: space[5],
    borderRadius: radius.md,
    backgroundColor: color.ink2,
  },
  statValue: { ...type.t1, fontSize: 36, lineHeight: 42 },
  table: { borderRadius: radius.md, backgroundColor: color.ink2, overflow: "hidden" },
  thead: { backgroundColor: color.ink1 },
  tr: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[4],
    paddingVertical: space[3],
    paddingHorizontal: space[5],
    borderBottomWidth: 1,
    borderBottomColor: color.line,
  },
  stack: { flexDirection: "column", alignItems: "stretch", gap: space[2] },
  stackCell: { gap: 2 },
  statusLine: { flexDirection: "row" },
  status: {
    borderWidth: 1.5,
    borderRadius: radius.pill,
    paddingHorizontal: 10,
    paddingVertical: 2,
  },
});
