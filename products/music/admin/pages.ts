// The admin pages in their groups, as the sidebar of board DeskAdmin shows them (spec.md). One list for the app's
// sidebar and its search, and for agents looking for the tool of a task. Each page names the setting areas it edits
// (`scan` takes `scan.*`) and the MCP tools that do its tasks; servers/music's admin test checks that every setting
// and every admin tool of the server is on a page. Page and group IDs are translated by the app (`adminPage.<id>`).
import type { Setting } from "@catodi/kernel";

type Page = { id: string; areas: string[]; tools: string[] };

export const ADMIN_GROUPS: { id: string; pages: Page[] }[] = [
  {
    id: "people",
    pages: [
      { id: "people", areas: [], tools: ["users", "user_manage", "user_access", "user_recovery_link", "invites"] },
      { id: "signIn", areas: ["auth"], tools: ["signin_test"] },
      { id: "agents", areas: [], tools: ["agent_connections"] },
      { id: "activity", areas: [], tools: ["activity_log"] },
    ],
  },
  {
    id: "library",
    pages: [
      { id: "library", areas: ["library"], tools: ["libraries", "library_manage", "library_scan"] },
      { id: "scans", areas: ["scan", "loudness"], tools: ["jobs", "job_manage"] },
      { id: "enrich", areas: ["enrich"], tools: ["music_enrich"] },
      {
        id: "health",
        areas: ["health"],
        tools: ["duplicates", "duplicate_resolve", "library_files", "music_health", "trash"],
      },
      { id: "lyrics", areas: ["lyrics"], tools: [] },
      { id: "podcasts", areas: ["podcasts"], tools: ["music_podcast_storage"] },
    ],
  },
  {
    id: "requests",
    pages: [{ id: "requests", areas: ["requests"], tools: ["request_targets", "request_targets_manage"] }],
  },
  {
    id: "system",
    pages: [
      { id: "server", areas: ["server"], tools: ["server_status", "settings", "settings_update", "secret_set"] },
      { id: "mail", areas: ["mail"], tools: ["mail_test"] },
      { id: "backups", areas: ["backup"], tools: ["backups", "backup_now", "state_merge"] },
      { id: "scrobbling", areas: ["scrobble", "lastfm", "listenbrainz"], tools: ["music_scrobbling"] },
      { id: "shares", areas: ["share"], tools: ["shares_admin"] },
      { id: "renderers", areas: [], tools: ["music_renderers", "music_sessions"] },
      { id: "logs", areas: [], tools: ["server_logs", "admin_pages"] },
    ],
  },
];

const area = (key: string) => key.slice(0, key.indexOf("."));

/**
 * The groups with each page's setting keys; with `q`, only the pages whose ID, setting keys, reasons, effects or tool
 * names contain it (case-insensitive), and on them only the matching settings when any match.
 */
export function adminPages(settings: readonly Setting[], q?: string) {
  const needle = q?.trim().toLowerCase();
  const hit = (...s: string[]) => !needle || s.some((x) => x.toLowerCase().includes(needle));
  return {
    groups: ADMIN_GROUPS.map((g) => ({
      id: g.id,
      pages: g.pages.flatMap((p) => {
        const own = settings.filter((s) => p.areas.includes(area(s.key)));
        const matching = own.filter((s) => hit(s.key, s.reason, s.effect));
        if (!hit(g.id, p.id, ...p.tools) && !matching.length) return [];
        return [{ id: p.id, settings: (matching.length ? matching : own).map((s) => s.key), tools: p.tools }];
      }),
    })).filter((g) => g.pages.length),
  };
}
