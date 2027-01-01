// The tracks MusicBrainz lists for an album that the library lacks (board DeskAlbum): dashed rows after the album's
// own, each with "Wünschen", which asks once more before it sends. Nothing shows without a match or when MusicBrainz cannot be asked.
import { Button, color, decorative, radius, space, type } from "@catodi/ui-core";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Image, StyleSheet, Text, View } from "react-native";
import { music } from "./api.ts";
import { t } from "./i18n.ts";
import { AskedBadge, useRequest } from "./requests.tsx";
import { useOnce } from "./ui.tsx";

type Missing = { subject: string; disc: number; number: number; name: string; durationMs: number | null };
const clock = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;

export function MissingTracks({ al }: { al: string }) {
  const q = useQuery({
    queryKey: ["album-missing", al],
    queryFn: () => music<{ items: Missing[] }>("GET", `/api/v1/music/albums/${al}/missing-tracks`),
    retry: false,
    staleTime: 3_600_000,
  });
  const items = q.data?.items ?? [];
  if (!items.length) return null;
  return (
    <View style={styles.box}>
      <Text role="heading" aria-level={2} style={[type.overline, { color: color.dust }]}>
        {t("musicNotInLibrary")}
      </Text>
      {items.map((m) => (
        <MissingRow key={m.subject} m={m} />
      ))}
    </View>
  );
}

function MissingRow({ m }: { m: Missing }) {
  const { asked, send } = useRequest(m.subject, "track");
  return (
    <View style={styles.row}>
      <Text style={[type.meta, styles.n]}>{m.number}</Text>
      <Text style={[type.body, styles.grow, { color: color.sand }]} numberOfLines={1}>
        {m.name}
      </Text>
      {m.durationMs ? <Text style={type.meta}>{clock(m.durationMs)}</Text> : null}
      {asked ? <AskedBadge status={asked} /> : <RequestButton onSend={send} />}
    </View>
  );
}

/**
 * "Wünschen" asks once more before it sends: an artist page shows many of them right under the owned albums, and a
 * stray click must not file a request (tour M27). The charts' "Request album" asks the same way.
 */
export function RequestButton({
  onSend,
  label = t("requestButton"),
  variant = "outline",
}: {
  onSend: () => unknown;
  label?: string;
  variant?: "outline" | "ghost";
}) {
  const [asking, setAsking] = useState(false);
  // Greyed while the request goes out: a second press sends nothing twice.
  const { busy, once } = useOnce();
  if (!asking) return <Button label={label} variant={variant} disabled={busy} onPress={() => setAsking(true)} />;
  return (
    <View style={styles.ask}>
      <Button
        label={t("musicRequestYes")}
        primary
        autoFocus
        onPress={() => {
          setAsking(false);
          void once(async () => onSend())();
        }}
      />
      <Button label={t("cancel")} variant="ghost" onPress={() => setAsking(false)} />
    </View>
  );
}

const styles = StyleSheet.create({
  ask: { flexDirection: "row", flexWrap: "wrap", gap: space[1] },
  box: { gap: space[2] },
  row: {
    minHeight: 52,
    flexDirection: "row",
    alignItems: "center",
    gap: space[3],
    paddingHorizontal: space[3],
    borderRadius: radius.sm,
    borderWidth: 1.5,
    borderStyle: "dashed",
    borderColor: color.line,
  },
  n: { width: 24, textAlign: "right" },
  ghost: {
    alignItems: "center",
    justifyContent: "center",
    padding: space[3],
    borderRadius: radius.sm,
    borderWidth: 1.5,
    borderStyle: "dashed",
    borderColor: color.line,
    backgroundColor: color.ink1,
  },
  front: { borderRadius: radius.sm },
  grow: { flex: 1, minWidth: 0 },
});

/** The artist's studio albums the library lacks (MusicBrainz), for people who may request. Nothing for an artist it
 *  does not know or when it cannot be asked. */
export function useMissingAlbums(ar: string, enabled: boolean) {
  const q = useQuery({
    queryKey: ["artist-missing", ar],
    enabled,
    retry: false,
    staleTime: 3_600_000,
    queryFn: () =>
      music<{ items: (MissingAlbum & { titleId: string | null })[] }>("GET", `/api/v1/music/artists/${ar}/albums`),
  });
  return (q.data?.items ?? []).filter((i) => !i.titleId);
}

type MissingAlbum = { subject: string; name: string; year: number | null; artist?: string; posterUrl?: string | null };

/** A card for an album the library lacks, beside the real ones: dashed, "missing", "Wünschen" (asks once more). Off its
 * artist's page it names the artist and shows the cover. */
export function MissingAlbumCard({
  album,
  width,
  line,
  asked = false,
  ask = true,
}: {
  album: MissingAlbum;
  width: number;
  /** Instead of the year and "missing". */
  line?: string;
  /** Requested already. */
  asked?: boolean;
  /** Whether it can be requested (an announced one not yet). */
  ask?: boolean;
}) {
  const mine = useRequest(album.subject, "album");
  const status = mine.asked ?? (asked ? "processing" : null);
  return (
    <View style={{ width, gap: space[1] }}>
      <View style={[styles.ghost, { width, height: width }]}>
        <Text style={[type.t3, { color: color.sand, textAlign: "center" }]} numberOfLines={3}>
          {album.name}
        </Text>
        {/* The Cover Art Archive's front, over the name, which shows where it has none. */}
        {album.posterUrl ? (
          <Image source={{ uri: album.posterUrl }} {...decorative} style={[StyleSheet.absoluteFill, styles.front]} />
        ) : null}
      </View>
      <Text style={type.label} numberOfLines={1}>
        {album.name}
      </Text>
      {album.artist ? (
        <Text style={type.meta} numberOfLines={1}>
          {album.artist}
        </Text>
      ) : null}
      <Text style={[type.meta, { color: color.requested }]} numberOfLines={1}>
        {line ?? [album.year, t("musicMissingTag")].filter(Boolean).join(" · ")}
      </Text>
      {status ? <AskedBadge status={status} /> : ask ? <RequestButton onSend={mine.send} /> : null}
    </View>
  );
}
