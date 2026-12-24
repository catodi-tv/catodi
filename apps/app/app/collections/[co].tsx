// One collection (board DeskCollection): its backdrop, name, overview, "1 von 3 gesehen · 1 fehlt", "Weiter mit Teil 2"
// and "Alle der Reihe nach", then its films as posters (TMDB ones by year with the films the library lacks in their
// place, each with "Wünschen"; manual ones in their order). A manual collection, for people with the
// manage-collections flag: titles move up or out, a search adds more, and it can be renamed or deleted.
// The posters carry the card menu and hold their size while loading; Back from a title puts the place back.

import { queueAfter, queueParams } from "@catodi/client/playback";
import {
  Backdrop,
  Button,
  CardSkeleton,
  color,
  Empty,
  Field,
  Focusable,
  gutter,
  isTV,
  isWeb,
  linkPress,
  maxContent,
  Notice,
  Page,
  PosterCard,
  type PressState,
  radius,
  Section,
  Skeleton,
  shadow,
  size,
  space,
  type,
} from "@catodi/ui-core";
import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { api, call, serverBase } from "../../src/api";
import { useTitleMenu } from "../../src/cardmenu";
import { type Card, cardFace, cardMeta, cardWidth, titleHref } from "../../src/cards";
import { collectionLine, partsOf } from "../../src/collection";
import { useAction, useLoad } from "../../src/hooks";
import { moveUpBefore } from "../../src/household";
import { t } from "../../src/i18n";
import { artUrl } from "../../src/library";
import { ThumbRow, usePageBack } from "../../src/listparts";
import { discoverHref, openDiscover } from "../../src/open-subject";
import { usePlace } from "../../src/place-ui";
import { WishButton } from "../../src/requests-ui";
import { useSession } from "../../src/session";
import { backOr, Confirm, Failed, Gone, goBack, useBarOverHero, useBarScroll } from "../../src/ui";

const poster = (c: Card) => (c.poster ? artUrl(c.poster.url, serverBase()) : null);

/** A film the library lacks: its details page. */
const missingHref = (x: { subject: string }) => discoverHref({ titleId: null, subject: x.subject });

/** Plays a part, the parts after it following in order (APP-4). */
const play = (it: string, queue: string[]) =>
  router.push({ pathname: "/play/[it]", params: { it, ...queueParams(queue) } });

export default function Collection() {
  const { co } = useLocalSearchParams<{ co: string }>();
  const { me } = useSession();
  const got = useLoad(() => call(api().GET("/api/v1/collections/{co}", { params: { path: { co } } })), [co]);
  const [name, setName] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const found = useLoad(
    () =>
      q.trim().length > 1
        ? call(api().GET("/api/v1/search", { params: { query: { q: q.trim(), limit: 10 } } }))
        : Promise.resolve(null),
    [q],
  );
  const act = useAction();
  const run = (go: () => Promise<unknown>) =>
    act.run(async () => {
      await go();
      got.reload();
    });
  const c = got.data?.collection;
  const cards = got.data?.cards ?? [];
  const edit = !!me?.flags.manageCollections && c?.source === "manual";
  const { menu, sheet } = useTitleMenu();
  const place = usePlace(!!got.data);
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const phone = width < 768;
  const pad = gutter(width, isTV);
  const backdropH = phone ? 340 : 460;
  const top = phone ? insets.top + 16 + 44 + space[8] : 150;
  const bar = useBarScroll(top);
  useBarOverHero();
  const back = usePageBack("/collections");

  if ((got.failure as { status?: number } | undefined)?.status === 404 && !got.data)
    return <Gone title={t("collectionGone")} body={t("notFoundBody")} />;
  if (got.error && !got.data)
    return (
      <Page title={t("collectionGone")} back={back}>
        <Failed of={got} />
      </Page>
    );

  const parts = c ? partsOf(c, cards) : [];
  const cw = cardWidth(width);
  // "Weiter mit Teil 2" once something was watched, else only "Alle der Reihe nach" (it starts at part 1 anyway).
  const resume = c?.next && c.watched > 0 ? c.next : null;
  const order = parts.flatMap((x) => ("card" in x ? [x.card.id] : []));

  return (
    <ScrollView style={styles.page} onScroll={bar.onScroll} scrollEventThrottle={bar.scrollEventThrottle}>
      <View style={[styles.backdrop, { height: backdropH }]}>
        <Backdrop uri={c?.backdrop ? artUrl(c.backdrop.url, serverBase()) : null} phone={phone} title />
      </View>
      {phone ? (
        <View style={[styles.back, { top: insets.top + 16, left: pad }]}>
          <Button label={t("back")} icon="back" iconOnly variant="glass" onPress={goBack} />
        </View>
      ) : null}
      <View
        role="main"
        style={[styles.column, { maxWidth: maxContent + 2 * pad, paddingHorizontal: pad, paddingTop: top }]}
      >
        <View style={styles.head}>
          {c ? (
            <>
              <Text style={[type.overline, { color: color.amber }]}>
                {t("collectionKicker", { n: c.titles + c.missing.length })}
              </Text>
              <Text
                role="heading"
                aria-level={1}
                style={phone ? type.displaySm : [type.display, styles.collectionName]}
              >
                {c.name}
              </Text>
              {c.overview ? <Text style={[type.bodyLg, { color: color.sand }]}>{c.overview}</Text> : null}
              <Text style={[type.body, { color: color.cream }]}>{collectionLine(c, t)}</Text>
              {c.start ? (
                <View style={styles.actions}>
                  {resume ? (
                    <Button
                      label={t("collectionContinue", { part: resume.part })}
                      icon="play"
                      primary
                      large
                      glow
                      onPress={() => play(resume.itemId, queueAfter(order, resume.titleId))}
                    />
                  ) : null}
                  <Button
                    label={t("collectionPlayAll")}
                    icon={resume ? undefined : "play"}
                    primary={!resume}
                    glow={!resume}
                    variant={resume ? "glass" : undefined}
                    large
                    onPress={() => c.start && play(c.start.itemId, queueAfter(order, c.start.titleId))}
                  />
                </View>
              ) : null}
            </>
          ) : (
            // The head's own rows (kicker, name, the watched line, the play button), so the films stay put.
            <>
              <Skeleton style={{ height: 16, width: 120, borderRadius: radius.xs }} />
              <Skeleton style={{ height: phone ? 38 : 48, width: "60%", borderRadius: radius.sm }} />
              <Skeleton style={{ height: 22, width: 140, borderRadius: radius.xs }} />
              <Skeleton style={{ height: size.button, width: 180, marginTop: space[2], borderRadius: radius.pill }} />
            </>
          )}
        </View>
        {got.data && !cards.length ? <Empty title={t("collectionEmpty")} /> : null}
        {edit ? (
          <View style={styles.rows}>
            {cards.map((card, i) => {
              const up = moveUpBefore(cards, i, (x) => x.id);
              const path = { params: { path: { co, ti: card.id } } };
              return (
                <ThumbRow
                  key={card.id}
                  title={card.name}
                  image={poster(card)}
                  detail={cardMeta(card)}
                  end={
                    <>
                      {up ? (
                        <Button
                          label={t("moveUp")}
                          variant="ghost"
                          onPress={() =>
                            run(() =>
                              call(
                                api().POST("/api/v1/collections/{co}/titles/{ti}/move", {
                                  ...path,
                                  body: { before: up },
                                }),
                              ),
                            )
                          }
                          disabled={act.busy}
                        />
                      ) : null}
                      <Button
                        label={t("remove")}
                        onPress={() => run(() => call(api().DELETE("/api/v1/collections/{co}/titles/{ti}", path)))}
                        disabled={act.busy}
                        danger
                      />
                    </>
                  }
                />
              );
            })}
          </View>
        ) : (
          <View ref={place} style={styles.films}>
            {parts.length || !got.data ? (
              <Text role="heading" aria-level={2} style={type.section}>
                {t("navMovies")}
              </Text>
            ) : null}
            <View style={[styles.grid, { columnGap: phone ? space[3] : space[5] }]}>
              {parts.map((p) =>
                "card" in p ? (
                  <PosterCard
                    key={p.card.id}
                    href={titleHref(p.card.id)}
                    menu={menu(p.card)}
                    {...cardFace(p.card)}
                    title={p.n == null ? p.card.name : t("collectionPart", { n: p.n, name: p.card.name })}
                    badge={p.seen ? t("collectionSeen") : undefined}
                    width={cw}
                    onPress={() => router.push({ pathname: "/title/[ti]", params: { ti: p.card.id } })}
                  />
                ) : (
                  <View key={p.missing.subject} style={{ width: cw, gap: space[2] }}>
                    <Focusable
                      focusInside
                      role="link"
                      aria-label={`${t("collectionPart", { n: p.n, name: p.missing.name })}, ${t("collectionNotHere")}`}
                      {...(isWeb ? ({ href: missingHref(p.missing) } as object) : {})}
                      onPress={linkPress(missingHref(p.missing), () =>
                        openDiscover({ titleId: null, subject: p.missing.subject }),
                      )}
                      style={{ gap: space[2] }}
                    >
                      {(s: PressState) => (
                        <>
                          <View style={[styles.absent, isTV && s.focused && { boxShadow: shadow.tvFocus }]}>
                            <Text style={[type.caption, { color: color.requested, textAlign: "center" }]}>
                              {t("collectionNotHere")}
                            </Text>
                          </View>
                          <Text style={[type.label, s.hovered && { textDecorationLine: "underline" }]}>
                            {t("collectionPart", { n: p.n, name: p.missing.name })}
                          </Text>
                          {p.missing.year ? <Text style={type.meta}>{p.missing.year}</Text> : null}
                        </>
                      )}
                    </Focusable>
                    <View style={{ alignSelf: "flex-start" }}>
                      <WishButton subject={p.missing.subject} kind="movie" />
                    </View>
                  </View>
                ),
              )}
              {got.data
                ? null
                : Array.from({ length: 4 }, (_, i) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: placeholders without identity
                    <CardSkeleton key={i} width={cw} />
                  ))}
            </View>
          </View>
        )}
        {sheet}
        <Notice text={act.error} danger />
        {edit && c ? (
          <>
            <View style={styles.form}>
              <Section title={t("collectionAdd")}>
                <Field label={t("searchLabel")} value={q} onChangeText={setQ} maxLength={200} />
                {found.data?.items
                  .filter((x) => !cards.some((y) => y.id === x.id))
                  .map((x) => (
                    <ThumbRow
                      key={x.id}
                      title={x.name}
                      image={poster(x)}
                      detail={cardMeta(x)}
                      end={
                        <Button
                          label={t("add")}
                          onPress={() =>
                            run(() =>
                              call(
                                api().POST("/api/v1/collections/{co}/titles", {
                                  params: { path: { co } },
                                  body: { titleId: x.id },
                                }),
                              ),
                            )
                          }
                          disabled={act.busy}
                        />
                      }
                    />
                  ))}
              </Section>
            </View>
            <View style={styles.form}>
              <Section title={t("listChange")}>
                <Field label={t("listName")} value={name ?? c.name} onChangeText={setName} maxLength={80} />
                <View style={styles.buttons}>
                  <Button
                    label={t("save")}
                    onPress={() =>
                      run(() =>
                        call(
                          api().PATCH("/api/v1/collections/{co}", {
                            params: { path: { co } },
                            body: { name: (name ?? "").trim() },
                          }),
                        ),
                      )
                    }
                    disabled={act.busy || !name?.trim()}
                  />
                  <Confirm
                    label={t("collectionDelete")}
                    ask={t("collectionDeleteAsk")}
                    onConfirm={() =>
                      act.run(async () => {
                        await call(api().DELETE("/api/v1/collections/{co}", { params: { path: { co } } }));
                        backOr("/collections")();
                      })
                    }
                  />
                </View>
              </Section>
            </View>
          </>
        ) : null}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  backdrop: { position: "absolute", top: 0, left: 0, right: 0, overflow: "hidden" },
  back: { position: "absolute", zIndex: 5 },
  column: { width: "100%", alignSelf: "center", gap: space[8], paddingBottom: space[12] },
  head: { gap: space[3], maxWidth: 620 },
  collectionName: { fontSize: 44, lineHeight: 48 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: space[3], marginTop: space[2] },
  films: { gap: space[5], marginTop: space[8] },
  grid: { flexDirection: "row", flexWrap: "wrap", rowGap: space[8], alignItems: "flex-start" },
  absent: {
    aspectRatio: 2 / 3,
    alignItems: "center",
    justifyContent: "center",
    padding: space[3],
    borderRadius: radius.md,
    borderWidth: 1.5,
    borderStyle: "dashed",
    borderColor: color.requested,
  },
  rows: { gap: space[2] },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: space[2] },
  form: { backgroundColor: color.ink2, borderRadius: radius.md, padding: space[5], maxWidth: 640 },
});
