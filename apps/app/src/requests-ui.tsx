// The requests queries and the parts several screens share (boards WishesDesk, QueueDesk): the Mine / To decide
// switch (with the managers' badge), one request as a card with its RequestStatus, a section heading, and the
// request buttons of a title. Logic in requests.ts. No push (D6): open screens poll.
import {
  Button,
  Chip,
  Chips,
  Choice,
  color,
  Dialog,
  Field,
  isTV,
  Notice,
  Picture,
  RequestStatus,
  radius,
  space,
  Tabs,
  type,
} from "@catodi/ui-core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { router, usePathname } from "expo-router";
import { type ComponentRef, type ReactNode, useRef, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { ApiError, api, call, errorKey } from "./api.ts";
import { Pills } from "./cards.tsx";
import { lang, t } from "./i18n.ts";
import { langName } from "./library.ts";
import { useScope } from "./query.tsx";
import {
  AGAIN,
  type AgainProblem,
  againProblems,
  ago,
  canManage,
  canRequest,
  episodeList,
  episodeParts,
  POLL_MS,
  type Request,
  requestAtOnce,
  requestLangs,
  requestSteps,
  type SheetScope,
  sheetBody,
  sheetLang,
  statusText,
  targetFor,
  targetOfLang,
} from "./requests.ts";
import { useSession } from "./session.tsx";
import { toast } from "./toast.ts";
import { Failed } from "./ui.tsx";

/** The enabled targets the caller may request from (empty for kids and people without the flag). */
export function useTargets(enabled: boolean) {
  const scope = useScope();
  return useQuery({
    queryKey: [...scope, "requests", "targets"],
    queryFn: () => call(api().GET("/api/v1/request-targets")),
    enabled,
    staleTime: 5 * 60_000,
  });
}

/** Requests, newest change first: `mine`, or everyone's (managers), with these statuses (comma-separated). */
export function useRequests(q: { status?: string; mine: boolean }, enabled = true) {
  const scope = useScope();
  return useQuery({
    queryKey: [...scope, "requests", "list", q.status ?? "", q.mine],
    queryFn: () =>
      call(
        api().GET("/api/v1/requests", {
          params: { query: { status: q.status, mine: q.mine ? "true" : "false", limit: 100 } },
        }),
      ),
    enabled,
    refetchInterval: POLL_MS,
  });
}

/** Managers: the badge (pending) and how many failed. */
export function useRequestCounts(enabled: boolean) {
  const scope = useScope();
  return useQuery({
    queryKey: [...scope, "requests", "counts"],
    queryFn: () => call(api().GET("/api/v1/requests/counts")),
    enabled,
    refetchInterval: POLL_MS * 2,
  });
}

/** Runs a request call, then every requests query loads again (lists, counts, the home row). */
export function useRequestAction<A>(fn: (a: A) => Promise<unknown>) {
  const qc = useQueryClient();
  const scope = useScope();
  return useMutation({
    mutationFn: fn,
    onSettled: () => qc.invalidateQueries({ queryKey: [...scope, "requests"] }),
  });
}

/**
 * One "Wünschen" button for a film (or one season of a series) the library lacks: the profile's language decides the
 * target. Hidden when the person may not request or no target takes the kind. Answers with a toast, then stays done.
 */
export function WishButton({
  subject,
  kind,
  season,
  label = t("requestButton"),
}: {
  subject: string;
  kind: "movie" | "series";
  season?: number;
  label?: string;
}) {
  const { me } = useSession();
  const targets = useTargets(canRequest(me));
  const create = useRequestAction(() =>
    call(api().POST("/api/v1/requests", { body: { subject, ...(season == null ? {} : { seasons: [season] }) } })),
  );
  if (!canRequest(me) || !targets.data?.items.some((x) => x.enabled && x.kind === kind)) return null;
  return (
    <Button
      label={label}
      variant="outline"
      disabled={create.isPending || create.isSuccess}
      onPress={() =>
        create.mutate(undefined, {
          onSuccess: (r) => toast(t("requestMade", { status: statusText(r as Request, t) })),
          onError: (e) => toast(t(errorKey(e)), true),
        })
      }
      testID={`wish-${season ?? "title"}`}
    />
  );
}

/** Mine and, for managers, the queue with its badge, as the board's segmented switch (the shell's bar is the way back). */
export function RequestTabs() {
  const path = usePathname();
  const { me } = useSession();
  const counts = useRequestCounts(canManage(me));
  const n = counts.data?.pending ?? 0;
  const items = [
    { label: t("requestsMine"), current: path === "/requests", onPress: () => router.replace("/requests") },
  ];
  if (canManage(me))
    items.push({
      label: n > 0 ? t("requestsQueueBadge", { n }) : t("requestsQueue"),
      current: path === "/requests/queue",
      onPress: () => router.replace("/requests/queue"),
    });
  if (items.length < 2) return null; // one tab is no switch
  return (
    <View style={styles.seg}>
      <Tabs label={t("requestsTitle")} items={items} ground={color.ink2} />
    </View>
  );
}

/** A section's overline head ("Wartet auf Freigabe"), still an h2 for screen readers. */
export function Overline({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={styles.section}>
      <Text role="heading" aria-level={2} style={[type.overline, { color: color.sand }]}>
        {title}
      </Text>
      {children}
    </View>
  );
}

/** "Italian · seasons 1, 2" */
export function scopeText(r: Pick<Request, "scope" | "kind">): string {
  const parts = [r.scope.language ? langName(r.scope.language) : null];
  if (r.kind === "series")
    parts.push(
      r.scope.episodes
        ? t("requestEpisodes", { list: episodeList(r.scope.episodes) })
        : r.scope.seasons
          ? t("requestSeasons", { list: r.scope.seasons.join(", ") })
          : t("requestAllSeasons"),
    );
  return parts.filter(Boolean).join(" · ");
}

/**
 * One request as a card: poster, name, scope (with the kind and who asked, for managers), the RequestStatus bar
 * and line; `end` holds its actions and wraps under the text on a phone. Long names and reasons wrap, never cut.
 */
export function RequestRow({ r, who = false, end }: { r: Request; who?: boolean; end?: ReactNode }) {
  const steps = requestSteps(r);
  const kind = t(r.kind === "movie" ? "requestKindMovie" : "requestKindSeries");
  return (
    <View style={styles.card}>
      <View style={styles.poster}>
        <Picture uri={r.posterUrl} ratio={2 / 3} small />
      </View>
      <View style={styles.text}>
        <Text style={name}>{r.year ? `${r.name} (${r.year})` : r.name}</Text>
        <Text style={type.meta}>
          {[scopeText(r), r.quality === "4k" ? "4K" : null, who ? kind : null].filter(Boolean).join(" · ")}
        </Text>
        {who ? (
          <Text style={type.meta}>
            {`${t("requestBy", { name: r.requester.name })} · ${ago(r.createdAt, Date.now(), lang())}`}
          </Text>
        ) : null}
        {r.again ? <Text style={type.meta}>{t("againLine", { why: t(AGAIN[r.again.problem]) })}</Text> : null}
        <RequestStatus done={steps.done} state={steps.state} text={statusText(r, t)} />
        {r.again?.problem === "broken" && r.status === "processing" ? (
          <Text style={type.meta}>{t("againReplaceHint")}</Text>
        ) : null}
      </View>
      {end ? <View style={styles.end}>{end}</View> : null}
    </View>
  );
}

/**
 * The request button for a subject: one, whatever the languages (`langs` narrows them, e.g. to the dashed language on
 * a title page). A film in its one language sends at once; anything with a choice opens the request sheet (details,
 * language, a series' scope, quality). `sheet`: always the sheet, so what the title is shows before a real download
 * (New and soon, the person page; owner decision 4, 13 Dec 2026). Nothing at all when no target fits (architecture
 * §11: no button).
 */
export function RequestButtons({
  subject,
  kind,
  langs,
  label,
  have,
  primary = false,
  sheet = false,
  what,
}: {
  subject: string;
  /** Opens the request sheet even for a film in its one language. */
  sheet?: boolean;
  /** The title's name, for the buttons' accessible names in a list ("Request in English, Dune"). */
  what?: string;
  kind: "movie" | "series";
  /** Only these languages (a title's missing ones); absent: every target's. */
  langs?: string[];
  label?: (lang: string | null) => string;
  /** The languages the library holds it in already (request search): never offered. */
  have?: string[];
  /** The amber button of the board's "find something to request" list. */
  primary?: boolean;
}) {
  const { me } = useSession();
  const targets = useTargets(canRequest(me));
  const [open, setOpen] = useState(false);
  const create = useRequestAction((language: string | null) =>
    call(api().POST("/api/v1/requests", { body: { subject, ...(language ? { language } : {}) } })),
  );
  const all = targets.data?.items ?? [];
  const offer = langs ? langs.filter((l) => targetFor(all, kind, l)) : [...new Set(requestLangs(all, kind, have))];
  if (!canRequest(me) || offer.length === 0) return null;
  const once = requestAtOnce(all, kind, offer, sheet);
  const one = offer[0] ?? null;
  const text = label
    ? label(offer.length === 1 ? one : null)
    : once && one && have?.length
      ? t("requestIn", { lang: langName(one) })
      : t("requestButton");
  return (
    <>
      <Pills>
        <Button
          label={text}
          name={what ? `${text}, ${what}` : undefined}
          onPress={() => (once ? create.mutate(one) : setOpen(true))}
          primary={primary}
          disabled={create.isPending || create.isSuccess}
          testID={`request-${once ? (one ?? "any") : "open"}`}
        />
      </Pills>
      {open ? <RequestSheet subject={subject} kind={kind} langs={offer} onClose={() => setOpen(false)} /> : null}
      {create.error instanceof ApiError && create.error.code === "request.already-available" ? (
        <RequestAgain subject={subject} kind={kind} lang={one} />
      ) : null}
      {create.data || create.error ? (
        <Notice
          text={
            create.data
              ? t("requestMade", { status: statusText(create.data as Request, t) })
              : t(errorKey(create.error))
          }
          danger={!!create.error}
        />
      ) : null}
    </>
  );
}

/**
 * "Request again" for something the library has (owner: it must always be possible to request media again): what is
 * wrong (better quality only where the target has a 4K profile), a note, then the request with `again`. A series asks
 * for every season or the one shown; `episode` asks for that one only. Nothing when no target fits.
 */
export function RequestAgain({
  subject,
  kind,
  lang,
  season,
  episode,
}: {
  subject: string;
  kind: "movie" | "series";
  /** The language held (the copy's, the series' row); null: the profile's decides. */
  lang: string | null;
  season?: number;
  episode?: { season: number; episode: number };
}) {
  const { me } = useSession();
  const targets = useTargets(canRequest(me));
  const problems = againProblems(targets.data?.items ?? [], kind, lang, !!episode);
  const [problem, setProblem] = useState<AgainProblem>("broken");
  const [note, setNote] = useState("");
  const [all, setAll] = useState<"all" | "season">(season == null ? "all" : "season");
  const create = useRequestAction(() =>
    call(
      api().POST("/api/v1/requests", {
        body: {
          subject,
          ...(lang ? { language: lang } : {}),
          ...(episode ? { episodes: [episode] } : season != null && all === "season" ? { seasons: [season] } : {}),
          again: { problem, ...(note.trim() ? { note: note.trim() } : {}) },
        },
      }),
    ),
  );
  if (!canRequest(me) || problems.length === 0) return null;
  return (
    <View style={styles.again} testID="request-again">
      {episode ? <Text style={type.meta}>{episodeList([episode])}</Text> : null}
      {kind === "series" && !episode && season != null ? (
        <Choice
          label={t("requestEpisodesSeason")}
          options={[
            { value: "all" as const, label: t("requestAllSeasons") },
            {
              value: "season" as const,
              label: season === 0 ? t("requestEpisodesSpecials") : t("requestSeasonN", { n: season }),
            },
          ]}
          value={all}
          onChange={setAll}
        />
      ) : null}
      <Choice<AgainProblem>
        label={t("contentProblem")}
        options={problems.map((p) => ({ value: p, label: t(AGAIN[p]) }))}
        value={problem}
        onChange={setProblem}
      />
      <Field label={t("contentNote")} value={note} onChangeText={setNote} maxLength={500} />
      <Pills>
        <Button
          label={t("requestAgain")}
          primary
          disabled={create.isPending || create.isSuccess}
          onPress={() => create.mutate(undefined)}
          testID="request-again-send"
        />
      </Pills>
      <Notice
        text={
          create.data
            ? t("requestMade", { status: statusText(create.data as Request, t) })
            : create.error
              ? t(errorKey(create.error))
              : null
        }
        danger={!!create.error}
      />
    </View>
  );
}

/**
 * The request sheet (a Dialog): what the subject is (poster, year, overview, from find) and, for someone who may
 * request, the deliberate step: the language (the profile's first), a series' scope (every season, one season, single
 * episodes where the target takes them), HD or 4K where the target asks, then Request. `langs` are the languages
 * offered (absent: every target's of the kind); none: details only (for people who may not request).
 */
export function RequestSheet({
  subject,
  kind,
  langs: only,
  onClose,
}: {
  subject: string;
  kind: "movie" | "series";
  langs?: (string | null)[];
  onClose: () => void;
}) {
  const scope = useScope();
  const { me } = useSession();
  const targets = useTargets(canRequest(me));
  const find = useQuery({
    queryKey: [...scope, "requests", "find", subject],
    queryFn: () => call(api().GET("/api/v1/requests/find", { params: { query: { subject } } })),
    staleTime: 60_000,
  });
  const scroller = useRef<ComponentRef<typeof ScrollView>>(null);
  const f = find.data;
  const all = targets.data?.items ?? [];
  const langs = only ?? [...new Set(requestLangs(all, kind))];
  const [picked, setLang] = useState<string | null | undefined>(undefined);
  const language = picked === undefined ? sheetLang(langs, f?.targets ?? []) : picked;
  const tg = targetOfLang(all, kind, language);
  const fit = f?.targets.find((x) => x.id === tg?.id);
  const seasons = (f?.seasons ?? []).filter((x) => x.episodes > 0);
  const [what, setWhat] = useState<SheetScope>("all");
  const [season, setSeason] = useState<number | null>(null);
  const [eps, setEps] = useState<{ season: number; episode: number }[]>([]);
  const [quality, setQuality] = useState<"hd" | "4k">("hd");
  const current = seasons.find((x) => x.number === season) ?? seasons.find((x) => x.number > 0) ?? seasons[0];
  const parts = episodeParts(current?.episodes ?? 0);
  const [part, setPart] = useState(0);
  const shown = parts[part] ?? { from: 1, to: 0 };
  const row = { arrows: { back: t("rowBack"), next: t("rowNext") }, ground: color.ink2 };
  const scopes: SheetScope[] =
    kind === "series"
      ? [
          "all",
          ...(tg?.scopes.includes("seasons") && seasons.length > 1 ? (["season"] as const) : []),
          ...(tg?.scopes.includes("episodes") ? (["episodes"] as const) : []),
        ]
      : ["all"];
  const scoped = scopes.includes(what) ? what : "all";
  const create = useRequestAction(() =>
    call(
      api().POST("/api/v1/requests", {
        body: sheetBody(subject, {
          language,
          scope: scoped,
          season: current?.number ?? null,
          episodes: eps,
          quality4k: fit?.quality === "choose" && quality === "4k",
        }),
      }),
    ),
  );
  const on = (n: number) => eps.some((e) => e.season === current?.number && e.episode === n);
  const toggle = (n: number) =>
    current &&
    setEps(
      on(n)
        ? eps.filter((e) => !(e.season === current.number && e.episode === n))
        : [...eps, { season: current.number, episode: n }],
    );
  const may = canRequest(me) && langs.length > 0 && !!f;
  const send = () => {
    if (may && !create.isPending && !create.isSuccess && (scoped !== "episodes" || eps.length))
      create.mutate(undefined);
  };
  const seasonName = (n: number) => (n === 0 ? t("requestEpisodesSpecials") : t("requestSeasonN", { n }));
  return (
    <Dialog
      label={t("requestDetails", { name: f?.name ?? "" })}
      onClose={onClose}
      onEnter={send}
      width={isTV ? 760 : 560}
    >
      <ScrollView ref={scroller} contentContainerStyle={styles.sheet}>
        <Failed of={find} />
        {f ? (
          <View style={styles.head}>
            <View style={styles.sheetPoster}>
              <Picture uri={f.posterUrl} ratio={2 / 3} small />
            </View>
            <View style={styles.text}>
              <Text role="heading" aria-level={2} style={name}>
                {f.year ? `${f.name} (${f.year})` : f.name}
              </Text>
              <Text style={type.meta}>{t(kind === "movie" ? "requestKindMovie" : "requestKindSeries")}</Text>
              {f.overview ? <Text style={[type.body, { color: color.sand }]}>{f.overview}</Text> : null}
            </View>
          </View>
        ) : null}
        {may ? (
          <>
            {langs.length > 1 ? (
              <Choice
                label={t("requestEpisodesLang")}
                options={langs.map((l) => ({ value: l, label: l ? langName(l) : t("targetAnyLanguage") }))}
                value={language}
                onChange={setLang}
              />
            ) : null}
            {scopes.length > 1 ? (
              <Choice<SheetScope>
                label={t("requestScope")}
                options={scopes.map((x) => ({
                  value: x,
                  label:
                    x === "all"
                      ? t("requestAllSeasonsN", { n: seasons.filter((s) => s.number > 0).length })
                      : x === "season"
                        ? t("requestOneSeason")
                        : t("requestEpisodesOpen"),
                }))}
                value={scoped}
                onChange={setWhat}
              />
            ) : null}
            {scoped !== "all" && seasons.length > 1 && current ? (
              <Tabs
                label={t("requestEpisodesSeason")}
                items={seasons.map((x) => ({
                  label: seasonName(x.number),
                  current: x.number === current.number,
                  onPress: () => {
                    setSeason(x.number);
                    setPart(0);
                  },
                }))}
                {...row}
              />
            ) : null}
            {scoped === "episodes" && current ? (
              <>
                {parts.length > 1 ? (
                  <Tabs
                    label={t("requestEpisodesOpen")}
                    items={parts.map((x, i) => ({
                      label: `${x.from}–${x.to}`,
                      current: i === part,
                      onPress: () => setPart(i),
                    }))}
                    {...row}
                  />
                ) : null}
                <Chips label={t("requestEpisodesNone")}>
                  {Array.from({ length: shown.to - shown.from + 1 }, (_, i) => shown.from + i).map((n) => (
                    <Chip key={n} label={t("requestEpisodeChip", { n })} on={on(n)} onPress={() => toggle(n)} />
                  ))}
                </Chips>
              </>
            ) : null}
            {fit?.quality === "choose" ? (
              <Choice
                label={t("requestQuality")}
                options={[
                  { value: "hd" as const, label: "HD" },
                  { value: "4k" as const, label: "4K" },
                ]}
                value={quality}
                onChange={setQuality}
              />
            ) : fit?.quality === "existing" ? (
              <Text style={type.meta}>{t(kind === "series" ? "requestQualityKeptSeries" : "requestQualityKept")}</Text>
            ) : null}
          </>
        ) : null}
        {create.error instanceof ApiError && create.error.code === "request.already-available" ? (
          // It comes under everything else, maybe out of view.
          <View onLayout={() => scroller.current?.scrollToEnd()}>
            <RequestAgain subject={subject} kind={kind} lang={language} />
          </View>
        ) : null}
      </ScrollView>
      {/* Outside the scroller: however long the text or the season, Request and its answer stay in reach. */}
      <View style={styles.foot}>
        {create.data || create.error ? (
          <Notice
            text={
              create.data
                ? t("requestMade", { status: statusText(create.data as Request, t) })
                : t(errorKey(create.error))
            }
            danger={!!create.error}
          />
        ) : null}
        <Pills>
          {may ? (
            <Button
              label={scoped === "episodes" ? t("requestEpisodesSend", { n: eps.length }) : t("requestButton")}
              primary
              // TV: it comes after Cancel (the details load first), which had the focus: OK twice closed the sheet.
              autoFocus={isTV}
              disabled={create.isPending || create.isSuccess || (scoped === "episodes" && !eps.length)}
              onPress={send}
              testID="request-confirm"
            />
          ) : null}
          <Button label={create.isSuccess ? t("close") : t("cancel")} variant="ghost" onPress={onClose} />
        </Pills>
      </View>
    </Dialog>
  );
}

/** A title's name beside its poster; the phone's size was smaller than the line under it on a TV. */
const name = isTV ? type.tvLabel : type.t3;

const styles = StyleSheet.create({
  sheet: { gap: space[4], padding: space[6], paddingBottom: space[4] },
  foot: { gap: space[3], paddingHorizontal: space[6], paddingBottom: space[6], paddingTop: space[2] },
  head: { flexDirection: "row", gap: space[4], alignItems: "flex-start" },
  sheetPoster: { width: 88 },
  again: { gap: space[3] },
  seg: {
    alignSelf: "flex-start",
    maxWidth: "100%",
    padding: space[1],
    borderRadius: radius.pill,
    backgroundColor: color.ink2,
  },
  section: { gap: space[3] },
  card: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space[4],
    padding: space[4],
    borderRadius: radius.md,
    backgroundColor: color.ink2,
  },
  poster: { width: 64, alignSelf: "flex-start" },
  text: { flexGrow: 1, flexShrink: 1, flexBasis: 200, minWidth: 200, gap: 6 },
  end: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space[2], maxWidth: "100%" },
});
