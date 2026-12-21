// Listening history (MUSIC-37): what the profile played, newest first, each with when.
import type { HistoryEntry, Track } from "../src/api";
import { t, when } from "../src/i18n";
import { TrackListPage } from "../src/tracklist";

export default function History() {
  return (
    <TrackListPage<HistoryEntry>
      title={t("musicHistory")}
      icon="history"
      path="/api/v1/me/history"
      trackOf={(h) => h.track as Track}
      keyOf={(h) => `${h.startedAt}:${h.track.id}`}
      extraOf={(h) => when(h.startedAt)}
      empty={t("musicHistoryEmpty")}
    />
  );
}
