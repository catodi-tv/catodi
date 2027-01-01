// Admin → Trash (products/music/cleanup/spec.md): the music files that were trashed, by album, the next to go for good
// first; Restore, or Delete for good at once, for all of an album's or for one.
import { bytesText } from "@catodi/account";
import type { cleanup } from "@catodi/contract/music";
import { Button, color, Empty, radius, space, type } from "@catodi/ui-core";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { z } from "zod";
import { AdminSubPage } from "../../src/admin-page";
import { music, type Page } from "../../src/api";
import { askFiles, Changes } from "../../src/file-change";
import { t } from "../../src/i18n";
import { Failed, ListSkeleton } from "../../src/ui";

type Trashed = z.output<typeof cleanup.TrashAlbum>;

export default function Trash() {
  const q = useInfiniteQuery({
    queryKey: ["admin", "trash"],
    initialPageParam: "",
    getNextPageParam: (p: Page<Trashed>) => p.nextCursor ?? undefined,
    queryFn: ({ pageParam }) =>
      music<Page<Trashed>>("GET", "/api/v1/trash", undefined, { limit: 50, cursor: pageParam || undefined }),
  });
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <AdminSubPage title={t("adminTrash")} back="/admin">
      <Text style={type.body}>{t("trashHint")}</Text>
      <Changes />
      {q.error ? <Failed compact q={q} /> : null}
      {q.isPending ? <ListSkeleton rows={4} height={96} /> : null}
      {q.data && !items.length ? <Empty title={t("trashNone")} /> : null}
      {items.map((x) => (
        <AlbumCard key={x.album ?? x.files[0]?.file} x={x} />
      ))}
      {q.hasNextPage ? (
        <View style={styles.start}>
          <Button
            label={t("musicShowMore")}
            variant="outline"
            disabled={q.isFetchingNextPage}
            onPress={() => q.fetchNextPage()}
          />
        </View>
      ) : null}
    </AdminSubPage>
  );
}

function AlbumCard({ x }: { x: Trashed }) {
  const [open, setOpen] = useState(false);
  const days = Math.max(0, Math.ceil((Date.parse(x.purgeAt) - Date.now()) / 86_400_000));
  const [one] = x.files;
  const of = x.album ? { album: x.album } : { file: one?.file };
  const many = x.files.length > 1;
  return (
    <View style={styles.card}>
      <View>
        <Text style={type.label}>{[x.name, x.artist].filter(Boolean).join(" · ")}</Text>
        <Text style={type.meta}>
          {[t("musicScanFiles", { n: x.files.length }), bytesText(x.bytes), t("musicTrashDays", { n: days })].join(
            " · ",
          )}
        </Text>
        {many ? null : <Text style={[type.mono, styles.any, styles.path]}>{one?.path}</Text>}
      </View>
      <View style={styles.buttons}>
        <Actions of={of} name={x.name} />
        {many ? (
          <Button
            label={t("musicTrashFiles")}
            name={`${t("musicTrashFiles")}: ${x.name}`}
            icon={open ? "up" : "down"}
            variant="ghost"
            pressed={open}
            onPress={() => setOpen(!open)}
          />
        ) : null}
      </View>
      {many && open
        ? x.files.map((f) => (
            <View key={f.file} style={styles.file}>
              <View style={styles.text}>
                <Text style={type.label}>{f.title}</Text>
                <Text style={[type.mono, styles.any, styles.path]}>{f.path}</Text>
              </View>
              <View style={styles.buttons}>
                <Actions of={{ file: f.file }} name={f.title} />
              </View>
            </View>
          ))
        : null}
    </View>
  );
}

const Actions = ({ of, name }: { of: { album?: string; file?: string }; name: string }) => (
  <>
    <Button
      label={t("filesRestore")}
      name={`${t("filesRestore")}: ${name}`}
      variant="outline"
      onPress={() => askFiles({ change: { action: "restore", ...of }, name })}
    />
    <Button
      label={t("filesPurge")}
      name={`${t("filesPurge")}: ${name}`}
      danger
      onPress={() => askFiles({ change: { action: "purge", ...of }, name })}
    />
  </>
);

const styles = StyleSheet.create({
  any: { overflowWrap: "anywhere" } as object,
  start: { alignSelf: "flex-start" },
  card: { gap: space[3], padding: space[4], borderRadius: radius.md, backgroundColor: color.ink2 },
  path: { color: color.sand },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: space[2] },
  file: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space[3],
    paddingTop: space[3],
    borderTopWidth: 1,
    borderColor: color.line,
  },
  text: { flex: 1, minWidth: 220 },
});
