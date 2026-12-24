// A person (boards DeskPerson, PhonePerson): the round photo or initials, what they are known for, name, life and
// credit counts, the bio (long ones fold), "Alle N abspielen" and Teilen; "In deiner Mediathek" as cards with the
// role under each (chips Alle · Filme · Serien when both kinds are there); "Nicht in der Mediathek" from TMDB with a
// Wünschen button for people who may request (cards on desktop, a list on phone); the TMDB notice. Desktop sits under
// the shell's Back bar, phone has Back and Teilen at the shared place. `p` plays all (src/quick-ui.tsx).
import { copyText } from "@catodi/account-ui";
import type { Schemas } from "@catodi/client";
import { nextUp, playTarget, queueParams } from "@catodi/client/playback";
import {
  BackButton,
  Button,
  CardSkeleton,
  Chip,
  Chips,
  color,
  decorative,
  font,
  gutter,
  initials,
  isTV,
  PosterCard,
  posterWidth,
  Row,
  radius,
  Skeleton,
  space,
  titleType,
  type,
} from "@catodi/ui-core";
import { useMutation, useQuery } from "@tanstack/react-query";
import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { Image, ScrollView, Share, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { api, call, errorKey, isWeb, serverBase } from "../../src/api";
import { cardFace, cardLabel } from "../../src/cards";
import { gridCard } from "../../src/home";
import { useHeld } from "../../src/hooks";
import { t } from "../../src/i18n";
import { artUrl } from "../../src/library";
import { discoverHref, openDiscover } from "../../src/open-subject";
import {
  BIO_FOLD,
  bothKinds,
  creditMeta,
  creditParts,
  departmentLine,
  factsLine,
  type KindFilter,
  lifeLine,
  ofKind,
  roleLine,
} from "../../src/person";
import { useScope } from "../../src/query";
import { usePageKeys } from "../../src/quick-ui";
import { RequestButtons } from "../../src/requests-ui";
import { toast } from "../../src/toast";
import { Failed, Gone, goBack, useBarScroll } from "../../src/ui";

type Person = Schemas["PersonPage"];
/** Not-in-library cards shown before "Alle N zeigen". */
const OTHER_FIRST = 12;

export default function PersonPage() {
  const { pe } = useLocalSearchParams<{ pe: string }>();
  const scope = useScope();
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const phone = width < 768;
  const pad = gutter(width, isTV);
  const bar = useBarScroll();
  const loaded = useQuery({
    queryKey: [...scope, "person", pe],
    queryFn: () => call(api().GET("/api/v1/people/{pe}", { params: { path: { pe } } })),
  });
  const person = { ...loaded, data: useHeld(loaded.data) };
  // "Alle abspielen": the titles in the list's order (newest first), one after the other (APP-4: the player's queue).
  const playAll = useMutation({
    mutationFn: (titles: string[]) =>
      nextUp(null, titles, async (ti) =>
        playTarget(await call(api().GET("/api/v1/screens/title/{ti}", { params: { path: { ti } } }))),
      ),
    onSuccess: (n) =>
      n
        ? router.push({
            pathname: "/play/[it]",
            params: { it: n.itemId, ...queueParams(n.queue) },
          })
        : toast(t("errorGeneric"), true),
    onError: (e) => toast(t(errorKey(e)), true),
  });
  const p = person.data;
  const titles = p?.inLibrary.map((c) => c.title.id) ?? [];
  const play = titles.length ? () => playAll.mutate(titles) : undefined;
  usePageKeys({ p: play });

  // Phone: Back and Teilen float at the shared place; the page starts under them.
  const top = phone ? insets.top + 16 + 44 + space[2] : space[8];
  const share = () => {
    const url = isWeb ? location.href : `${serverBase()}/person/${pe}`;
    if (isWeb && !navigator.share) void copyText(url).then((ok) => toast(ok ? t("linkCopied") : url));
    else void Share.share({ url, message: url }).catch(() => {});
  };

  const floating = phone ? (
    <>
      <BackButton label={t("back")} onPress={goBack} width={width} safeTop={insets.top} />
      <View style={[styles.shareAt, { top: insets.top + 16, right: pad }]}>
        <Button label={t("shareShort")} icon="share" iconOnly variant="glass" onPress={share} />
      </View>
    </>
  ) : null;

  if (!p) {
    const cw = phone ? gridCard(width - 2 * gutter(width), 100, space[3]).card : posterWidth(width);
    if ((person.error as { status?: number } | null)?.status === 404)
      return <Gone title={t("personGone")} body={t("personGoneBody")} />;
    return (
      <View style={styles.page}>
        <ScrollView style={styles.page} contentContainerStyle={{ paddingTop: top, paddingHorizontal: pad }}>
          <View role="main">
            {person.error ? (
              <Failed of={person} />
            ) : (
              <View style={styles.col16} aria-label={t("loading")} aria-busy>
                <View style={phone ? styles.headPhone : styles.headDesk}>
                  <Skeleton style={{ ...styles.round, width: phone ? 104 : 220, height: phone ? 104 : 220 }} />
                  <View style={[styles.grow, styles.col16, !phone && { paddingTop: space[6] }]}>
                    <Skeleton style={{ height: phone ? 38 : 74, width: "60%", borderRadius: radius.sm }} />
                    <Skeleton style={{ height: 20, width: "40%", borderRadius: radius.xs }} />
                  </View>
                </View>
                {/* The phone's bio and Play all, then "In your library" with its cards: the page's own shape. */}
                {phone ? <Skeleton style={{ height: 66, borderRadius: radius.xs }} /> : null}
                {phone ? <Skeleton style={{ height: 44, borderRadius: radius.pill }} /> : null}
                <View style={[styles.section, !phone && { paddingTop: 56 }]}>
                  <Skeleton style={{ height: 28, width: 200, borderRadius: radius.xs }} />
                  <View style={[styles.grid, { columnGap: phone ? space[3] : space[5] }]}>
                    {Array.from({ length: phone ? 3 : 6 }, (_, i) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: placeholders without identity
                      <CardSkeleton key={i} width={cw} />
                    ))}
                  </View>
                </View>
              </View>
            )}
          </View>
        </ScrollView>
        {floating}
      </View>
    );
  }

  return (
    <View style={styles.page}>
      <ScrollView style={styles.page} contentContainerStyle={{ paddingTop: top, paddingBottom: space[8] }} {...bar}>
        <View role="main" style={[styles.col, { paddingHorizontal: pad, gap: phone ? space[4] : 0 }]}>
          {phone ? (
            <PhoneHead p={p} play={play} busy={playAll.isPending} />
          ) : (
            <DeskHead p={p} play={play} busy={playAll.isPending} share={share} />
          )}
          <InLibrary p={p} phone={phone} />
          <NotInLibrary p={p} phone={phone} />
          <Text style={[type.caption, { color: color.dust, marginTop: phone ? space[4] : space[12] }]}>
            {t("personSource")}
          </Text>
        </View>
      </ScrollView>
      {floating}
    </View>
  );
}

/** The round photo, or the initials on `ink-200` (CastCard's look, bigger). */
function Photo({ p, size }: { p: Person; size: number }) {
  return (
    <View
      style={[styles.round, styles.photo, { width: size, height: size }]}
      role="img"
      aria-label={t("personPhoto", { name: p.name })}
    >
      {p.photo ? (
        <Image source={{ uri: artUrl(p.photo.url, serverBase()) }} style={StyleSheet.absoluteFill} {...decorative} />
      ) : (
        <Text style={[styles.initials, { fontSize: size / 4 }]}>{initials(p.name)}</Text>
      )}
    </View>
  );
}

/** The bio, folded after BIO_FOLD characters with "Mehr" / "Weniger". */
function Bio({ text, lines, style }: { text: string; lines: number; style: object }) {
  const [open, setOpen] = useState(false);
  const long = text.length > BIO_FOLD;
  return (
    <View style={styles.col8}>
      <Text style={style} numberOfLines={long && !open ? lines : undefined}>
        {text}
      </Text>
      {long ? (
        <View style={styles.start}>
          <Button label={t(open ? "personLess" : "personMore")} variant="ghost" onPress={() => setOpen(!open)} />
        </View>
      ) : null}
    </View>
  );
}

const PlayAll = ({ n, play, busy, block }: { n: number; play?: () => void; busy: boolean; block?: boolean }) =>
  play ? (
    <View style={block ? undefined : styles.start}>
      <Button
        label={n > 1 ? t("personPlayAll", { n }) : t("play")}
        icon={n > 1 ? "shuffle" : "play"}
        primary
        onPress={play}
        disabled={busy}
      />
    </View>
  ) : null;

function DeskHead({ p, play, busy, share }: { p: Person; play?: () => void; busy: boolean; share: () => void }) {
  const over = departmentLine(p, t);
  const facts = factsLine(p, t);
  return (
    <View style={styles.headDesk}>
      <Photo p={p} size={220} />
      <View style={[styles.grow, styles.col16, { maxWidth: 760, paddingTop: space[6] }]}>
        {over ? <Text style={[type.overline, { color: color.sand }]}>{over}</Text> : null}
        <Text role="heading" aria-level={1} style={titleType(p.name, false)}>
          {p.name}
        </Text>
        {facts ? <Text style={[type.body, { color: color.sand }]}>{facts}</Text> : null}
        {p.bio ? <Bio text={p.bio} lines={5} style={[type.bodyLg, { color: color.sand }]} /> : null}
        <View style={[styles.buttons, { marginTop: space[1] }]}>
          <PlayAll n={p.inLibrary.length} play={play} busy={busy} />
          <Button label={t("shareShort")} icon="share" variant="glass" onPress={share} />
        </View>
      </View>
    </View>
  );
}

function PhoneHead({ p, play, busy }: { p: Person; play?: () => void; busy: boolean }) {
  const over = departmentLine(p, t);
  const life = lifeLine(p, t);
  return (
    <>
      <View style={styles.headPhone}>
        <Photo p={p} size={104} />
        <View style={[styles.grow, styles.col4]}>
          {over ? <Text style={[type.overline, { color: color.sand }]}>{over}</Text> : null}
          <Text role="heading" aria-level={1} style={type.t1}>
            {p.name}
          </Text>
          {life ? <Text style={[type.caption, { color: color.sand }]}>{life}</Text> : null}
        </View>
      </View>
      {p.bio ? <Bio text={p.bio} lines={3} style={[type.body, { color: color.sand }]} /> : null}
      <PlayAll n={p.inLibrary.length} play={play} busy={busy} block />
    </>
  );
}

/** The narrowest desktop poster in a grid (Browse's `gridMin`); TV keeps its 10-foot size. */
const GRID_MIN = isTV ? 240 : 160;

/** "In deiner Mediathek": desktop cards in rows with the kind chips; phone three columns. */
function InLibrary({ p, phone }: { p: Person; phone: boolean }) {
  const { width } = useWindowDimensions();
  const [kind, setKind] = useState<KindFilter>("all");
  const [measured, setMeasured] = useState(0);
  if (!p.inLibrary.length) return null;
  const shown = ofKind(p.inLibrary, kind);
  const gap = phone ? space[3] : space[5];
  // The grid fills the column like Browse's (VAPP-11: fixed posters left an empty band at 1440).
  const w = gridCard(measured || width - 2 * gutter(width, isTV), phone ? 100 : GRID_MIN, gap).card;
  const chips = bothKinds(p.inLibrary) ? (
    <Chips label={t("personShow")}>
      {(["all", "movie", "series"] as const).map((k) => (
        <Chip
          key={k}
          label={t(k === "all" ? "personAll" : k === "movie" ? "navMovies" : "navShows")}
          on={kind === k}
          onPress={() => setKind(k)}
        />
      ))}
    </Chips>
  ) : null;
  return (
    <View style={[styles.section, !phone && { paddingTop: 56 }]} aria-label={t("personInLibrary")}>
      {phone ? (
        <Text role="heading" aria-level={2} style={[type.t3, { marginTop: space[2] }]}>
          {`${t("personInLibrary")} · ${p.inLibrary.length}`}
        </Text>
      ) : (
        <View style={styles.rowhead}>
          <View style={styles.headline}>
            <Text role="heading" aria-level={2} style={type.t2}>
              {t("personInLibrary")}
            </Text>
            <Text style={[type.caption, { color: color.dust }]}>
              {t("collectionTitles", { n: p.inLibrary.length })}
            </Text>
          </View>
          {chips}
        </View>
      )}
      <View
        style={[styles.grid, { columnGap: gap, rowGap: phone ? space[4] : space[8] }]}
        onLayout={(e) => setMeasured(e.nativeEvent.layout.width)}
      >
        {shown.map((c) => (
          <PosterCard
            key={c.title.id}
            href={`/title/${c.title.id}`}
            onPress={() => router.push({ pathname: "/title/[ti]", params: { ti: c.title.id } })}
            {...cardFace(c.title)}
            {...creditParts({ kind: c.title.kind, year: c.title.year, episodes: c.episodes }, t)}
            why={roleLine(c, t) ?? undefined}
            label={[cardLabel(c.title), roleLine(c, t)].filter(Boolean).join(", ")}
            width={w}
          />
        ))}
      </View>
    </View>
  );
}

/** "Nicht in der Mediathek": TMDB's credits the household lacks, each with Wünschen where the person may request. */
function NotInLibrary({ p, phone }: { p: Person; phone: boolean }) {
  const { width } = useWindowDimensions();
  const [all, setAll] = useState(false);
  const [measured, setMeasured] = useState(0);
  if (!p.notInLibrary.length) return null;
  const w = gridCard(measured || width - 2 * gutter(width, isTV), GRID_MIN, space[5]).card;
  const shown = all ? p.notInLibrary : p.notInLibrary.slice(0, OTHER_FIRST);
  const line = (c: Schemas["PersonOtherCredit"]) => [creditMeta(c, t), roleLine(c, t)].filter(Boolean).join(" · ");
  const wish = (c: Schemas["PersonOtherCredit"]) => (
    <RequestButtons subject={c.subject} kind={c.kind} what={c.name} sheet />
  );
  // A card opens the title's details.
  const details = (c: Schemas["PersonOtherCredit"]) => ({ titleId: null, subject: c.subject });
  const more =
    p.notInLibrary.length > shown.length ? (
      <View style={styles.start}>
        <Button label={t("castAll", { n: p.notInLibrary.length })} variant="ghost" onPress={() => setAll(true)} />
      </View>
    ) : null;
  if (phone)
    return (
      <View style={styles.section} aria-label={t("personNotInLibrary")}>
        <Text role="heading" aria-level={2} style={[type.t3, { marginTop: space[2] }]}>
          {`${t("personNotInLibrary")} · ${p.notInLibrary.length}`}
        </Text>
        <View style={styles.group}>
          {shown.map((c) => (
            <Row
              key={c.subject}
              title={c.name}
              detail={line(c)}
              end={wish(c)}
              onPress={() => openDiscover(details(c))}
            />
          ))}
        </View>
        {more}
      </View>
    );
  return (
    <View style={[styles.section, { paddingTop: space[12] }]} aria-label={t("personNotInLibrary")}>
      <View style={styles.headline}>
        <Text role="heading" aria-level={2} style={type.t2}>
          {t("personNotInLibrary")}
        </Text>
        <Text style={[type.caption, { color: color.dust }]}>{t("personNotInLibraryBody")}</Text>
      </View>
      <View
        style={[styles.grid, { columnGap: space[5], rowGap: space[8] }]}
        onLayout={(e) => setMeasured(e.nativeEvent.layout.width)}
      >
        {shown.map((c) => (
          <View key={c.subject} style={[styles.col8, { width: w }]}>
            <PosterCard
              title={c.name}
              image={c.poster ? artUrl(c.poster.url, serverBase()) : null}
              meta={line(c)}
              width={w}
              href={discoverHref(details(c))}
              onPress={() => openDiscover(details(c))}
            />
            {wish(c)}
          </View>
        ))}
      </View>
      {more}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  col: { gap: 0 },
  col16: { gap: space[4] },
  col8: { gap: space[2] },
  col4: { gap: space[1] },
  grow: { flex: 1, minWidth: 0 },
  start: { alignSelf: "flex-start", maxWidth: "100%" },
  headDesk: { flexDirection: "row", alignItems: "flex-start", gap: 48 },
  headPhone: { flexDirection: "row", alignItems: "center", gap: space[4] },
  round: { borderRadius: radius.pill },
  photo: { overflow: "hidden", backgroundColor: color.ink2, alignItems: "center", justifyContent: "center" },
  initials: { fontFamily: font(800), color: color.sand },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: space[3] },
  section: { gap: space[5] },
  rowhead: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[4],
  },
  headline: { flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", gap: space[3] },
  grid: { flexDirection: "row", flexWrap: "wrap" },
  group: { gap: space[1] },
  shareAt: { position: "absolute", zIndex: 2 },
});
