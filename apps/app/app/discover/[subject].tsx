// The details of a film or series the library may lack (`/discover/tmdb-movie-603`, src/requests.ts `subjectPath`), in
// the title page's frame (src/titleframe.tsx): name, facts, the dates a person understands, Request (or where my
// request stands) in Play's place, the trailer, overview, genres and tags (they open Discover), cast and crew, similar
// titles. One in the library opens its title page instead.
import { Button, Chip, Chips, ContentRow, color, isTV, posterWidth, space, type } from "@catodi/ui-core";
import { type Href, Redirect, router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { Linking, StyleSheet, Text, View } from "react-native";
import { DiscoverCard, useMine } from "../../src/discover-ui";
import { lang, t } from "../../src/i18n";
import { canRequest, subjectFrom } from "../../src/requests";
import { SubjectActions } from "../../src/requests-ui";
import { useSubjectScreen } from "../../src/screens";
import { useSession } from "../../src/session";
import { datesLine, discoverBy, type Subject, subjectFacts } from "../../src/subject";
import { castAndCrew, originalNameOf, relatedWhy } from "../../src/title";
import { Overview, TitleFrame, TitleHead, TitlePoster, TitleWait, useTitleLayout } from "../../src/titleframe";
import { CastRow } from "../../src/titleparts";
import { toast } from "../../src/toast";
import { Gone } from "../../src/ui";

/** Apple TV has no browser to open YouTube's page in; Android TV hands it to its YouTube app. */
const canOpenTrailer = !(isTV && process.env.EXPO_OS === "ios");
/** Tags shown before "Show all N". */
const TAGS_FIRST = 8;

export default function SubjectPage() {
  const { subject } = useLocalSearchParams<{ subject: string }>();
  const { me } = useSession();
  const screen = useSubjectScreen(subjectFrom(subject));
  const s = screen.data;
  const m = useTitleLayout(s?.kind !== "series");
  if (!s) {
    const status = (screen.error as { status?: number } | null)?.status;
    if (status === 404 || status === 400) return <Gone title={t("subjectGone")} body={t("subjectGoneBody")} />;
    return <TitleWait m={m} of={screen} />;
  }
  if (s.titleId) return <Redirect href={`/title/${s.titleId}` as Href} />;

  const { phone, wide, pad } = m;
  const dates = datesLine(s, t, lang());
  // The cast row shows the crew last, often behind "Show all".
  const makers = (["director", "creator"] as const).flatMap((job) => {
    const names = s.crew.filter((c) => c.job === job).map((c) => c.name);
    return names.length ? [relatedWhy({ kind: job, name: names.slice(0, 3).join(", ") }, t)] : [];
  });
  const trailer = canOpenTrailer ? s.trailerUrl : null;
  const text = (
    <>
      <TitleHead
        name={s.name}
        original={originalNameOf(s)}
        tagline={s.tagline}
        certification={s.certification}
        facts={subjectFacts(s, t, lang(), phone)}
        phone={phone}
      />
      {makers.map((x) => (
        <Text key={x} style={type.meta}>
          {x}
        </Text>
      ))}
      {dates ? <Text style={type.label}>{dates}</Text> : null}
      <SubjectActions subject={s.subject} kind={s.kind} requestable={s.requestable} seasons={s.seasons}>
        {trailer ? (
          <Button
            label={t("subjectTrailer")}
            icon="play"
            variant="glass"
            large
            autoFocus={!(s.requestable && canRequest(me))}
            onPress={() => void Linking.openURL(trailer).catch(() => toast(t("errorGeneric"), true))}
          />
        ) : null}
      </SubjectActions>
      <Overview text={s.overview} phone={phone} />
      <Topics s={s} />
    </>
  );
  const photo = <X extends { photoUrl: string | null }>(x: X) => ({
    ...x,
    photo: x.photoUrl ? { url: x.photoUrl } : null,
  });
  return (
    <TitleFrame
      m={m}
      backdrop={s.backdropUrl}
      below={
        <View style={{ paddingLeft: pad, gap: phone ? space[8] : space[12] }}>
          <CastRow people={castAndCrew(s.cast.map(photo), s.crew.map(photo), t)} />
          <Similar items={s.similar} width={posterWidth(m.width)} />
        </View>
      }
      foot={
        <Text style={[type.caption, { color: color.dust }]}>
          {[t("tmdbNotice"), s.imdb ? t("imdbNotice") : null].filter(Boolean).join(" ")}
        </Text>
      }
    >
      {phone ? (
        <View style={styles.col}>{text}</View>
      ) : (
        <View style={[styles.row, { gap: wide ? 48 : space[6] }]}>
          <TitlePoster uri={s.posterUrl} name={s.name} width={wide ? 260 : 200} />
          <View style={[styles.grow, styles.col, { maxWidth: 1040 }]}>{text}</View>
        </View>
      )}
    </TitleFrame>
  );
}

/** Genres and tags as chips; each opens Discover with it. */
function Topics({ s }: { s: Subject }) {
  const [all, setAll] = useState(false);
  const chip = (id: number, name: string, href: string) => (
    <Chip key={id} label={name} href={href} onPress={() => router.push(href as Href)} />
  );
  const tags = all ? s.tags : s.tags.slice(0, TAGS_FIRST);
  return (
    <>
      {s.genres.length ? (
        <Chips label={t("subjectGenres")}>
          {s.genres.map((g) => chip(g.id, g.name, discoverBy(s, { genre: g.id })))}
        </Chips>
      ) : null}
      {tags.length ? (
        <View style={styles.tags}>
          <View style={styles.tagsHead}>
            <Text style={[type.overline, { color: color.sand }]}>{t("subjectTags")}</Text>
            {s.tags.length > tags.length ? (
              <Button label={t("castAll", { n: s.tags.length })} variant="ghost" onPress={() => setAll(true)} />
            ) : null}
          </View>
          <Chips label={t("subjectTags")}>
            {tags.map((g) => chip(g.id, g.name, discoverBy(s, { tag: g.id, name: g.name })))}
          </Chips>
        </View>
      ) : null}
    </>
  );
}

function Similar({ items, width }: { items: Subject["similar"]; width: number }) {
  const { asked } = useMine();
  if (!items.length) return null;
  return (
    <ContentRow title={t("relatedTitle")} arrows={{ back: t("rowBack"), next: t("rowNext") }}>
      {items.map((c) => (
        <DiscoverCard key={c.titleId ?? c.subject} c={c} width={width} asked={asked} dated={false} />
      ))}
    </ContentRow>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "flex-start" },
  col: { gap: space[4] },
  grow: { flex: 1, minWidth: 0, paddingTop: 40 },
  tags: { gap: space[2] },
  tagsHead: { flexDirection: "row", alignItems: "center", gap: space[2] },
});
