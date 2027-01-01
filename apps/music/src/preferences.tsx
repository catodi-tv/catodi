// Settings sections of W14.7 (boards DeskSettings, PhoneSettings, PhoneRooms): playback (levelling, gapless, crossfade, keep playing), the
// ListenBrainz and Last.fm connections, and the household's speakers (name, room, favourite, default, status in plain
// words, "Check again", Wake). Saved on the server; every device reads them.
import type { personal, playback } from "@catodi/contract/music";
import { Button, Choice, color, Field, Notice, Row, radius, Switch, space, type } from "@catodi/ui-core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Linking, StyleSheet, Text, View } from "react-native";
import type { z } from "zod";
import { useAction } from "./account.tsx";
import { errorKey, isWeb, music } from "./api.ts";
import { t, when } from "./i18n.ts";
import { lan } from "./lan.ts";
import { findHere, nativeSearch } from "./lan-native.ts";
import type { Renderer } from "./rooms.ts";
import { useSession } from "./session.tsx";
import { useToast } from "./shell.tsx";
import { checkAgain, speakerStatus } from "./speakers.ts";
import { Failed, ListSkeleton } from "./ui.tsx";

type Prefs = z.output<typeof playback.PlaybackPrefs>;
/** The crossfade lengths offered (seconds; the API takes any 0..12, as Spotify's and Apple Music's 1-12 s sliders). */
const CROSSFADE = [0, 3, 6, 9, 12] as const;
type Connection = z.output<typeof personal.Connection>;

export function PlaybackSettings() {
  const qc = useQueryClient();
  const prefs = useQuery({
    queryKey: ["music-playback"],
    queryFn: () => music<Prefs>("GET", "/api/v1/me/music-playback"),
  });
  const toast = useToast();
  // Shown at once; a refusal or no answer puts the setting back and says why.
  const save = async (patch: Partial<Prefs>) => {
    const before = prefs.data;
    qc.setQueryData(["music-playback"], { ...before, ...patch });
    try {
      qc.setQueryData(["music-playback"], await music<Prefs>("PATCH", "/api/v1/me/music-playback", patch));
    } catch (e) {
      qc.setQueryData(["music-playback"], before);
      toast(t(errorKey(e)));
    }
  };
  const p = prefs.data;
  return (
    <View style={styles.group}>
      <Text role="heading" aria-level={2} style={[type.overline, { color: color.dust }]}>
        {t("musicNavPlayback")}
      </Text>
      {p ? (
        <>
          <Choice
            label={`${t("musicLevelling")} · ${t("musicLevellingHint")}`}
            value={p.levelling}
            onChange={(levelling) => void save({ levelling })}
            options={[
              { value: "album", label: t("musicLevelAlbum") },
              { value: "track", label: t("musicLevelTrack") },
              { value: "off", label: t("musicLevelOff") },
            ]}
          />
          <Row
            title={t("musicGapless")}
            detail={t("musicGaplessHint")}
            end={<Switch label={t("musicGapless")} value={p.gapless} onChange={(gapless) => void save({ gapless })} />}
          />
          <Choice
            label={`${t("musicCrossfade")} · ${t("musicCrossfadeHint")}`}
            value={p.crossfade}
            onChange={(crossfade) => void save({ crossfade })}
            options={CROSSFADE.map((n) => ({ value: n, label: n ? t("playbackSeconds", { n }) : t("musicLevelOff") }))}
          />
          <Row
            title={t("musicKeepPlaying")}
            detail={t("musicKeepPlayingHint")}
            end={
              <Switch
                label={t("musicKeepPlaying")}
                value={p.keepPlaying}
                onChange={(keepPlaying) => void save({ keepPlaying })}
              />
            }
          />
        </>
      ) : prefs.error ? (
        <Failed compact q={prefs} />
      ) : (
        <ListSkeleton rows={2} />
      )}
    </View>
  );
}

const connErr = (c: Connection) =>
  c.lastError === "invalid-token"
    ? t("musicConnErrInvalid")
    : c.lastError === "unreachable"
      ? t("musicConnErrUnreachable")
      : c.lastError
        ? t("musicConnErrRejected")
        : null;

/** `lastfm`/`token`: what Last.fm's page sent the person back with (the settings route's query), finished once. */
export function Connections({ lastfm }: { lastfm?: { state: string; token: string } }) {
  const qc = useQueryClient();
  const act = useAction();
  const [token, setToken] = useState("");
  const accounts = (["listenbrainz", "lastfm"] as const).map((s) =>
    // biome-ignore lint/correctness/useHookAtTopLevel: a fixed pair, always the same two calls in the same order
    useQuery({ queryKey: ["account", s], queryFn: () => music<Connection>("GET", `/api/v1/me/accounts/${s}`) }),
  );
  const [lb, fm] = accounts.map((a) => a.data) as [Connection | undefined, Connection | undefined];
  const refresh = (s: string) => qc.invalidateQueries({ queryKey: ["account", s] });
  const finished = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: finishes the Last.fm sign-in once, when the page comes back with it
  useEffect(() => {
    if (!lastfm || finished.current) return;
    finished.current = true;
    void act.run(async () => {
      await music("POST", "/api/v1/me/accounts/lastfm/finish", lastfm);
      await refresh("lastfm");
    });
  }, [lastfm?.state]);
  const patch = (s: string, body: { scrobble: boolean }) =>
    act.run(async () => {
      await music("PATCH", `/api/v1/me/accounts/${s}`, body);
      await refresh(s);
    });
  const disconnect = (s: string) =>
    act.run(async () => {
      await music("DELETE", `/api/v1/me/accounts/${s}`);
      await refresh(s);
    });
  const row = (s: "listenbrainz" | "lastfm", name: string, c: Connection | undefined) =>
    c ? (
      <View style={styles.sub} key={s}>
        <Text style={type.label}>{name}</Text>
        {c.connected ? (
          <>
            <Text style={type.meta}>
              {[
                t("musicConnectedAs", { name: c.username ?? name }),
                c.pending ? t("musicScrobblePending", { n: c.pending }) : null,
                c.lastSentAt ? t("musicScrobbleLast", { when: when(c.lastSentAt) }) : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </Text>
            <Row
              title={t("musicScrobbleSend")}
              end={
                <Switch
                  label={t("musicScrobbleSend")}
                  value={c.scrobble}
                  onChange={(scrobble) => patch(s, { scrobble })}
                />
              }
            />
            <Notice text={connErr(c)} danger />
            <View style={styles.row}>
              <Button label={t("musicDisconnect")} variant="outline" onPress={() => disconnect(s)} />
            </View>
          </>
        ) : s === "listenbrainz" ? (
          <>
            <Field
              label={t("musicTokenLabel")}
              hint={t("musicTokenHint")}
              value={token}
              onChangeText={setToken}
              secureTextEntry
              autoCapitalize="none"
              autoComplete="off"
            />
            <View style={styles.row}>
              <Button
                label={t("musicConnect")}
                variant="outline"
                disabled={act.busy || token.trim().length < 8}
                onPress={() =>
                  act.run(async () => {
                    await music("PUT", "/api/v1/me/accounts/listenbrainz", { token: token.trim() });
                    setToken("");
                    await refresh(s);
                  })
                }
              />
            </View>
          </>
        ) : c.available ? (
          <View style={styles.row}>
            <Button
              label={t("musicConnect")}
              variant="outline"
              disabled={act.busy}
              onPress={() =>
                act.run(async () => {
                  const { url } = await music<{ url: string }>("POST", "/api/v1/me/accounts/lastfm/start");
                  if (isWeb) globalThis.location.href = url;
                  else await Linking.openURL(url);
                })
              }
            />
          </View>
        ) : (
          <Text style={type.meta}>{t("musicLastfmOff")}</Text>
        )}
      </View>
    ) : null;
  return (
    <View style={styles.group}>
      <Text role="heading" aria-level={2} style={[type.overline, { color: color.dust }]}>
        {t("musicConnectionsTitle")}
      </Text>
      <Text style={type.meta}>{t("musicConnectionsHint")}</Text>
      {row("listenbrainz", "ListenBrainz", lb)}
      {row("lastfm", "Last.fm", fm)}
      <Notice text={act.error} danger />
    </View>
  );
}

/** One speaker: its status and the household's name and room; favourite and default are the person's own. */
function Speaker({
  r,
  checked,
  onChange,
}: {
  r: Renderer;
  checked?: Parameters<typeof speakerStatus>[1];
  onChange(): void;
}) {
  const toast = useToast();
  const [name, setName] = useState(r.name);
  const [room, setRoom] = useState(r.room ?? "");
  const [mac, setMac] = useState(r.wakeMac ?? "");
  const [error, setError] = useState<string | null>(null);
  const status = speakerStatus(r, checked);
  const patch = async (
    body: Partial<{
      name: string;
      room: string | null;
      favourite: boolean;
      isDefault: boolean;
      wakeMac: string | null;
    }>,
  ) => {
    try {
      setError(null);
      await music("PATCH", `/api/v1/music/renderers/${r.id}`, body);
      onChange();
    } catch (e) {
      setError(t(errorKey(e)));
    }
  };
  const dirty =
    name.trim() !== r.name || room.trim() !== (r.room ?? "") || mac.trim().toLowerCase() !== (r.wakeMac ?? "");
  return (
    <View style={styles.sub}>
      <Text style={type.label}>{r.room ? `${r.room} · ${r.name}` : r.name}</Text>
      <Text style={[type.meta, { color: r.reachable || checked === "ok" ? color.cream : color.sand }]}>
        {t(status.key)}
      </Text>
      <View style={styles.pair}>
        <View style={styles.half}>
          <Field label={t("musicSpeakerName")} value={name} onChangeText={setName} maxLength={80} />
        </View>
        <View style={styles.half}>
          <Field label={t("musicSpeakerRoom")} value={room} onChangeText={setRoom} maxLength={40} />
        </View>
      </View>
      <Field
        label={t("musicSpeakerMac")}
        hint={t("musicSpeakerMacHint")}
        value={mac}
        onChangeText={setMac}
        autoCapitalize="none"
        maxLength={17}
      />
      <Row
        title={t("musicSpeakerFavourite")}
        end={
          <Switch
            label={t("musicSpeakerFavourite")}
            value={r.favourite}
            onChange={(favourite) => patch({ favourite })}
          />
        }
      />
      <Row
        title={t("musicSpeakerDefault")}
        end={
          <Switch label={t("musicSpeakerDefault")} value={r.isDefault} onChange={(isDefault) => patch({ isDefault })} />
        }
      />
      <Notice text={error} danger />
      <View style={styles.row}>
        <Button
          label={t("save")}
          variant="outline"
          disabled={!dirty || !name.trim()}
          onPress={() =>
            patch({ name: name.trim(), room: room.trim() || null, wakeMac: mac.trim().toLowerCase() || null })
          }
        />
        {status.canWake ? (
          <Button
            label={t("musicWake")}
            variant="outline"
            onPress={async () => {
              try {
                await music("POST", `/api/v1/music/renderers/${r.id}/wake`);
                toast(t("musicWakeSent"));
              } catch (e) {
                toast(t(errorKey(e)));
              }
            }}
          />
        ) : null}
      </View>
    </View>
  );
}

export function Speakers() {
  const qc = useQueryClient();
  const { me } = useSession();
  const list = useQuery({
    queryKey: ["renderers"],
    queryFn: () => music<{ items: Renderer[] }>("GET", "/api/v1/music/renderers"),
  });
  const [checking, setChecking] = useState(false);
  const [fresh, setFresh] = useState<Awaited<ReturnType<typeof checkAgain>>>(new Map());
  const items = list.data?.items ?? [];
  const reload = () => qc.invalidateQueries({ queryKey: ["renderers"] });
  const again = async () => {
    setChecking(true);
    try {
      // A phone first looks for speakers on its own network (new ones are added, found ones answer for real).
      const searched = await findHere().catch(() => false);
      const now = searched ? (await music<{ items: Renderer[] }>("GET", "/api/v1/music/renderers")).items : items;
      setFresh(
        await checkAgain(now, {
          lanOf: (id) => lan.get(id),
          report: (id, body) => music("PUT", `/api/v1/music/renderers/${id}`, body),
        }),
      );
      await reload();
    } finally {
      setChecking(false);
    }
  };
  void me;
  return (
    <View style={styles.group}>
      <Text role="heading" aria-level={2} style={[type.overline, { color: color.dust }]}>
        {t("musicSpeakersTitle")}
      </Text>
      {list.data && items.length === 0 ? <Text style={type.body}>{t("musicSpeakersNone")}</Text> : null}
      {items.map((r) => (
        <Speaker key={`${r.id}:${r.name}:${r.room}:${r.wakeMac}`} r={r} checked={fresh.get(r.id)} onChange={reload} />
      ))}
      {items.length || nativeSearch ? (
        <View style={styles.row}>
          <Button
            label={checking ? t("musicChecking") : t("musicCheckAgain")}
            variant="outline"
            disabled={checking}
            onPress={again}
          />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  group: { gap: space[3], padding: space[4], borderRadius: radius.md, backgroundColor: color.ink2, maxWidth: 640 },
  sub: { gap: space[2], paddingTop: space[2] },
  row: { flexDirection: "row", gap: space[3], flexWrap: "wrap" },
  pair: { flexDirection: "row", gap: space[3], flexWrap: "wrap" },
  half: { flex: 1, minWidth: 160 },
});
