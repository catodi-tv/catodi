// "Zur Playlist hinzufügen" (build answer 23, 24): a menu of the playlists the profile may change, "Neue Playlist"
// first (it asks for a name in a small dialog), then a toast. One host per page (inside `Scroll`); the track menus
// call `pickPlaylist`, which says false when no page hosts it so the caller can fall back to the playlists page.
import { Button, Dialog, Field, type MenuAt, MenuPopover, space, type } from "@catodi/ui-core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { errorKey, isWeb, music } from "./api.ts";
import { t } from "./i18n.ts";
import { key } from "./queue.ts";

type Req = { ids: string[]; toast: (s: string) => void; at: MenuAt };
type Playlist = {
  id: string;
  name: string;
  kind: "plain" | "smart" | "imported";
  canEdit: boolean;
  isOwner: boolean;
  shared: boolean;
  trackCount: number;
  owner: { name: string } | null;
};

const hosts = new Set<(r: Req) => void>();
let pointer = { x: 0, y: 0 };
if (isWeb && typeof document !== "undefined") {
  document.addEventListener("pointerdown", (e) => (pointer = { x: e.clientX, y: e.clientY }), true);
  // Chosen with the keyboard: at the pressed entry, not where the mouse was last.
  document.addEventListener(
    "keydown",
    (e) => {
      if ((e.key !== "Enter" && e.key !== " ") || !(e.target instanceof HTMLElement)) return;
      const r = e.target.getBoundingClientRect();
      pointer = { x: r.left, y: r.top };
    },
    true,
  );
}

/** Opens the picker for these tracks; false when no page can show it. */
export function pickPlaylist(ids: string[], toast: (s: string) => void): boolean {
  const host = [...hosts].at(-1);
  if (!host) return false;
  host({ ids, toast, at: { ...pointer, from: "pointer" } });
  return true;
}

/** Playlists a person can add to: plain ones they may edit. */
export const addable = (items: readonly Playlist[]) => items.filter((p) => p.canEdit && p.kind === "plain");

export function PlaylistPickerHost() {
  const qc = useQueryClient();
  const [req, setReq] = useState<Req | null>(null);
  const [asking, setAsking] = useState<Req | null>(null);
  const [name, setName] = useState("");
  useEffect(() => {
    hosts.add(setReq);
    return () => void hosts.delete(setReq);
  }, []);
  const lists = useQuery({
    queryKey: ["playlists"],
    enabled: !!req,
    queryFn: () => music<{ items: Playlist[] }>("GET", "/api/v1/me/playlists"),
  });
  const items = (r: Req) => r.ids.map((trackId) => ({ id: key(), trackId }));
  const done = (r: Req, plName: string, repeats = 0) => {
    qc.invalidateQueries({ queryKey: ["playlists"] });
    qc.invalidateQueries({ queryKey: ["playlist"] });
    r.toast(t(repeats ? "musicAddedAgain" : "musicAddedTo", { name: plName }));
  };
  const add = async (r: Req, p: Playlist) => {
    try {
      const res = await music<{ repeats: number }>("POST", `/api/v1/me/playlists/${p.id}/edit`, {
        type: "add",
        items: items(r),
      });
      done(r, p.name, res.repeats);
    } catch (e) {
      r.toast(t(errorKey(e)));
    }
  };
  const create = async () => {
    const r = asking;
    if (!r || !name.trim()) return;
    setAsking(null);
    try {
      const p = await music<Playlist>("POST", "/api/v1/me/playlists", { name: name.trim(), items: items(r) });
      setName("");
      done(r, p.name);
    } catch (e) {
      r.toast(t(errorKey(e)));
    }
  };
  return (
    <>
      {req ? (
        <MenuPopover
          label={t("musicAddToPlaylist")}
          at={req.at}
          onClose={() => setReq(null)}
          filter={t("musicPlaylistSearch")}
          sections={[
            {
              items: [
                {
                  label: t("musicNewPlaylist"),
                  icon: "plus",
                  onPress: () => {
                    setAsking(req);
                    setReq(null);
                  },
                },
              ],
            },
            ...(lists.data && addable(lists.data.items).length
              ? [
                  {
                    title: t("musicPlaylists"),
                    items: addable(lists.data.items).map((p) => ({
                      label: p.name,
                      sub:
                        !p.isOwner && p.shared
                          ? t("musicSharedBy", { name: p.owner?.name ?? "" })
                          : t("musicTracks", { n: p.trackCount }),
                      icon: "list" as const,
                      onPress: () => {
                        setReq(null);
                        void add(req, p);
                      },
                    })),
                  },
                ]
              : []),
          ]}
        />
      ) : null}
      {asking ? (
        <Dialog label={t("musicNewPlaylist")} onClose={() => setAsking(null)} onEnter={create}>
          <View style={{ gap: space[4], padding: space[6] }}>
            <Text role="heading" aria-level={2} style={type.t2}>
              {t("musicNewPlaylist")}
            </Text>
            <Field
              label={t("musicPlaylistName")}
              value={name}
              onChangeText={setName}
              autoFocus
              onSubmitEditing={create}
            />
            <View style={{ flexDirection: "row", gap: space[3], justifyContent: "flex-end" }}>
              <Button label={t("cancel")} variant="ghost" onPress={() => setAsking(null)} />
              <Button label={t("musicCreate")} primary disabled={!name.trim()} onPress={create} />
            </View>
          </View>
        </Dialog>
      ) : null}
    </>
  );
}
