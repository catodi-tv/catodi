// Admin (board DeskAdmin, "Scans and background tasks"): each library with its last scan and Scan now, the library's
// health in three counts, the way to the request targets, and the newest background jobs. Everything else an admin does has an MCP tool
// (docs/reference/mcp-tools.md). Admins only; everyone else is sent to settings.

import { jobLine, jobName, jobStateKey, spaceLine, spaceLow, tidyJobs } from "@catodi/account";
import { useEvents } from "@catodi/account-ui/events";
import type { Schemas } from "@catodi/client";
import { Badge, Button, color, radius, space, type } from "@catodi/ui-core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Redirect, router } from "expo-router";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { About, Backups } from "../../src/admin-system";
import { api, call, errorKey, music } from "../../src/api";
import { lang, t } from "../../src/i18n";
import { People } from "../../src/people";
import { useSession } from "../../src/session";
import { useToast } from "../../src/shell";
import { Failed, Head, Scroll, useOnce } from "../../src/ui";

type Scan = Schemas["ScanSummary"];
type Space = { libraryId: string; path: string; freeBytes: number; totalBytes: number };

/** A date and time in the person's language ("26 Nov 2026, 04:00"). */
const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString(lang(), { dateStyle: "medium", timeStyle: "short" }) : "";

const scanLine = (s: Scan | undefined) =>
  !s || s.state === "never"
    ? t("scanNever")
    : s.state === "queued" || s.state === "running"
      ? t("scanRunning")
      : s.state === "failed"
        ? t("scanFailed", { when: when(s.finishedAt) })
        : `${t("scanDone", { when: when(s.finishedAt) })} · ${t("musicScanFiles", { n: s.files })}${
            s.skipped ? ` · ${t("scanSkipped", { n: s.skipped })}` : ""
          }`;

export default function Admin() {
  const { width } = useWindowDimensions();
  const { me } = useSession();
  const toast = useToast();
  const qc = useQueryClient();
  const admin = me?.role === "admin";
  const libs = useQuery({
    queryKey: ["admin", "libraries"],
    enabled: admin,
    queryFn: () => call(api().GET("/api/v1/libraries")),
  });
  const jobs = useQuery({
    queryKey: ["admin", "jobs"],
    enabled: admin,
    queryFn: () => call(api().GET("/api/v1/jobs", { params: { query: {} } })),
    refetchInterval: 10_000,
  });
  const health = useQuery({
    queryKey: ["admin", "health"],
    enabled: admin,
    queryFn: () => music<{ counts: Record<string, number>; folders: Space[] }>("GET", "/api/v1/music-health"),
  });
  // A scan that ends (or a file that comes in) shows at once, not at the next poll.
  useEvents(["library.scanned", "library.changed"], () => qc.invalidateQueries({ queryKey: ["admin"] }), admin);
  if (me && !admin) return <Redirect href="/settings" />;
  const now = Date.now();
  const scan = async (lb: string) => {
    try {
      await call(api().POST("/api/v1/libraries/{lb}/scans", { params: { path: { lb } } }));
    } catch (e) {
      toast(t(errorKey(e)));
    }
    await qc.invalidateQueries({ queryKey: ["admin"] });
  };
  const counts = health.data?.counts;
  return (
    <Scroll width={width}>
      <Text role="heading" aria-level={1} style={[type.t1, { fontSize: width < 768 ? 26 : 30 }]}>
        {t("adminTitle")}
      </Text>
      <People />
      <View style={styles.group}>
        <Head title={t("musicAssistantTitle")} />
        {(["musicAssistantAsk1", "musicAssistantAsk2", "musicAssistantAsk3"] as const).map((k) => (
          <Text key={k} style={type.body}>
            {t(k)}
          </Text>
        ))}
        <Text style={type.meta}>{t("musicAdminMcp")}</Text>
      </View>
      <View style={styles.group}>
        <Head title={t("adminRequests")} />
        <Text style={type.meta}>{t("musicTargetsHint")}</Text>
        <View style={styles.row}>
          <Button label={t("targetsTitle")} variant="outline" onPress={() => router.push("/admin/requests")} />
        </View>
      </View>
      <View style={styles.group}>
        <Head title={t("musicScansAndJobs")} />
        {libs.error ? <Failed compact q={libs} /> : null}
        {libs.data && !libs.data.items.length ? <Text style={type.meta}>{t("librariesNoneBody")}</Text> : null}
        {libs.data?.items.map((lib) => (
          <LibraryRow
            key={lib.id}
            id={lib.id}
            name={lib.name}
            folders={health.data?.folders.filter((f) => f.libraryId === lib.id) ?? []}
            onScan={() => scan(lib.id)}
          />
        ))}
        {counts ? (
          <Text style={type.meta}>
            {t("musicHealthCounts", {
              untagged: counts.untagged ?? 0,
              art: counts["missing-art"] ?? 0,
              dup: counts.duplicate ?? 0,
            })}
          </Text>
        ) : null}
        {counts?.["playlist-entry"] ? (
          <Text style={type.meta}>{t("musicHealthPlaylistEntries", { n: counts["playlist-entry"] })}</Text>
        ) : null}
        {counts ? <Text style={type.meta}>{t("musicHealthAsk")}</Text> : null}
      </View>
      <View style={styles.group}>
        <Head title={t("musicJobs")} />
        {jobs.error ? <Failed compact q={jobs} /> : null}
        <View role="table" aria-label={t("musicJobs")}>
          <View role="row" style={styles.job}>
            <Text role="columnheader" style={[type.overline, styles.grow, { color: color.dust }]}>
              {t("musicJobKind")}
            </Text>
            <Text role="columnheader" style={[type.overline, { color: color.dust }]}>
              {t("musicJobState")}
            </Text>
          </View>
          {tidyJobs(jobs.data?.items ?? [])
            .slice(0, 30)
            .map((j) => (
              <View key={j.id} role="row" style={styles.job}>
                <View role="cell" style={styles.grow}>
                  <Text style={type.label} numberOfLines={1}>
                    {jobName(j.kind, lang())}
                  </Text>
                  <Text style={type.meta}>{jobLine(j, now, lang())}</Text>
                </View>
                <View role="cell">
                  <Badge label={t(jobStateKey(j.state))} kind={j.state === "running" ? "count" : "plain"} />
                </View>
              </View>
            ))}
        </View>
      </View>
      <Backups />
      <About />
    </Scroll>
  );
}

/** One library: its last scan (its own call, so the list shows at once), each folder's free space, and Scan now. */
function LibraryRow({
  id,
  name,
  folders,
  onScan,
}: {
  id: string;
  name: string;
  folders: Space[];
  onScan: () => Promise<void>;
}) {
  const { busy, once } = useOnce();
  const s = useQuery({
    queryKey: ["admin", "scan", id],
    queryFn: () => call(api().GET("/api/v1/libraries/{lb}/scan", { params: { path: { lb: id } } })),
    // Faster while it scans, so the line follows it.
    refetchInterval: (q) => (q.state.data?.state === "running" || q.state.data?.state === "queued" ? 3_000 : 10_000),
  });
  return (
    <View style={styles.row}>
      <View style={styles.grow}>
        <Text style={type.label}>{name}</Text>
        <Text style={type.meta}>{t("musicWatching", { scan: scanLine(s.data) })}</Text>
        {folders.map((f) => (
          <Text key={f.path} style={[type.meta, spaceLow(f) ? { color: color.danger } : null]}>
            {`${f.path} · ${spaceLine(f, lang())}${spaceLow(f) ? ` · ${t("healthFreeLow")}` : ""}`}
          </Text>
        ))}
      </View>
      {/* Only while its own press goes out: a running scan is answered instead of a second one (core/files). */}
      <Button label={t("scanNow")} variant="outline" disabled={busy} onPress={once(onScan)} />
    </View>
  );
}

const styles = StyleSheet.create({
  group: { gap: space[3], padding: space[4], borderRadius: radius.md, backgroundColor: color.ink2, maxWidth: 960 },
  row: { flexDirection: "row", alignItems: "center", gap: space[3], flexWrap: "wrap" },
  grow: { flex: 1, minWidth: 180, gap: 2 },
  job: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[3],
    minHeight: 52,
    borderBottomWidth: 1,
    borderBottomColor: color.line,
  },
});
