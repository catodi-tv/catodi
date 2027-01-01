// One playlist (board PlaylistDesk): the 2x2 cover, name, owner, counts; play and shuffle (from a random track);
// ⋯ with play next and add to queue, then sharing (everyone sees it, everyone edits it), rename and delete (a confirm), for the owner, or "Duplicate to my playlists" for an imported one (read-only:
// it follows its playlist file); its tracks, which whoever may edit it (plain only) removes and
// moves (grip, Alt+Up/Down, Move up/down in the row's ⋯). Edits name the entry, never the track: a track may be in twice.
import { Button, color, Dialog, Field, type MenuAt, MenuPopover, Row, Switch, space, type } from "@catodi/ui-core";
import { type InfiniteData, useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { router, useLocalSearchParams } from "expo-router";
import { type ComponentRef, useRef, useState } from "react";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { errorKey, music, type Page, type Track } from "../../src/api";
import { moveOp, movePages, playingRow } from "../../src/browse";
import { t } from "../../src/i18n";
import { usePlayer } from "../../src/player";
import { PlaylistCover } from "../../src/playlistcover";
import { backOr, MoveRow, useToast } from "../../src/shell";
import {
  DetailSkeleton,
  Failed,
  loaded,
  playFrom,
  Scroll,
  shuffleFrom,
  shuffleList,
  TrackRow,
  useOnce,
  useTrackRows,
} from "../../src/ui";
import { type Playlist, playlistMeta, playlistSource } from "../playlists";

type Item = { id: string; track: Track };

export default function PlaylistPage() {
  const { ls } = useLocalSearchParams<{ ls: string }>();
  const { width } = useWindowDimensions();
  const phone = width < 768;
  const player = usePlayer();
  const toast = useToast();
  const qc = useQueryClient();
  const [menuAt, setMenuAt] = useState<MenuAt | null>(null);
  const [dialog, setDialog] = useState<"rename" | "share" | "delete" | null>(null);
  const [name, setName] = useState("");
  // Set once it is deleted: nothing here asks for it again (the stack may keep this page mounted underneath).
  const [gone, setGone] = useState(false);
  const more = useRef<ComponentRef<typeof View>>(null);
  const { busy, once } = useOnce();
  const head = useQuery({
    queryKey: ["playlist", ls, "head"],
    enabled: !gone,
    queryFn: () => music<Playlist>("GET", `/api/v1/me/playlists/${ls}`),
  });
  const items = useInfiniteQuery({
    queryKey: ["playlist", ls],
    enabled: !gone,
    initialPageParam: "",
    getNextPageParam: (p: Page<Item>) => p.nextCursor ?? undefined,
    queryFn: ({ pageParam }) =>
      music<Page<Item>>("GET", `/api/v1/me/playlists/${ls}/items`, undefined, {
        limit: 200,
        cursor: pageParam || undefined,
      }),
  });
  const p = head.data;
  const rows = items.data?.pages.flatMap((x) => x.items) ?? [];
  const tracks = rows.map((r) => r.track);
  const edit = async (body: unknown) => {
    try {
      await music("POST", `/api/v1/me/playlists/${ls}/edit`, body);
    } catch (e) {
      toast(t(errorKey(e)));
    }
    qc.invalidateQueries({ queryKey: ["playlist", ls] });
  };
  const move = (from: number, to: number) => {
    if (to < 0 || to >= rows.length || to === from) return;
    const op = moveOp(
      rows.map((r) => r.id),
      from,
      to,
    );
    qc.setQueryData<InfiniteData<Page<Item>>>(
      ["playlist", ls],
      (d) => d && { ...d, pages: movePages(d.pages, from, to) },
    );
    void edit(op);
  };
  const rowOf = useTrackRows(tracks);
  if (gone) return null;
  if (!head.data && head.error) return <Failed q={head} />;
  if (!p) return <DetailSkeleton width={width} cover={phone ? 200 : 232} />;
  const source = playlistSource(p);
  const { ctx } = source;
  const play = (i: number) => playFrom(player, toast, items.hasNextPage ? source.songs : null, tracks, i, ctx);
  // Play next and Add to queue, as an album's ⋯ has them (MUS-18).
  const queueItems = loaded(player, toast, source).items.slice(2, 4);
  const lit = playingRow(rows, player.queue, ctx);
  const done = () => {
    setDialog(null);
    qc.invalidateQueries({ queryKey: ["playlists"] });
    qc.invalidateQueries({ queryKey: ["playlist", ls] });
  };
  const rename = once(async () => {
    if (!name.trim()) return;
    try {
      await music("PATCH", `/api/v1/me/playlists/${ls}`, { name: name.trim() });
      done();
    } catch (e) {
      toast(t(errorKey(e)));
    }
  });
  // At once on the switch, as the server does it: letting others edit shares it, and unsharing ends that.
  const share = once(async (shared: boolean, collaborative: boolean) => {
    const set = (x: Playlist) => qc.setQueryData<Playlist>(["playlist", ls, "head"], x);
    set({ ...p, shared, collaborative });
    try {
      set(await music<Playlist>("PATCH", `/api/v1/me/playlists/${ls}`, { shared, collaborative }));
      qc.invalidateQueries({ queryKey: ["playlists"] });
    } catch (e) {
      set(p);
      toast(t(errorKey(e)));
    }
  });
  const duplicate = once(async () => {
    try {
      const copy = await music<Playlist>("POST", "/api/v1/me/playlists", { name: p.name, from: p.id });
      qc.invalidateQueries({ queryKey: ["playlists"] });
      router.push(`/playlist/${copy.id}` as never);
    } catch (e) {
      toast(t(errorKey(e)));
    }
  });
  const remove = once(async () => {
    try {
      await music("DELETE", `/api/v1/me/playlists/${ls}`);
      setDialog(null);
      setGone(true);
      backOr("/playlists")();
      // Out of every list first, so no cover asks for it; then its own queries go without a refetch.
      qc.setQueryData<{ items: Playlist[] }>(
        ["playlists"],
        (d) => d && { ...d, items: d.items.filter((x) => x.id !== ls) },
      );
      qc.removeQueries({ queryKey: ["playlist", ls] });
      qc.invalidateQueries({ queryKey: ["playlists"] });
    } catch (e) {
      toast(t(errorKey(e)));
    }
  });
  const size = phone ? 200 : 232;
  const editable = p.canEdit && p.kind === "plain";
  return (
    <Scroll width={width}>
      <View style={[styles.head, phone && styles.headPhone]}>
        <PlaylistCover covers={p.covers} name={p.name} size={size} round={14} />
        <View style={styles.facts}>
          <Text style={[type.overline, { color: color.sand }]}>
            {t(
              p.kind === "smart"
                ? "musicSmartPlaylist"
                : p.kind === "imported"
                  ? "musicImportedPlaylist"
                  : "musicPlaylist",
            )}
          </Text>
          <Text
            role="heading"
            aria-level={1}
            style={[type.display, { fontSize: phone ? 30 : 48, lineHeight: phone ? 34 : 52 }]}
          >
            {p.name}
          </Text>
          <Text style={type.meta}>{playlistMeta(p)}</Text>
          <View style={styles.buttons}>
            <Button label={t("play")} icon="play" primary large disabled={!tracks.length} onPress={() => play(0)} />
            <Button
              label={t("musicShuffle")}
              icon="shuffle"
              large
              disabled={!tracks.length}
              onPress={() =>
                items.hasNextPage ? shuffleList(player, toast, source.songs, ctx) : shuffleFrom(player, tracks, ctx)
              }
            />
            {p.isOwner || p.kind === "imported" ? (
              <View ref={more} collapsable={false}>
                <Button
                  label={t("musicPlaylistMore")}
                  icon="more"
                  iconOnly
                  large
                  onPress={() =>
                    more.current?.measureInWindow((x, y, w, h) =>
                      setMenuAt({ x: x + w, y: y + h + 4, up: y, from: "button" }),
                    )
                  }
                />
              </View>
            ) : null}
          </View>
        </View>
      </View>
      {items.data && !rows.length ? <Text style={type.meta}>{t("musicPlaylistEmpty")}</Text> : null}
      <View>
        {rows.map((r, i) => {
          const row = {
            ...rowOf(r.track),
            cover: true,
            playing: i === lit,
            onPress: () => play(i),
          };
          if (!editable) return <TrackRow key={r.id} {...row} />;
          const items = [
            ...(i > 0 ? [{ label: t("musicMoveUp"), icon: "up" as const, onPress: () => move(i, i - 1) }] : []),
            ...(i < rows.length - 1
              ? [{ label: t("musicMoveDown"), icon: "down" as const, onPress: () => move(i, i + 1) }]
              : []),
            {
              label: t("musicRemoveFromPlaylist"),
              icon: "trash" as const,
              onPress: () => {
                // Gone from the list at once; the refetch after the edit puts it back if the server refused.
                qc.setQueryData<InfiniteData<Page<Item>>>(
                  ["playlist", ls],
                  (d) =>
                    d && {
                      ...d,
                      pages: d.pages.map((pg) => ({ ...pg, items: pg.items.filter((x) => x.id !== r.id) })),
                    },
                );
                void edit({ type: "remove", ids: [r.id] });
              },
            },
          ];
          return (
            <MoveRow
              key={r.id}
              list={`playlist-${p.id}`}
              index={i}
              after={-1}
              total={rows.length}
              onMove={move}
              {...row}
              menu={[...row.menu, { items }]}
            />
          );
        })}
      </View>
      {items.hasNextPage ? (
        <Button label={t("musicShowMore")} variant="outline" onPress={() => items.fetchNextPage()} />
      ) : null}
      <MenuPopover
        label={t("musicPlaylistMore")}
        at={menuAt}
        onClose={() => setMenuAt(null)}
        sections={[
          { items: queueItems },
          {
            items: p.isOwner
              ? [
                  {
                    label: t("musicSharing"),
                    icon: "user",
                    onPress: () => setDialog("share"),
                  },
                  {
                    label: t("musicRename"),
                    icon: "edit",
                    onPress: () => {
                      setName(p.name);
                      setDialog("rename");
                    },
                  },
                  { label: t("musicDeletePlaylist"), icon: "trash", onPress: () => setDialog("delete") },
                ]
              : [{ label: t("musicDuplicatePlaylist"), icon: "list", onPress: duplicate }],
          },
        ]}
      />
      {dialog === "rename" ? (
        <Dialog label={t("musicRename")} onClose={() => setDialog(null)} onEnter={rename}>
          <View style={{ gap: space[4], padding: space[6] }}>
            <Field
              label={t("musicPlaylistName")}
              value={name}
              onChangeText={setName}
              autoFocus
              onSubmitEditing={rename}
            />
            <View style={styles.dialogButtons}>
              <Button label={t("cancel")} variant="ghost" onPress={() => setDialog(null)} />
              <Button label={t("save")} primary disabled={busy || !name.trim()} onPress={rename} />
            </View>
          </View>
        </Dialog>
      ) : null}
      {dialog === "share" ? (
        <Dialog label={t("musicSharing")} onClose={() => setDialog(null)}>
          <View style={{ gap: space[4], padding: space[6] }}>
            <Text role="heading" aria-level={2} style={type.t2}>
              {t("musicSharingTitle", { name: p.name })}
            </Text>
            <View style={{ gap: space[2] }}>
              <Row
                title={t("musicShareWithAll")}
                detail={t(p.shared ? "musicShareWithAllOn" : "musicShareWithAllOff")}
                end={
                  <Switch
                    label={t("musicShareWithAll")}
                    value={p.shared}
                    onChange={(on) => void share(on, on && p.collaborative)}
                  />
                }
              />
              {p.kind === "plain" ? (
                <Row
                  title={t("musicShareEdit")}
                  detail={t(p.collaborative ? "musicShareEditOn" : "musicShareEditOff")}
                  end={
                    <Switch
                      label={t("musicShareEdit")}
                      value={p.collaborative}
                      onChange={(on) => void share(on || p.shared, on)}
                    />
                  }
                />
              ) : null}
            </View>
            <View style={styles.dialogButtons}>
              <Button label={t("done")} primary onPress={() => setDialog(null)} />
            </View>
          </View>
        </Dialog>
      ) : null}
      {dialog === "delete" ? (
        <Dialog label={t("musicDeletePlaylist")} onClose={() => setDialog(null)} onEnter={remove}>
          <View style={{ gap: space[4], padding: space[6] }}>
            <Text role="heading" aria-level={2} style={type.t2}>
              {t("musicDeleteAsk", { name: p.name })}
            </Text>
            <Text style={type.body}>{t("musicDeleteAskBody")}</Text>
            <View style={styles.dialogButtons}>
              <Button label={t("cancel")} variant="ghost" onPress={() => setDialog(null)} />
              <Button label={t("musicDeletePlaylist")} primary disabled={busy} onPress={remove} />
            </View>
          </View>
        </Dialog>
      ) : null}
    </Scroll>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: "row", alignItems: "flex-end", gap: space[8] },
  headPhone: { flexDirection: "column", alignItems: "flex-start", gap: space[4] },
  facts: { flex: 1, gap: 10, minWidth: 0, maxWidth: "100%" },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: 10, marginTop: space[2] },
  dialogButtons: { flexDirection: "row", gap: space[3], justifyContent: "flex-end" },
});
