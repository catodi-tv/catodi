// What Discover and Home share: the Discover page's one answer, the shelf of new releases, and a mix's card.
import type { Schemas } from "@catodi/client";
import { useQuery } from "@tanstack/react-query";
import { View } from "react-native";
import { type Album, api, call, type DiscoverScreen, type Mix, music, type Track } from "./api.ts";
import { type MixLike, mixFace, releaseDate } from "./home.ts";
import { lang, t } from "./i18n.ts";
import { MissingAlbumCard } from "./missing.tsx";
import { usePlayer } from "./player.tsx";
import { useMayRequest, useToast } from "./shell.tsx";
import { AlbumCard, GenCover, loaded, Shelf, SquareCard } from "./ui.tsx";

export const useDiscover = () =>
  useQuery({ queryKey: ["discover"], queryFn: () => music<DiscoverScreen>("GET", "/api/v1/me/discover") });

const OPEN: readonly Schemas["RequestStatus"][] = ["pending", "approved", "processing"];
/** The subjects of the person's open requests (the Requests page's own list). */
function useAsked(enabled: boolean) {
  const q = useQuery({
    queryKey: ["requests", "mine"],
    enabled,
    queryFn: () => call(api().GET("/api/v1/requests", { params: { query: { limit: 100 } } })),
  });
  return new Set((q.data?.items ?? []).filter((r) => OPEN.includes(r.status)).map((r) => r.subject));
}

/** Releases as a shelf: the library's own albums, and what it lacks to request once it is out. */
export function ReleaseShelf({
  label,
  items,
  width,
}: {
  label: string;
  items: DiscoverScreen["releases"];
  width: number;
}) {
  const may = useMayRequest("album");
  const asked = useAsked(may);
  const today = new Date().toISOString().slice(0, 10);
  return (
    <Shelf label={label}>
      {items.map((r) => {
        if (r.album) return <AlbumCard key={r.album.id} album={r.album as unknown as Album} width={width} />;
        const subject = r.subject ?? "";
        const soon = r.date > today;
        const year = r.date.slice(0, 4);
        // An old album's year is enough, as on its artist's page.
        const when = Number(year) < Number(today.slice(0, 4)) - 1 ? year : releaseDate(r.date, lang());
        return (
          <MissingAlbumCard
            key={subject}
            album={{ ...r, subject, year: null }}
            width={width}
            line={soon ? t("musicDiscoverComing", { date: when }) : `${when} · ${t("musicMissingTag")}`}
            asked={asked.has(subject)}
            ask={may && !soon}
          />
        );
      })}
    </Shelf>
  );
}

/** A mix's card. `tracks`: what it plays when the mix has them already (ListenBrainz' playlists), else its page's. */
export function MixCard({
  m,
  width,
}: {
  m: MixLike & { id: string; trackCount: number; tracks?: Track[] };
  width: number;
}) {
  const player = usePlayer();
  const toast = useToast();
  const face = mixFace(m, t);
  const h = loaded(player, toast, {
    title: face.title,
    ctx: { kind: "mix", id: m.id, title: face.title },
    tracks: async () => m.tracks ?? (await music<Mix & { tracks: Track[] }>("GET", `/api/v1/me/mixes/${m.id}`)).tracks,
  });
  return (
    <SquareCard
      hideTitle
      title={`${face.kicker}: ${face.title}`}
      meta={face.meta || t("musicTracks", { n: m.trackCount })}
      href={`/mix/${m.id}`}
      width={width}
      art={<GenCover kicker={face.kicker} title={face.title} ground={face.ground} size={width} />}
      onPlay={h.play}
      menu={{ label: t("musicCardMore", { title: face.title }), items: h.items }}
    />
  );
}
