// Play on TV (products/video/remote/spec.md). The phone: which of the account's TVs are on, the "Play on TV" sheet and
// the commands. The Android TV build: the long poll that opens the player when a phone plays something here.
import type { Schemas } from "@catodi/client";
import { type Delivered, listen } from "@catodi/client/remote";
import { Button, color, isTV, Notice, type } from "@catodi/ui-core";
import { useQuery } from "@tanstack/react-query";
import { router, usePathname } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Text } from "react-native";
import { api, call, errorKey } from "./api.ts";
import { t } from "./i18n.ts";
import { Sheet } from "./listparts.tsx";
import { useScope } from "./query.tsx";
import { useSession } from "./session.tsx";
import { toast } from "./toast.ts";

export type TvCommand = Schemas["TvCommand"];

/** The account's TVs that are on; polled every `everyMs` while shown. Never on a TV. */
export function useTvs(everyMs: number, enabled = true) {
  const scope = useScope();
  return useQuery({
    queryKey: [...scope, "remote-tvs"],
    queryFn: () => call(api().GET("/api/v1/remote/tvs")),
    enabled: enabled && !isTV,
    refetchInterval: everyMs,
    staleTime: 0,
  });
}

export const sendTv = (deviceId: string, command: TvCommand) =>
  call(api().POST("/api/v1/remote/commands", { body: { deviceId, command } }));

/**
 * "Play on TV": the TVs that are on; picking one plays `itemId` there (the copy when the person picked one) and opens
 * the remote. From the player (`replace`) the remote takes the player's place, so this device stops.
 */
export function PlayOnTvSheet(p: {
  itemId: string;
  copyId?: string;
  title: string;
  replace?: boolean;
  onClose: () => void;
}) {
  const tvs = useTvs(3000);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const items = tvs.data?.items ?? [];
  const pick = (tv: Schemas["RemoteTv"]) => {
    setBusy(true);
    setError(null);
    sendTv(tv.id, { action: "play", itemId: p.itemId, ...(p.copyId ? { copyId: p.copyId } : {}) }).then(
      () => {
        p.onClose();
        const to = { pathname: "/remote/[dv]" as const, params: { dv: tv.id, title: p.title } };
        if (p.replace) router.replace(to);
        else router.push(to);
      },
      (e) => {
        setBusy(false);
        setError(t(errorKey(e)));
      },
    );
  };
  return (
    <Sheet title={t("remotePlayOn")} onClose={p.onClose}>
      {items.length ? (
        items.map((tv) => (
          <Button key={tv.id} label={tv.name} icon="tv" large disabled={busy} onPress={() => pick(tv)} />
        ))
      ) : (
        <Text style={[type.body, { color: color.sand }]}>{tvs.isPending ? t("loading") : t("remoteNoTvs")}</Text>
      )}
      <Notice text={error} danger />
    </Sheet>
  );
}

/** The Android TV build's commands for the open player (pause, resume, seek, stop). */
export const tvCommands = new Set<(c: TvCommand) => void>();

/**
 * The Android TV build: holds the long poll while someone is signed in with a profile. A phone's play opens the
 * player (replacing one that plays) at the resume point, with the phone's copy, and says where it came from.
 */
export function RemoteListener() {
  const { me, signOut } = useSession();
  const path = usePathname();
  const here = useRef(path);
  here.current = path;
  const on = isTV && !!me?.profile;
  useEffect(() => {
    if (!on) return;
    return listen(
      (since, signal) => call(api(0).GET("/api/v1/remote/wait", { params: { query: { since } }, signal })),
      (d: Delivered) => {
        const c = d.command;
        if (c.action !== "play") {
          for (const f of tvCommands) f(c);
          return;
        }
        const to = {
          pathname: "/play/[it]" as const,
          params: { it: c.itemId, start: "resume", ...(c.copyId ? { copy: c.copyId, pick: "once" } : {}) },
        };
        if (here.current.startsWith("/play/")) router.replace(to);
        else router.push(to);
        toast(d.from ? t("remoteStartedFrom", { name: d.from }) : t("remoteStarted"));
      },
      undefined,
      undefined,
      () => void signOut(), // a revoked session: forget the token and show sign-in
    );
  }, [on, signOut]);
  return null;
}
