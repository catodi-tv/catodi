// A title page (boards DeskFilm, DeskFilmSticky, PhoneFilm, DeskSeries, PhoneSeries): the backdrop under the Back bar
// with the title pages' strong veil (text never on the bare picture), poster, title, facts line, the one amber play
// button (resume point or next-up episode), My list, "Laden" (not on TV, with the download flag), share and
// "More"; the overview and the collection link; the LanguageTable (copies and editions, or a series' coverage, and a
// dashed row per language that can be requested, which opens the request panel); a series' season tabs and episode
// rows with their menus; then the cast and crew row, "Mehr wie das" and the collection's box set; the TMDB and IMDb
// notices. On phone the actions sit as tiles under the play button (PhoneFilm). Scrolled past the hero on desktop and
// tablet, the sticky title bar takes the top bar's place.
import { copyText } from "@catodi/account-ui";
import type { Schemas } from "@catodi/client";
import { decodeCeiling, subtitleRow, versionOptions } from "@catodi/lang/streams";
import {
  Backdrop,
  Badge,
  BoxSet,
  Button,
  backPlace,
  barGlass,
  color,
  Empty,
  EpisodeRow,
  gutter,
  Icon,
  isTV,
  LanguageTable,
  type MenuAt,
  type MenuItem,
  MenuPopover,
  maxContent,
  Notice,
  Picture,
  RowFocus,
  radius,
  Skeleton,
  space,
  Tabs,
  titleType,
  tvSafe,
  type,
} from "@catodi/ui-core";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import { type ComponentRef, type ReactNode, useCallback, useMemo, useRef, useState } from "react";
import { ScrollView, Share, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AddTo } from "../../src/addto";
import { api, call, errorKey, isWeb, serverBase } from "../../src/api";
import { type DownloadOffer, DownloadSheet, mayDownload } from "../../src/downloads";
import { lang, t } from "../../src/i18n";
import { artUrl, langName } from "../../src/library";
import { clock, rowParams, unplayable } from "../../src/player";
import { QualityPick, qualityParam } from "../../src/quality-pick";
import { useScope } from "../../src/query";
import { PlayOnTvSheet, useTvs } from "../../src/remote";
import { againProblems, canRequest, subjectOf, targetFor } from "../../src/requests";
import { RequestAgain, RequestButtons, useTargets, WishButton } from "../../src/requests-ui";
import { useSeasonItems, useTitleScreen } from "../../src/screens";
import { useSession } from "../../src/session";
import { ShareSheet } from "../../src/share";
import {
  ageLabel,
  boxSetText,
  castAndCrew,
  endsLine,
  episodeMarks,
  episodeView,
  factsLine,
  languageRows,
  type Mark,
  markWatched,
  originalNameOf,
  partialLang,
  progressOf,
  requestLang,
  seasonEmptyNote,
  seasonLabel,
  seriesPlay,
  shownRow,
  shownSeasons,
  timeLeft,
} from "../../src/title";
import {
  ActionTile,
  CastRow,
  CollectionLink,
  DownloadButton,
  MyListToggle,
  RelatedRow,
  ReportContent,
  StickyBar,
} from "../../src/titleparts";
import { toast } from "../../src/toast";
import { Failed, Gone, goBack, useBarCover, useBarOverHero, useBarScroll, useRowReveal } from "../../src/ui";
import { deviceProfile } from "../play/[it]";

type Item = Schemas["Item"];
type Panel = "share" | "add" | "report" | "tv" | "again" | null;

const play = (it: string, extra: Record<string, string>) =>
  router.push({ pathname: "/play/[it]", params: { it, ...extra } });

/** The phone's Back row (README build default 7): Back's edge on the 16px gutter, 16px under the safe area. */
const phoneBar = (width: number, safeTop: number) => {
  const at = backPlace(width);
  return { top: safeTop + at.top, left: at.left, right: at.left };
};

/** Puts the sticky title bar in the top bar's place while it is mounted. */
function Cover({ children }: { children: ReactNode }) {
  useBarCover(children);
  return null;
}

/** The page's measures by width (the boards): backdrop height and where the text starts under it. */
function layout(width: number, top: number, movie: boolean) {
  const phone = width < 768;
  // Three columns (poster, text, languages) need room: at 1024 the text column was 192px, so they start at 1200.
  const wide = width >= 1200;
  return {
    phone,
    wide,
    pad: isTV ? tvSafe.x : gutter(width),
    backdropH: phone ? (movie ? 360 : 340) : wide ? (movie ? 640 : 620) : 520,
    // Phone: under the 52px header row 48px down; desktop: under the 88px bar (DeskFilm 230, DeskSeries 96 more).
    top: phone ? top + 48 + 52 + (movie ? 150 : 130) : movie ? (wide ? 318 : 240) : 184,
  };
}

export default function Title() {
  // The season picked is in the URL (?season=2), so a reload or a shared link keeps it (V17).
  const { ti, season: seasonParam } = useLocalSearchParams<{ ti: string; season?: string }>();
  const { me } = useSession();
  const scope = useScope();
  const queries = useQueryClient();
  const season = seasonParam && /^\d+$/.test(seasonParam) ? Number(seasonParam) : undefined;
  const setSeason = (n: number) => router.setParams({ season: String(n) });
  const screen = useTitleScreen(ti, season);
  // The default season (cached): the Play button must not vanish while an empty season is shown.
  const first = useTitleScreen(ti, undefined);
  const [picked, setPicked] = useState<string | null>(null);
  // The Version row's pick on this visit (a file of `copy`); else the profile's remembered one (owner, 13 Dec 2026).
  const [vTapped, setVTapped] = useState<{ copy: string; id: string } | null>(null);
  // The Quality picked here: for the playback Play starts only (owner, 7 Dec), never the kept choice.
  const [quality, setQuality] = useState<number | null | undefined>(undefined);
  const [asking, setAsking] = useState<{ lang: string; rest: boolean } | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  // "Request again" from an episode's menu: that episode only.
  const [againEp, setAgainEp] = useState<{ season: number; episode: number } | null>(null);
  // "Download this episode" from an episode's menu: the season's offer for that episode only (AND-7).
  const [dlEp, setDlEp] = useState<DownloadOffer | null>(null);
  const [menuAt, setMenuAt] = useState<MenuAt | null>(null);
  const moreRef = useRef<ComponentRef<typeof View>>(null);
  const [all, setAll] = useState(false);
  // Back from the player: draw again (a copy it found unplayable is greyed out) and read the screen again (its
  // resume point and next episode); the first focus is the screen's own first read.
  const [, redraw] = useState(0);
  const back = useRef(false);
  // The latest scope and title through a ref: the focus effect itself runs once per focus, never per render.
  const reread = useRef(() => {});
  reread.current = () => void queries.invalidateQueries({ queryKey: [...scope, "screen", "title", ti] });
  // Back on the web the browser puts the scroll back without a scroll event: the bar and the sticky title bar are
  // decided from the offset as it is then (VAPP-12: the floating Back sat over the season tabs).
  const scroller = useRef<ComponentRef<typeof ScrollView>>(null);
  const rescroll = useRef(() => {});
  useFocusEffect(
    useCallback(() => {
      if (back.current && isWeb) requestAnimationFrame(() => rescroll.current());
      if (back.current) reread.current();
      back.current = true;
      redraw((n) => n + 1);
    }, []),
  );
  useBarOverHero();
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const s = screen.data;
  const kind = s?.title.kind;
  const shown = s?.season;
  const rest = useSeasonItems(ti, shown?.number ?? 0, all && !!shown && shown.total > shown.items.length);
  const targets = useTargets(canRequest(me));
  // Play on TV: the button shows while one of the account's TVs is on.
  const tvs = useTvs(30_000);
  const refresh = useMutation({
    mutationFn: () => call(api().POST("/api/v1/titles/{ti}/refresh", { params: { path: { ti } } })),
  });
  // "Als gesehen markieren": the film or the whole series, one episode, or a season up to an episode.
  // At once (`markWatched`): the page changes before the server answers, and back with the reason when it refuses.
  const mark = useMutation({
    mutationFn: async ({ to, watched }: { to: Mark | null; watched: boolean }) => {
      await markWatched(queries, scope, { ti, to, watched }, () =>
        to && "item" in to
          ? call(
              api().POST("/api/v1/me/play-states/{it}/watched", {
                params: { path: { it: to.item } },
                body: { watched },
              }),
            )
          : call(
              api().POST("/api/v1/me/titles/{ti}/watched", {
                params: { path: { ti } },
                body: { watched, ...(to ? { season: to.season, upTo: to.upTo } : {}) },
              }),
            ),
      );
      return watched;
    },
    onSuccess: (watched) => toast(t(watched ? "markedWatched" : "markedUnwatched")),
    onError: (e) => toast(t(errorKey(e)), true),
  });
  // One mark at a time: a second tap while the first is on its way sends nothing.
  const markOnce = (v: { to: Mark | null; watched: boolean }) => {
    if (!mark.isPending) mark.mutate(v);
  };
  const m = layout(width, insets.top, kind !== "series");
  // The page's text starts on the backdrop, so the top bar turns glass once that text reaches it (no words under a
  // see-through bar); once the hero's bottom, and with it the play button, passed under the bar, desktop and tablet
  // show the sticky title bar in its place.
  const bar = useBarScroll(m.top);
  const y = useRef(0);
  const reveal = useRowReveal(y, (to) => scroller.current?.scrollTo({ y: to, animated: true }));
  const [stuck, setStuck] = useState(false);
  const sticky = !m.phone && !isTV;
  // The Quality pick: no class above what this device decodes (an A10 iPad: 1080).
  const ceiling = useMemo(() => decodeCeiling(deviceProfile().video), []);
  const onScroll = (e: { nativeEvent: { contentOffset: { y: number } } }) => {
    bar.onScroll(e);
    y.current = e.nativeEvent.contentOffset.y;
    setStuck(barGlass(e.nativeEvent.contentOffset.y, insets.top + 72, m.backdropH));
  };
  rescroll.current = () => {
    const node = (
      scroller.current as unknown as { getScrollableNode?: () => HTMLElement | null } | null
    )?.getScrollableNode?.();
    if (node) onScroll({ nativeEvent: { contentOffset: { y: node.scrollTop } } });
  };

  // One answer carries the resume point, the next episode and the watchlist state, so "Start over", the progress
  // line and the list label never change after the page painted; coming back keeps the last answer while it reloads.
  if (!s) {
    const gone = (screen.error as { status?: number } | null)?.status === 404;
    if (gone) return <Gone title={t("titleGone")} body={t("titleGoneBody")} />;
    return (
      <ScrollView style={styles.page}>
        <View role="main">
          <View style={[styles.backdrop, { height: m.backdropH }]}>
            <Backdrop uri={null} phone={m.phone} title />
          </View>
          {m.phone ? (
            <View style={[styles.bar, phoneBar(width, insets.top)]}>
              <Button label={t("back")} icon="back" iconOnly variant="glass" onPress={goBack} />
            </View>
          ) : null}
          <View style={[styles.col, { paddingTop: m.top, paddingHorizontal: m.pad, maxWidth: 760 + 2 * m.pad }]}>
            {gone ? (
              <Empty title={t("titleGone")} body={t("titleGoneBody")} />
            ) : screen.error ? (
              <Failed of={screen} />
            ) : (
              // From the first frame (no 300 ms wait): the page slides in with its skeleton, never blank.
              <View style={styles.col} aria-label={t("loading")}>
                <Skeleton delay={0} style={{ height: m.phone ? 40 : 76, width: "70%", borderRadius: radius.sm }} />
                <Skeleton delay={0} style={{ height: 20, width: "50%", borderRadius: radius.xs }} />
                <Skeleton delay={0} style={{ height: 52, width: m.phone ? "100%" : 220, borderRadius: radius.pill }} />
              </View>
            )}
          </View>
        </View>
      </ScrollView>
    );
  }

  const { phone, wide, pad } = m;
  const title = s.title;
  const name = title.name;
  const movie = title.kind === "movie";
  const subject = subjectOf(title.kind, title.externalIds.tmdb);
  const may = (l: string) => !!subject && canRequest(me) && !!targetFor(targets.data?.items ?? [], title.kind, l);
  const rows = languageRows(s, t, may);
  const here = rows.filter((r) => !r.request);
  const current = shownRow(
    s,
    here.map((r) => r.key),
    picked,
  );
  const copy = movie ? (s.copies.find((c) => c.id === current) ?? null) : null;
  const versions = copy
    ? versionOptions(copy.versions, copy.audioLanguage, vTapped?.copy === copy.id ? vTapped.id : s.defaults.versionId)
    : [];
  const vOn = versions.find((v) => v.on)?.id || "";
  const playFile = copy?.versions.find((v) => v.id === vOn) || copy?.versions[0];
  const pickVersion = (id: string) => {
    if (!copy) return;
    setVTapped({ copy: copy.id, id });
    // Remembered for the profile; not remembered (offline): this visit still plays it.
    void call(
      api().PUT("/api/v1/me/titles/{ti}/version", { params: { path: { ti } }, body: { versionId: id || null } }),
    ).then(
      () => reread.current(),
      () => {},
    );
  };
  // Subtitles (owner, 13 Dec 2026): read-only chips smaller than the Audio rows, the screen's languages first (as the TV).
  const subs = copy
    ? subtitleRow(
        copy.subtitleLanguages,
        s.languages.map((l) => l.lang),
      )
    : null;
  // What Play starts in, when there is a choice (C1-11 on the TV: a pick says what it changes).
  const playsIn = here.length > 1 ? (here.find((r) => r.key === current)?.title ?? null) : null;
  const seriesLang = movie ? null : current;
  const copyLang = movie ? (copy?.audioLanguage ?? null) : seriesLang;
  const partial = partialLang(s, seriesLang, may);
  // "Request again" for what the library has, in the language shown (owner: requesting again is always possible).
  const againOk = (episodes: boolean) =>
    !!subject &&
    canRequest(me) &&
    here.length > 0 &&
    againProblems(targets.data?.items ?? [], title.kind, copyLang, episodes).length > 0;
  const episodes: Item[] = all && rest.data ? rest.data.items : (shown?.items ?? []);
  const next = s.nextUp;
  const played = new Map(((all && rest.data?.played) || shown?.played || []).map((p) => [p.itemId, p]));
  const kidsOk = me?.profile?.kidsMaxAge == null;
  const shareable = movie && kidsOk && !me?.locked && s.copies.length > 0;
  const backdrop = title.backdrop ? artUrl(title.backdrop.url, serverBase()) : null;
  const poster = title.poster ? artUrl(title.poster.url, serverBase()) : null;
  const box = s.collection;

  // The play button: a film's resume point, a series' next-up episode.
  const ps = movie ? s.playState : null;
  const resume = movie && ps && !ps.watched ? progressOf(ps.positionMs, ps.durationMs) : null;
  const ep = movie
    ? null
    : seriesPlay(next, episodes.some((e) => e.available) ? episodes : (first.data?.season?.items ?? []), t);
  const progress = movie
    ? resume && ps?.durationMs
      ? { value: resume, left: timeLeft(ps.positionMs, ps.durationMs, t) }
      : null
    : next && progressOf(next.positionMs, next.durationMs) && next.positionMs && next.durationMs
      ? { value: next.positionMs / next.durationMs, left: timeLeft(next.positionMs, next.durationMs, t) }
      : null;
  // Only a tapped language row goes with Play, as the person's pick; else the player's default wins (the memory).
  const rowParam: Record<string, string> = {
    ...rowParams(movie, picked, current),
    ...qualityParam(quality),
    // A picked version goes with its copy, so the player starts that copy (picked or not) with that file.
    ...(copy && vOn ? { copy: copy.id, version: vOn } : {}),
  };
  const startOver = movie && copy && resume ? () => play(copy.itemId, { ...rowParam, start: "0" }) : null;

  const copyLink = () => {
    const url = isWeb ? location.href : `${serverBase()}/title/${ti}`;
    if (isWeb && !navigator.share) void copyText(url).then((ok) => toast(ok ? t("linkCopied") : url));
    else void Share.share({ url, message: url }).catch(() => {});
  };
  const toggle = (p: Panel) => setPanel(panel === p ? null : p);
  const addTo = movie || !!me?.flags.manageCollections;
  // "More": mark watched and the admin's tools; Add to and Report too where the page has no buttons for them.
  const more: MenuItem[] = [
    movie && ps?.watched
      ? { label: t("markUnwatched"), icon: "check", onPress: () => markOnce({ to: null, watched: false }) }
      : { label: t("markWatched"), icon: "check", onPress: () => markOnce({ to: null, watched: true }) },
    ...(phone
      ? []
      : [
          ...(addTo ? [{ label: t("addToTitle"), icon: "plus" as const, onPress: () => toggle("add") }] : []),
          { label: t("contentReport"), icon: "flag" as const, onPress: () => toggle("report") },
          ...(againOk(false)
            ? [{ label: t("requestAgain"), icon: "wish" as const, onPress: () => toggle("again") }]
            : []),
        ]),
    // A TV has no clipboard or share sheet worth a link; its guest share is the QR (ATV-22a).
    ...(isTV ? [] : [{ label: t("titleCopyLink"), icon: "share" as const, onPress: copyLink }]),
    ...(me?.role === "admin"
      ? [
          {
            label: t("identifyTitle"),
            icon: "search" as const,
            onPress: () => router.push({ pathname: "/admin/identify/[ti]", params: { ti } }),
          },
          { label: t("titleRefresh"), icon: "info" as const, onPress: () => refresh.mutate() },
        ]
      : []),
  ];
  const openMenu = () =>
    moreRef.current?.measureInWindow((x, y, w, h) => setMenuAt({ x: x + w, y: y + h + space[1], from: "button" }));

  // Play on TV (products/video/remote): what the Play button plays, on one of the account's TVs that are on.
  const tvItem = movie ? (copy?.itemId ?? null) : (ep?.item.id ?? null);
  const tvOn = !!tvItem && (tvs.data?.items.length ?? 0) > 0;

  // Share and "More": beside the buttons, on phone up in the header (PhoneFilm).
  const icons = (
    <>
      {tvOn ? (
        <Button
          label={t("remotePlayOn")}
          icon="cast"
          iconOnly
          variant="glass"
          large={!phone}
          onPress={() => toggle("tv")}
        />
      ) : null}
      {shareable ? (
        <Button
          label={t("shareTitle")}
          icon="share"
          iconOnly
          variant="glass"
          large={!phone}
          onPress={() => toggle("share")}
        />
      ) : null}
      <View ref={moreRef}>
        <Button label={t("titleMore")} icon="more" iconOnly variant="glass" large={!phone} onPress={openMenu} />
      </View>
    </>
  );

  // The play button: big under the title, at the bar's size in the sticky title bar (DeskFilmSticky).
  const playAction = movie
    ? copy
      ? {
          label: resume && ps ? t("playFrom", { time: clock(ps.positionMs) }) : t("play"),
          disabled: unplayable.has(copy.id),
          onPress: () => play(copy.itemId, { ...rowParam, start: String(resume && ps ? ps.positionMs : 0) }),
        }
      : null
    : ep
      ? {
          label: ep.label,
          disabled: false,
          onPress: () => play(ep.item.id, { ...rowParam, start: String(ep.positionMs) }),
        }
      : null;
  const primary = playAction ? <Button {...playAction} icon="play" primary large glow autoFocus /> : null;
  // Quality before the picture (owner, 6 Dec): a film's file names its own class; a series offers every class.
  const picture = movie ? copy?.versions[0]?.streams.find((x) => x.kind === "video") : undefined;
  const qualityPick = playAction ? (
    <QualityPick
      width={picture?.width ?? null}
      height={picture?.height ?? null}
      ceiling={ceiling}
      large={!phone}
      cap={quality}
      onPick={setQuality}
    />
  ) : null;
  const playsLine = playsIn ? (
    <Text style={[type.caption, { color: color.sand }]}>{t("titlePlaysIn", { lang: playsIn })}</Text>
  ) : null;
  const stickyPlay = playAction ? <Button {...playAction} icon="play" primary /> : null;

  const progressLine = progress ? (
    <View style={[styles.progress, phone && { maxWidth: undefined }]}>
      <View style={[styles.grow, styles.track]}>
        <View style={[styles.fill, { width: `${Math.round(progress.value * 100)}%` }]} />
      </View>
      <Text style={[type.caption, { color: color.sand }]}>{progress.left}</Text>
    </View>
  ) : null;

  // "Laden" wherever the device can keep files (phones, tablets and browsers, whose OPFS keeps them; never a TV),
  // decided by the platform, not the width (VAPP-30), and only where the person may download: the film's copy in
  // the picked language, or the season shown.
  const download: DownloadOffer | null =
    !isTV && mayDownload(me)
      ? {
          titleId: ti,
          titleName: name,
          poster: title.poster?.url ?? null,
          items: movie
            ? copy
              ? [{ id: copy.itemId, name: title.name }]
              : []
            : episodes
                .filter((e) => e.available)
                .map((e) => ({ id: e.id, name: e.number != null ? `${e.number}. ${e.name}` : e.name })),
          copyId: copy?.id,
          copyLang,
          originalLang: title.originalLanguage,
          audioLangs: movie
            ? [
                ...new Set(
                  copy?.versions[0]?.streams.flatMap((x) => (x.kind === "audio" && x.language ? [x.language] : [])) ??
                    [],
                ),
              ]
            : [...new Set(episodes.flatMap((e) => e.langs))],
        }
      : null;

  // Desktop: one row of pills (DeskFilm). Phone: the play button across the width, then tiles (PhoneFilm).
  const actions = phone ? (
    <>
      <View style={styles.col8}>
        {primary}
        {qualityPick}
        {playsLine}
        {progressLine}
      </View>
      <View style={styles.tiles}>
        <MyListToggle ti={ti} on={s.onList} tile />
        {startOver && copy ? (
          <ActionTile label={t("playStartOver")} icon="rew" onPress={startOver} disabled={unplayable.has(copy.id)} />
        ) : null}
        {shareable ? <ActionTile label={t("shareShort")} icon="share" onPress={() => toggle("share")} /> : null}
        {download ? <DownloadButton offer={download} tile /> : null}
      </View>
    </>
  ) : (
    <View style={styles.col10}>
      <View style={[styles.actions, isTV && styles.actionsTv]}>
        {primary}
        {qualityPick}
        {startOver && copy ? (
          <Button
            label={t("playStartOver")}
            variant="glass"
            large
            disabled={unplayable.has(copy.id)}
            onPress={startOver}
          />
        ) : null}
        <MyListToggle ti={ti} on={s.onList} />
        {download ? <DownloadButton offer={download} tile={false} /> : null}
        {icons}
      </View>
      {playsLine}
      {progressLine}
    </View>
  );

  const shareSheet =
    panel === "share" ? (
      <ShareSheet key={current ?? ""} copies={copy ? [copy] : s.copies} onClose={() => setPanel(null)} />
    ) : panel === "tv" && tvItem ? (
      <PlayOnTvSheet
        itemId={tvItem}
        copyId={movie ? rowParam.copy : undefined}
        title={name}
        onClose={() => setPanel(null)}
      />
    ) : null;
  const panels =
    panel === "add" || panel === "report" || panel === "again" || refresh.isSuccess || refresh.error ? (
      <View style={styles.panel}>
        {panel === "add" ? <AddTo ti={ti} itemId={movie ? (s.copies[0]?.itemId ?? null) : null} /> : null}
        {panel === "report" ? (
          <ReportContent ti={ti} itemId={copy?.itemId} copyId={copy?.id} onClose={() => setPanel(null)} />
        ) : null}
        {panel === "again" && subject ? (
          <RequestAgain
            key={`${copyLang}-${shown?.number}`}
            subject={subject}
            kind={title.kind}
            lang={copyLang}
            season={movie ? undefined : shown?.number}
          />
        ) : null}
        {panel === "add" || panel === "again" ? (
          <Button label={t("done")} variant="ghost" onPress={() => setPanel(null)} />
        ) : null}
        <Notice
          text={refresh.isSuccess ? t("titleRefreshQueued") : refresh.error ? t(errorKey(refresh.error)) : null}
          danger={!!refresh.error}
        />
      </View>
    ) : null;

  // "2004 · 2 Std. 7 Min. · endet um 23:54": the age rating is a badge beside the line, the end time follows the
  // resume point (what is left of the film).
  // The copy shown plays: its file's length, not the catalogue's (VAPP-17, a Special Edition runs 17 min longer).
  const runtimeMs = copy?.versions[0]?.durationMs || title.runtimeMs;
  const left = movie ? (resume && ps?.durationMs ? ps.durationMs - ps.positionMs : runtimeMs) : null;
  const ends = endsLine(left, Date.now(), lang(), t);
  const facts = [
    ...factsLine(s, t, lang(), phone, runtimeMs).filter((f) => f !== title.certification),
    ends,
    // A film marked watched says so on its page, as an episode row does (VAPP-36).
    ps?.watched ? t("episodeWatched") : null,
  ].filter(Boolean);
  const original = originalNameOf(title);
  const head = (
    <View style={phone ? styles.col8 : styles.col10}>
      <Text role="heading" aria-level={1} style={titleType(name, phone)}>
        {name}
      </Text>
      {original ? (
        <Text style={[type.caption, { color: color.dust }]}>{t("titleOriginalName", { name: original })}</Text>
      ) : null}
      {title.tagline && movie && !phone ? (
        <Text style={[type.bodyLg, styles.tagline, { color: color.sand }]}>{title.tagline}</Text>
      ) : null}
      <View style={styles.facts}>
        {title.certification ? (
          <View>
            <Badge label={ageLabel(title.certification, t)} />
          </View>
        ) : null}
        <Text style={[phone ? type.caption : type.body, { color: color.sand }]}>{facts.join(" · ")}</Text>
      </View>
    </View>
  );

  const overview = title.overview ? (
    <Text
      // bodyLg has no TV size: on a TV it read smaller than the episodes' overviews under it (ATV-22).
      style={[
        isTV ? type.body : type.bodyLg,
        phone && styles.phoneOverview,
        !movie && !phone && { color: color.sand },
        { maxWidth: isTV ? 1040 : 720 },
      ]}
    >
      {title.overview}
    </Text>
  ) : null;
  const unmatched = !title.matched ? <Notice text={t("titleUnmatched")} /> : null;
  const inCollection = box && !phone ? <CollectionLink box={box} /> : null;

  const languages = rows.length ? (
    // TV: narrower, so the film's actions (TV-sized, "…" last) stay on one row beside it (IOS-10).
    <View style={[styles.languages, wide && { width: isTV ? 300 : movie ? 380 : 360 }]} aria-label={t("titleAudio")}>
      <Text style={[type.overline, { color: color.sand }]}>{t("titleAudio")}</Text>
      <LanguageTable
        label={t("titleLanguagePick")}
        rows={rows}
        value={current}
        onSelect={(k) => {
          setPicked(k);
          setAsking(null);
        }}
        onRequest={(k) => {
          const l = requestLang(k);
          setAsking(l && asking?.lang !== l ? { lang: l, rest: false } : null);
        }}
        note={here.length > 1 || title.kind === "series" ? t("titleProgressShared") : undefined}
      />
      {subs ? (
        <>
          <Text style={[type.overline, { color: color.sand }]}>{t("titleSubtitlesRow")}</Text>
          {subs.shown.length ? (
            <View style={styles.subs} role="list" aria-label={t("titleSubtitlesRow")}>
              {subs.shown
                .map((l) => langName(l))
                .concat(subs.more ? [`+${subs.more}`] : [])
                .map((n) => (
                  <View key={n} role="listitem" style={styles.sub}>
                    <Text style={[type.caption, { color: color.sand }]}>{n}</Text>
                  </View>
                ))}
            </View>
          ) : (
            <Text style={[type.caption, { color: color.sand }]}>{t("titleSubtitlesNone")}</Text>
          )}
        </>
      ) : null}
      {versions.length ? (
        <>
          <Text style={[type.overline, { color: color.sand }]}>{t("titleVersion")}</Text>
          <LanguageTable
            label={t("titleVersion")}
            rows={versions.map((v) => ({
              key: v.id,
              title: v.label ?? t("titleVersionAuto"),
              detail: v.label ? "" : t("titleVersionAutoDetail"),
            }))}
            value={vOn}
            onSelect={pickVersion}
            onRequest={() => {}}
          />
        </>
      ) : null}
      {/* The file Play opens below the media root (as the TV's title page); admins only, C1-8. */}
      {playFile?.path && !isTV ? (
        <Text selectable style={[type.caption, { color: color.dust }]}>
          {[playFile.folder, playFile.path].filter(Boolean).join("/")}
        </Text>
      ) : null}
      {partial && !asking ? (
        <Button
          label={t("requestRest", { lang: langName(partial) })}
          icon="plus"
          variant="outline"
          onPress={() => setAsking({ lang: partial, rest: true })}
        />
      ) : null}
      {asking && subject ? (
        <View style={styles.sheet} aria-label={t("requestIn", { lang: langName(asking.lang) })}>
          <Text style={type.t3}>{langName(asking.lang)}</Text>
          <Text style={[type.body, { color: color.sand }]}>
            {asking.rest
              ? t("titleCoverage", {
                  n: s.languages.find((l) => l.lang === asking.lang)?.items ?? 0,
                  of: s.languages.find((l) => l.lang === asking.lang)?.of ?? 0,
                  lang: langName(asking.lang),
                })
              : t("titleLangNone", { lang: langName(asking.lang) })}
          </Text>
          <RequestButtons
            key={asking.lang}
            subject={subject}
            kind={title.kind}
            langs={[asking.lang]}
            label={() => t(asking.rest ? "requestRest" : "requestIn", { lang: langName(asking.lang) })}
          />
          <Button label={t("cancel")} variant="ghost" onPress={() => setAsking(null)} />
        </View>
      ) : null}
    </View>
  ) : null;

  const shownSummary = s.seasons.find((x) => x.number === shown?.number);
  const emptyNote = shownSummary ? seasonEmptyNote(shownSummary, Date.now(), lang(), t) : null;
  const tabs = shownSeasons(s.seasons, shown?.number, Date.now(), lang(), t);
  const shownTab = tabs.find((x) => x.number === shown?.number);
  const seasonList =
    !movie && tabs.length ? (
      <View style={[styles.grow, styles.episodes]} aria-label={t("titleSeasons")}>
        <View style={styles.seasonHead}>
          <Tabs
            label={t("titleSeasons")}
            arrows={{ back: t("rowBack"), next: t("rowNext") }}
            items={tabs.map((x) => ({
              label: seasonLabel(x, t),
              current: x.number === shown?.number,
              onPress: () => {
                setAll(false);
                setSeason(x.number);
              },
            }))}
          />
          {shown && shown.total > 1 ? (
            <Text style={[type.body, { color: color.sand }]}>
              {[
                // TV: the remote may be on another season; this says which one the list shows.
                isTV && tabs.length > 1 && shownTab ? seasonLabel(shownTab, t) : null,
                t("titleEpisodeCount", { n: shown.total }),
              ]
                .filter(Boolean)
                .join(" · ")}
            </Text>
          ) : null}
        </View>
        {shown && shown.total === 0 ? (
          <View style={styles.emptySeason}>
            <Icon name="history" size={32} tint={color.amber} />
            <View style={styles.grow}>
              <Text style={type.t3}>{emptyNote?.title ?? t("titleSeasonEmpty")}</Text>
              {emptyNote ? <Text style={[type.body, { color: color.sand }]}>{emptyNote.body}</Text> : null}
            </View>
            {emptyNote && subject && shown.number > 0 ? (
              <WishButton
                subject={subject}
                kind="series"
                season={shown.number}
                label={t("seasonWish", { n: shown.number })}
              />
            ) : null}
          </View>
        ) : null}
        <View style={styles.epList}>
          {episodes.map((e) => {
            const v = episodeView(e, next, seriesLang, t, played.get(e.id));
            const marks = episodeMarks(e, t, v.watched);
            const items: MenuItem[] = marks.map((x) => ({
              label: x.label,
              icon: "check" as const,
              onPress: () => markOnce({ to: x.mark, watched: x.watched }),
            }));
            if (e.available && e.season != null && e.number != null && againOk(true)) {
              const at = { season: e.season, episode: e.number };
              items.push({ label: t("requestAgain"), icon: "wish" as const, onPress: () => setAgainEp(at) });
            }
            const one = download?.items.find((x) => x.id === e.id);
            if (download && one)
              items.push({
                label: t("dlEpisode"),
                icon: "download" as const,
                onPress: () => setDlEp({ ...download, items: [one] }),
              });
            return (
              <EpisodeRow
                key={e.id}
                still={e.still ? artUrl(e.still.url, serverBase()) : null}
                progress={v.progress}
                kicker={v.kicker}
                title={v.title}
                meta={v.meta}
                overview={e.overview}
                next={v.next}
                missing={v.missing}
                onPress={() => play(e.id, { ...rowParam, start: String(v.startMs) })}
                menu={items.length ? { label: t("episodeMore", { name: v.title }), items } : undefined}
              />
            );
          })}
        </View>
        {dlEp ? <DownloadSheet offer={dlEp} onClose={() => setDlEp(null)} /> : null}
        {againEp && subject ? (
          <View style={styles.panel}>
            <RequestAgain
              key={`${againEp.season}-${againEp.episode}`}
              subject={subject}
              kind="series"
              lang={copyLang}
              episode={againEp}
            />
            <Button label={t("done")} variant="ghost" onPress={() => setAgainEp(null)} />
          </View>
        ) : null}
        {shown && shown.total > episodes.length ? (
          <Button label={t("seasonAll", { n: shown.total })} onPress={() => setAll(true)} disabled={all} />
        ) : null}
      </View>
    ) : null;

  // The sticky title bar's short line: "2019 · 112 Min. · Deutsch".
  const stickyLine = [
    title.year,
    movie && title.runtimeMs ? t("minutes", { n: Math.round(title.runtimeMs / 60000) }) : null,
    copyLang ? langName(copyLang) : null,
  ]
    .filter(Boolean)
    .join(" · ");

  // Below the page's head: the cast row (bleeding to the right edge like Home's rows), then the box set (desktop) or
  // the collection row (phone).
  const boxText = box ? boxSetText(box, t) : null;
  const below = (
    <View style={{ paddingLeft: pad, gap: phone ? space[8] : space[12] }}>
      <CastRow people={castAndCrew(title.cast, title.crew, t)} />
      <RelatedRow ti={ti} />
      {box && boxText ? (
        phone ? (
          <View style={{ paddingRight: pad }}>
            <CollectionLink box={box} row />
          </View>
        ) : (
          <View style={styles.col} aria-label={t("titleCollection")}>
            <Text role="heading" aria-level={2} style={type.section}>
              {t("titleCollection")}
            </Text>
            <BoxSet
              title={box.name}
              meta={boxText.meta}
              watched={boxText.watched}
              posters={box.posters.map((p) => (p ? artUrl(p.url, serverBase()) : null))}
              href={`/collections/${box.id}`}
              onPress={() => router.push({ pathname: "/collections/[co]", params: { co: box.id } })}
            />
          </View>
        )
      ) : null}
    </View>
  );

  let body: ReactNode;
  if (movie && !phone) {
    body = (
      <View style={[styles.row, { gap: wide ? 48 : space[6] }]}>
        <View style={[styles.poster, { width: wide ? 260 : 200 }]}>
          <Picture uri={poster} ratio={2 / 3} title={name} />
        </View>
        <View style={[styles.grow, styles.col, { maxWidth: wide ? undefined : 640, paddingTop: 40 }]}>
          {head}
          {actions}
          {shareSheet}
          {panels}
          {overview}
          {inCollection}
          {unmatched}
          {wide ? null : languages}
        </View>
        {wide ? <View style={{ paddingTop: 40 }}>{languages}</View> : null}
      </View>
    );
  } else if (!phone) {
    body = (
      <>
        {/* DeskSeries: the poster beside the title, as on a film page (README "Films and series apart"). */}
        <View style={[styles.row, { gap: wide ? 48 : space[6] }]}>
          <View style={[styles.poster, { width: wide ? 240 : 200 }]}>
            <Picture uri={poster} ratio={2 / 3} title={name} />
          </View>
          {/* Wide: no cap, so Play, Quality, My list and "…" stay on one row (the overview keeps its own 720). */}
          <View style={[styles.grow, styles.col16, { maxWidth: wide ? undefined : 760, paddingTop: 24 }]}>
            {head}
            {overview}
            {inCollection}
            <View style={{ marginTop: space[2] }}>{actions}</View>
            {shareSheet}
            {panels}
            {unmatched}
          </View>
        </View>
        <View style={[wide ? styles.row : styles.col, { gap: 48, marginTop: 72 }]}>
          {seasonList}
          {languages}
        </View>
      </>
    );
  } else {
    body = (
      <View style={styles.col16}>
        {head}
        {actions}
        {shareSheet}
        {movie ? overview : null}
        {unmatched}
        {languages}
        {seasonList}
      </View>
    );
  }

  return (
    <RowFocus.Provider value={isTV ? reveal : null}>
      <ScrollView
        ref={scroller}
        style={styles.page}
        contentContainerStyle={{ paddingBottom: space[8] }}
        onScroll={onScroll}
        scrollEventThrottle={bar.scrollEventThrottle}
      >
        {sticky && stuck ? (
          <Cover>
            <StickyBar ti={ti} onList={s.onList} name={name} line={stickyLine} poster={poster} play={stickyPlay} />
          </Cover>
        ) : null}
        <View role="main">
          <View style={[styles.backdrop, { height: m.backdropH }]}>
            <Backdrop uri={backdrop} phone={phone} title />
          </View>
          {phone ? (
            <View style={[styles.bar, phoneBar(width, insets.top)]}>
              <Button label={t("back")} icon="back" iconOnly variant="glass" onPress={goBack} />
              <View style={styles.icons}>{icons}</View>
            </View>
          ) : null}
          {/* One column at most maxContent wide, centred: the body no longer stops short of the header's edge (V8). */}
          <View style={{ width: "100%", maxWidth: maxContent + 2 * pad, alignSelf: "center" }}>
            <View style={{ paddingTop: m.top, paddingHorizontal: pad }}>{body}</View>
            <View style={{ marginTop: phone ? space[8] : movie ? 72 : 64 }}>{below}</View>
            <View style={[styles.col16, { paddingHorizontal: pad, marginTop: phone ? space[8] : space[12] }]}>
              {phone ? (
                <View style={styles.col8}>
                  {addTo ? (
                    <Button label={t("addToTitle")} icon="plus" variant="outline" onPress={() => toggle("add")} />
                  ) : null}
                  <Button label={t("contentReport")} icon="flag" variant="ghost" onPress={() => toggle("report")} />
                  {againOk(false) ? (
                    <Button label={t("requestAgain")} icon="wish" variant="ghost" onPress={() => toggle("again")} />
                  ) : null}
                  {panels}
                </View>
              ) : null}
              <Text style={[type.caption, { color: color.dust }]}>
                {[t("tmdbNotice"), title.imdbRating ? t("imdbNotice") : null].filter(Boolean).join(" ")}
              </Text>
            </View>
          </View>
        </View>
        <MenuPopover label={t("titleMore")} sections={[{ items: more }]} at={menuAt} onClose={() => setMenuAt(null)} />
      </ScrollView>
    </RowFocus.Provider>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  backdrop: { position: "absolute", top: 0, left: 0, right: 0, overflow: "hidden" },
  bar: { position: "absolute", zIndex: 5, flexDirection: "row", justifyContent: "space-between" },
  icons: { flexDirection: "row", gap: space[2] },
  row: { flexDirection: "row", alignItems: "flex-start" },
  col: { gap: space[5] },
  col16: { gap: space[4] },
  col10: { gap: 10 },
  col8: { gap: space[2] },
  facts: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space[2] },
  grow: { flex: 1, minWidth: 0 },
  tagline: { fontStyle: "italic" },
  phoneOverview: { fontSize: 16, lineHeight: 24 },
  poster: { borderRadius: radius.md, boxShadow: "0 24px 60px rgba(0,0,0,0.6)", flexShrink: 0 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: space[3] },
  actionsTv: { gap: space[4] },
  tiles: { flexDirection: "row", gap: space[2] },
  progress: { flexDirection: "row", alignItems: "center", gap: space[3], maxWidth: 420 },
  panel: { gap: space[3], padding: space[4], borderRadius: radius.lg, backgroundColor: color.ink1 },
  languages: { gap: space[3] },
  subs: { flexDirection: "row", flexWrap: "wrap", gap: isTV ? space[3] : space[1] },
  sub: {
    height: isTV ? 48 : 24,
    paddingHorizontal: isTV ? 20 : space[2],
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: color.line,
    justifyContent: "center",
  },
  sheet: { gap: space[3], padding: space[4], borderRadius: radius.lg, backgroundColor: color.ink2 },
  episodes: { gap: space[5] },
  seasonHead: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[3],
  },
  track: { height: 4, borderRadius: 2, backgroundColor: color.line },
  fill: { height: 4, borderRadius: 2, backgroundColor: color.amber },
  epList: { gap: space[1] },
  emptySeason: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space[4],
    padding: space[6],
    borderRadius: radius.lg,
    backgroundColor: color.ink2,
  },
});
