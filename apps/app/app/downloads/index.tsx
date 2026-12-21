// Downloads, in the lists language (W6.6): what is on this device (play, remove) and what the server still prepares for it (state, progress,
// cancel). Without the server the app opens here (src/route.ts) and lists the device's downloads only.
import { Button, Empty, Notice, Page, Section, space } from "@catodi/ui-core";
import { useQueries, useQuery } from "@tanstack/react-query";
import { router, useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";
import { View } from "react-native";
import { api, call, serverBase } from "../../src/api";
import { device } from "../../src/device";
import {
  type Asked,
  cancelDownload,
  type Download,
  forget,
  resumeDownload,
  savingProgress,
  useMySaved,
  useRecords,
  useWho,
} from "../../src/downloads";
import { t } from "../../src/i18n";
import { artUrl } from "../../src/library";
import { BackTo, ThumbRow } from "../../src/listparts";
import { bytesText, ours } from "../../src/offline";
import { OfflineItem } from "../../src/offline-player";
import { useScope } from "../../src/query";
import { useSession } from "../../src/session";
import { Confirm, Failed } from "../../src/ui";

const ERRORS = {
  "source-missing": "dlFailedMissing",
  "prepare-failed": "dlFailedPrepare",
  "too-large": "dlFailedLarge",
} as const;

function stateText(d: Download, a: Asked | undefined): string {
  if (a?.error) return t("dlFailedDevice");
  if (a?.paused) return t("dlTilePaused");
  if (d.state === "queued") return t("dlQueued", { n: d.queuePosition ?? 1 });
  if (d.state === "preparing") return t("dlPreparing", { pct: Math.round((d.progress ?? 0) * 100) });
  if (d.state === "failed") return t(ERRORS[d.error ?? "prepare-failed"]);
  const p = savingProgress(d.id);
  return p === null ? t("dlReady") : t("dlSaving", { pct: Math.round(p * 100) });
}

export default function Downloads() {
  const { dl } = useLocalSearchParams<{ dl?: string }>();
  return dl ? <OfflineItem dl={dl} /> : <List />;
}

function List() {
  const { status, me } = useSession();
  const online = status === "ready" && !!me;
  const scope = useScope();
  const records = useRecords();
  const saved = useMySaved();
  const pending = useQuery({
    queryKey: [...scope, "downloads"],
    queryFn: () => call(api().GET("/api/v1/downloads")),
    enabled: online,
    // Polled while one is not ready (spec "States"); the runner brings ready ones onto the device.
    refetchInterval: (q) => (q.state.data?.items.some((d) => d.state !== "failed") ? 5000 : false),
  });
  // A download asked before this sign-in (its record went with the sign-out) is named from the server (AND-18).
  const unnamed = (pending.data?.items ?? []).filter((d) => !records.asked[d.id]).map((d) => d.itemId);
  const named = useQueries({
    queries: [...new Set(unnamed)].map((it) => ({
      queryKey: [...scope, "dl-name", it],
      queryFn: () => call(api().GET("/api/v1/screens/player/{it}", { params: { path: { it } } })),
      staleTime: Number.POSITIVE_INFINITY,
    })),
  });
  const names = new Map(
    named.flatMap((q) =>
      q.data
        ? [[q.data.item.id, { name: q.data.item.name, titleName: q.data.titleName, poster: q.data.item.still?.url }]]
        : [],
    ),
  );
  const posters = useSavedPosters(saved);
  // The server lists the person's; one asked here by another profile is that one's.
  const who = useWho();
  const waiting = (pending.data?.items ?? []).filter(
    (d) => records.saved[d.id]?.state !== "saved" && ours(records.asked[d.id] ?? {}, serverBase(), who),
  );
  const cancel = async (dl: string) => {
    await cancelDownload(dl);
    void pending.refetch();
  };
  const retry = async (dl: string) => {
    await resumeDownload(dl).catch(() => {});
    void pending.refetch();
  };

  return (
    <Page title={t("dlList")} top={online ? <BackTo to="/" /> : <Notice text={t("dlOffline")} />}>
      {!saved.length && !waiting.length ? <Empty title={t("dlNone")} body={t("dlNoneBody")} /> : null}
      {saved.length ? (
        <Section title={t("dlOnDevice")}>
          <View style={{ gap: space[2] }}>
            {saved.map((s) => (
              <ThumbRow
                key={s.id}
                image={posters[s.id] ?? null}
                title={s.name === s.titleName ? s.titleName : `${s.titleName} · ${s.name}`}
                detail={
                  s.state === "saved"
                    ? bytesText(s.bytes)
                    : t("dlSaving", { pct: Math.round((savingProgress(s.id) ?? 0) * 100) })
                }
                onPress={
                  s.state === "saved" ? () => router.push({ pathname: "/downloads", params: { dl: s.id } }) : undefined
                }
                end={<Confirm label={t("dlRemove")} ask={t("dlRemoveAsk")} onConfirm={() => void forget(s.id)} />}
              />
            ))}
          </View>
        </Section>
      ) : null}
      {waiting.length ? (
        <Section title={t("dlWaiting")}>
          <View style={{ gap: space[2] }}>
            {waiting.map((d) => {
              const a = records.asked[d.id];
              const named = a ?? names.get(d.itemId);
              return (
                <ThumbRow
                  key={d.id}
                  image={named?.poster ? artUrl(named.poster, serverBase()) : null}
                  title={
                    named
                      ? named.name === named.titleName
                        ? named.titleName
                        : `${named.titleName} · ${named.name}`
                      : ""
                  }
                  detail={[stateText(d, a), d.estimateBytes ? bytesText(d.estimateBytes) : null]
                    .filter(Boolean)
                    .join(" · ")}
                  end={
                    (d.state === "failed" && d.error !== "source-missing") || a?.error || a?.paused ? (
                      <Button label={a?.paused ? t("dlResume") : t("retry")} onPress={() => void retry(d.id)} />
                    ) : (
                      <Button label={t("cancel")} onPress={() => void cancel(d.id)} />
                    )
                  }
                />
              );
            })}
          </View>
        </Section>
      ) : null}
      <Failed of={pending} />
    </Page>
  );
}

/** The posters saved on the device (data URLs), read once per download. */
function useSavedPosters(saved: { id: string; poster: boolean }[]) {
  const [posters, setPosters] = useState<Record<string, string>>({});
  const want = saved.filter((s) => s.poster).map((s) => s.id);
  const key = want.join(",");
  // biome-ignore lint/correctness/useExhaustiveDependencies: reads again when the set of downloads changes
  useEffect(() => {
    for (const id of want)
      void device
        .readText(id, "poster")
        .then((p) => p && setPosters((m) => (m[id] ? m : { ...m, [id]: p })))
        .catch(() => {});
  }, [key]);
  return posters;
}
