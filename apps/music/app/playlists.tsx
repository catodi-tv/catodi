// Playlists (board PlaylistsDesk, answer 24): a grid of covers, "Neue Playlist" as the first tile (a name field right
// there), the profile's own and the household's shared ones after it. Opened with `?add=<track>` (a track menu on a
// page that cannot host the picker) tapping a playlist adds that track instead.
// ponytail: smart playlists are made by the MCP tool or the server's rules editor; the app opens and plays them.
import {
  Button,
  color,
  Field,
  Focusable,
  Icon,
  type PressState,
  radius,
  Skeleton,
  space,
  stateFill,
  type,
} from "@catodi/ui-core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { type Art, errorKey, music, type Page, type Track } from "../src/api";
import { minutes } from "../src/home";
import { t } from "../src/i18n";
import { usePlayer } from "../src/player";
import { PlaylistCover } from "../src/playlistcover";
import { key } from "../src/queue";
import { TabTitle, useToast } from "../src/shell";
import { Failed, loaded, Scroll, SquareCard, useOnce } from "../src/ui";

export type Playlist = {
  id: string;
  name: string;
  kind: "plain" | "smart" | "imported";
  /** Null for an imported playlist (a playlist file in the library). */
  owner: { id: string; name: string } | null;
  shared: boolean;
  collaborative: boolean;
  canEdit: boolean;
  isOwner: boolean;
  trackCount: number;
  durationMs: number;
  /** The first albums' covers, for the mosaic. */
  covers: Art[];
};

/** A playlist's tracks, for the card menu and the play button. */
export const playlistTracks = async (id: string) =>
  (await music<Page<{ track: Track }>>("GET", `/api/v1/me/playlists/${id}/items`, undefined, { limit: 200 })).items.map(
    (i) => i.track,
  );

/** The counts, then whose a shared playlist is or who one's own is shared with, and that everyone may edit it. */
export const playlistMeta = (p: Playlist) =>
  [
    t("musicTracks", { n: p.trackCount }),
    t("musicMinutes", { n: minutes([p.durationMs]) }),
    p.owner && !p.isOwner
      ? t("musicSharedBy", { name: p.owner.name })
      : p.shared && !p.collaborative
        ? t("musicSharedWithAll")
        : null,
    p.collaborative ? t("musicEveryoneEdits") : null,
  ]
    .filter(Boolean)
    .join(" · ");
const meta = (p: Playlist) =>
  [
    p.kind === "smart" ? t("musicSmartPlaylist") : p.kind === "imported" ? t("musicImportedPlaylist") : null,
    playlistMeta(p),
  ]
    .filter(Boolean)
    .join(" · ");

function PlaylistCard({ p, card }: { p: Playlist; card: number }) {
  const player = usePlayer();
  const toast = useToast();
  const h = loaded(player, toast, {
    title: p.name,
    ctx: { kind: "playlist", id: p.id, title: p.name },
    tracks: () => playlistTracks(p.id),
  });
  return (
    <SquareCard
      title={p.name}
      meta={meta(p)}
      href={`/playlist/${p.id}`}
      width={card}
      art={<PlaylistCover covers={p.covers} name={p.name} size={card} round={radius.md} />}
      onPlay={h.play}
      menu={{ label: t("musicCardMore", { title: p.name }), items: h.items }}
    />
  );
}

export default function Playlists() {
  const { add } = useLocalSearchParams<{ add?: string }>();
  const { width } = useWindowDimensions();
  const phone = width < 768;
  const toast = useToast();
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [naming, setNaming] = useState(false);
  const { busy, once } = useOnce();
  const q = useQuery({
    queryKey: ["playlists"],
    queryFn: () => music<{ items: Playlist[] }>("GET", "/api/v1/me/playlists"),
  });
  const items = (q.data?.items ?? []).filter((p) => !add || (p.canEdit && p.kind === "plain"));
  const card = phone ? Math.floor((width - 2 * space[4] - space[4]) / 2) : 176;
  const create = once(async () => {
    if (!name.trim()) return;
    try {
      const p = await music<Playlist>("POST", "/api/v1/me/playlists", {
        name: name.trim(),
        ...(add ? { items: [{ id: key(), trackId: add }] } : {}),
      });
      setName("");
      setNaming(false);
      qc.invalidateQueries({ queryKey: ["playlists"] });
      router.navigate(`/playlist/${p.id}` as never);
    } catch (e) {
      toast(t(errorKey(e)));
    }
  });
  const pick = once(async (p: Playlist) => {
    if (!add) return;
    try {
      const res = await music<{ repeats: number }>("POST", `/api/v1/me/playlists/${p.id}/edit`, {
        type: "add",
        items: [{ id: key(), trackId: add }],
      });
      qc.invalidateQueries({ queryKey: ["playlist", p.id] });
      qc.invalidateQueries({ queryKey: ["playlists"] });
      toast(t(res.repeats ? "musicAddedAgain" : "musicAddedTo", { name: p.name }));
      router.back();
    } catch (e) {
      toast(t(errorKey(e)));
    }
  });
  return (
    <Scroll width={width}>
      <TabTitle title={add ? t("musicAddToPlaylist") : t("musicPlaylists")} />
      {q.error ? <Failed compact q={q} /> : null}
      <View style={[styles.grid, { gap: phone ? space[4] : space[6] }]}>
        <View style={{ width: card, gap: 6 }}>
          {naming ? (
            <View style={[styles.newTile, { width: card, height: card, padding: space[3] }]}>
              <Field
                label={t("musicPlaylistName")}
                value={name}
                onChangeText={setName}
                autoFocus
                onSubmitEditing={create}
              />
              <Button label={t("musicCreate")} primary disabled={busy || !name.trim()} onPress={create} />
            </View>
          ) : (
            <Focusable
              accessibilityRole="button"
              aria-label={t("musicNewPlaylist")}
              onPress={() => setNaming(true)}
              style={(s: PressState) => [
                styles.newTile,
                { width: card, height: card, backgroundColor: stateFill(color.ink2, color.cream, s) },
              ]}
            >
              <Icon name="plus" size={32} tint={color.amber} />
              <Text style={type.label}>{t("musicNewPlaylist")}</Text>
            </Focusable>
          )}
        </View>
        {q.isPending
          ? // The cards' shape (cover and name), so they land where they wait.
            Array.from({ length: phone ? 3 : 5 }, (_, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: placeholders
              <View key={i} aria-hidden style={{ width: card, gap: 6 }}>
                <Skeleton style={{ width: card, height: card, borderRadius: radius.md }} />
                <Skeleton style={{ width: card * 0.6, height: 16, borderRadius: radius.xs }} />
              </View>
            ))
          : null}
        {items.map((p) =>
          add ? (
            <Focusable
              key={p.id}
              accessibilityRole="button"
              aria-label={p.name}
              onPress={() => pick(p)}
              style={{ width: card, gap: 6, borderRadius: radius.md }}
            >
              <PlaylistCover covers={p.covers} name={p.name} size={card} round={radius.md} />
              <Text style={type.label} numberOfLines={2}>
                {p.name}
              </Text>
            </Focusable>
          ) : (
            <PlaylistCard key={p.id} p={p} card={card} />
          ),
        )}
      </View>
    </Scroll>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: "row", flexWrap: "wrap" },
  newTile: {
    alignItems: "center",
    justifyContent: "center",
    gap: space[2],
    borderRadius: radius.md,
    boxShadow: `inset 0 0 0 1.5px ${color.line}`,
  },
});
