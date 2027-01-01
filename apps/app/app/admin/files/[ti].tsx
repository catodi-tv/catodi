// Admin → a title's files (products/video/cleanup/spec.md), from its page's More menu: where they lie, and Tidy names,
// Rename folder, Move and Delete for what is shown (a library and a season narrow it), or for one file from its menu.
import { bytesText } from "@catodi/account";
import type { Schemas } from "@catodi/client";
import { Button, Choice, color, Empty, type MenuAt, MenuPopover, Notice, radius, space, type } from "@catodi/ui-core";
import { router, useLocalSearchParams } from "expo-router";
import { type ComponentRef, useRef, useState } from "react";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { AdminPage } from "../../../src/admin-ui";
import { api, call } from "../../../src/api";
import { useFileChanges } from "../../../src/file-change";
import { useLoad } from "../../../src/hooks";
import { t } from "../../../src/i18n";
import { queryClient } from "../../../src/query";

type Folder = Schemas["TitleFiles"]["folders"][number];
type File = Folder["files"][number];

/** Rows drawn at first, and with each "Show more": a long season is hundreds. */
const STEP = 100;

export default function Files() {
  const { ti } = useLocalSearchParams<{ ti: string }>();
  const got = useLoad(() => call(api().GET("/api/v1/titles/{ti}/files", { params: { path: { ti } } })), [ti]);
  const files = useFileChanges(() => {
    got.reload();
    // Every cached screen may show what is gone or moved.
    void queryClient.invalidateQueries();
  });
  const [library, setLibrary] = useState<string | null>(null);
  const [season, setSeason] = useState<number | null>(null);
  const [rows, setRows] = useState(STEP);
  const d = got.data;
  const libraries = [...new Map(d?.folders.map((f) => [f.library, f.libraryName]))];
  const inSeason = (f: File) => season === null || f.season === season;
  const shown = (d?.folders ?? [])
    .filter((f) => library === null || f.library === library)
    .map((f) => ({ ...f, files: f.files.filter(inSeason) }))
    .filter((f) => f.files.length);
  const scope = {
    title: ti,
    ...(library === null ? {} : { library }),
    ...(season === null ? {} : { season }),
  };
  const name = [
    d?.name,
    season === null ? null : t(season ? "seasonN" : "seasonSpecials", { n: season }),
    library === null ? null : libraries.find(([id]) => id === library)?.[1],
  ]
    .filter(Boolean)
    .join(" · ");
  const [only] = shown;
  const folder = shown.length === 1 && season === null ? only?.folder?.split("/").at(-1) : undefined;
  // Nothing can change in a folder Catodi may only read, which its card says.
  const locked = !shown.some((f) => f.writable);
  let left = rows;

  return (
    <AdminPage title={t("filesTitle")} subtitle={d?.name} loading={!d && !got.error}>
      <Notice text={got.error ?? null} danger />
      {files.view}
      {d?.trashed ? (
        <View style={styles.line}>
          <Text style={[type.body, styles.grow]}>{t("filesTrashed", { n: d.trashed })}</Text>
          <Button label={t("adminTrash")} icon="trash" variant="outline" onPress={() => router.push("/admin/trash")} />
        </View>
      ) : null}
      {d && !d.folders.length ? <Empty title={t("filesNone")} body={t("filesNoneBody")} /> : null}
      {d?.folders.length ? (
        <View style={styles.scope}>
          {libraries.length > 1 ? (
            <Choice<string | null>
              label={t("filesLibrary")}
              options={[
                { value: null, label: t("filesAll") },
                ...libraries.map(([value, label]) => ({ value, label })),
              ]}
              value={library}
              onChange={setLibrary}
            />
          ) : null}
          {d.seasons.length > 1 ? (
            <Choice<number | null>
              label={t("titleSeasonPick")}
              options={[
                { value: null, label: t("filesAll") },
                ...d.seasons.map((n) => ({ value: n, label: n ? String(n) : t("seasonSpecials") })),
              ]}
              value={season}
              onChange={(n) => (setSeason(n), setRows(STEP))}
            />
          ) : null}
          {shown.length ? (
            <View style={styles.actions}>
              <Button
                label={t("filesTidy")}
                variant="outline"
                onPress={() => files.ask({ change: { action: "tidy", ...scope }, name })}
                disabled={locked}
              />
              {folder ? (
                <Button
                  label={t("filesRenameFolder")}
                  variant="outline"
                  onPress={() => files.ask({ change: { action: "rename", ...scope }, name, now: folder })}
                  disabled={locked}
                />
              ) : null}
              <Button
                label={t("filesMove")}
                variant="outline"
                onPress={() => files.ask({ change: { action: "move", ...scope }, name })}
                disabled={locked}
              />
              <Button
                label={t("filesDelete")}
                variant="outline"
                danger
                onPress={() => files.ask({ change: { action: "trash", ...scope }, name })}
                disabled={locked}
              />
            </View>
          ) : null}
        </View>
      ) : null}
      {shown.map((f) => {
        const some = f.files.slice(0, Math.max(0, left));
        left -= f.files.length;
        return some.length ? <FolderCard key={`${f.library}${f.root}`} f={f} files={some} ask={files.ask} /> : null;
      })}
      {left < 0 ? <Button label={t("browseMore")} variant="outline" onPress={() => setRows(rows + STEP)} /> : null}
    </AdminPage>
  );
}

type Ask = ReturnType<typeof useFileChanges>["ask"];

function FolderCard({ f, files, ask }: { f: Folder & { files: File[] }; files: File[]; ask: Ask }) {
  const base = f.folder ? `${f.folder}/` : "";
  return (
    <View style={styles.card}>
      <View style={styles.head}>
        <Text role="heading" aria-level={2} style={type.t3}>
          {f.libraryName}
        </Text>
        <Text style={[type.mono, styles.any, { color: color.sand }]}>
          {f.folder ? `${f.root}/${f.folder}` : f.root}
        </Text>
        {f.folder ? null : <Text style={type.caption}>{t("filesLoose")}</Text>}
        {f.writable ? null : <Notice text={t("files.read-only")} danger />}
      </View>
      {files.map((x) => (
        <FileRow key={x.id} file={x} path={x.path.slice(base.length)} ask={ask} locked={!f.writable} />
      ))}
    </View>
  );
}

function FileRow({ file, path, ask, locked }: { file: File; path: string; ask: Ask; locked: boolean }) {
  const [at, setAt] = useState<MenuAt | null>(null);
  const more = useRef<ComponentRef<typeof View>>(null);
  const wide = useWindowDimensions().width >= 768;
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  const act = (action: "rename" | "move" | "trash", now?: string) => () =>
    ask({ change: { action, file: file.id }, name, now });
  return (
    <View style={styles.row}>
      <View style={[styles.file, wide ? styles.wide : styles.tall]}>
        <Text style={[type.mono, styles.any, wide && styles.grow]}>{path}</Text>
        <Text style={type.meta}>{bytesText(file.size)}</Text>
      </View>
      <View ref={more}>
        <Button
          label={t("episodeMore", { name })}
          icon="more"
          iconOnly
          variant="ghost"
          disabled={locked}
          onPress={() =>
            more.current?.measureInWindow((x, y, w, h) =>
              setAt({ x: x + w, y: y + h + space[1], up: y, from: "button" }),
            )
          }
        />
      </View>
      <MenuPopover
        label={name}
        at={at}
        onClose={() => setAt(null)}
        sections={[
          {
            items: [
              { label: t("filesRename"), onPress: act("rename", dot > 0 ? name.slice(0, dot) : name) },
              { label: t("filesMove"), onPress: act("move") },
              { label: t("filesDelete"), danger: true, onPress: act("trash") },
            ],
          },
        ]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  line: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space[3] },
  grow: { flexGrow: 1, flexShrink: 1, flexBasis: 200 },
  scope: { gap: space[4] },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: space[3] },
  // A path has no spaces to wrap at: it breaks anywhere.
  any: { overflowWrap: "anywhere" } as object,
  card: { borderRadius: radius.md, backgroundColor: color.ink2, overflow: "hidden" },
  head: { gap: space[1], padding: space[4] },
  file: { flex: 1, minWidth: 0 },
  wide: { flexDirection: "row", alignItems: "center", gap: space[3] },
  tall: { gap: space[1], paddingVertical: space[2] },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[3],
    paddingVertical: space[1],
    paddingHorizontal: space[4],
    borderTopWidth: 1,
    borderColor: color.line,
  },
});
