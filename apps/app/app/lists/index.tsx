// Lists (ListsDesk): My list as a row of posters (wanted titles drawn as pending), playlists and smart lists as tiles,
// then the household's collections as a row. "New list" opens the form: a playlist, or a smart list from a few
// filters. Collections are made on their own page. My list holds its row's size while it loads, the rest lands at
// once below it (nothing shown moves); the title cards carry the card menu, and Back from a title puts the page,
// both rows and the focused card back (src/place-ui.ts).
import type { Schemas } from "@catodi/client";
import {
  Button,
  CardImage,
  Choice,
  ContentRow,
  color,
  Field,
  Focusable,
  gutter,
  Icon,
  isTV,
  Notice,
  PosterCard,
  type PressState,
  posterWidth,
  radius,
  Section,
  SkeletonRow,
  space,
  stateFill,
  type,
} from "@catodi/ui-core";
import { router } from "expo-router";
import { useState } from "react";
import { ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { api, call, serverBase } from "../../src/api";
import { useTitleMenu } from "../../src/cardmenu";
import { TitleCard } from "../../src/cards";
import { useAction, useLoad } from "../../src/hooks";
import { entryLabel, smartFields, smartFilter } from "../../src/household";
import { t } from "../../src/i18n";
import { artUrl } from "../../src/library";
import { SmartForm } from "../../src/listparts";
import { entryPoster, listCaption, stripPosters, tileLists } from "../../src/lists";
import { openDiscover } from "../../src/open-subject";
import { placeRow, usePlace } from "../../src/place-ui";
import { Failed } from "../../src/ui";

type Kind = "playlist" | "smart";
type List = Schemas["List"];
type Menu = ReturnType<typeof useTitleMenu>["menu"];
const art = (url: string | null) => (url ? artUrl(url, serverBase()) : null);
const openList = (ls: string) => router.push({ pathname: "/lists/[ls]", params: { ls } });
const rowArrows = () => ({ back: t("rowBack"), next: t("rowNext") });

export default function Lists() {
  const lists = useLoad(() => call(api().GET("/api/v1/me/lists")), []);
  // ponytail: the first 40 collections in the row; the collections page lists all.
  const cols = useLoad(() => call(api().GET("/api/v1/collections", { params: { query: { limit: 40 } } })), []);
  const [making, setMaking] = useState(false);
  const { width } = useWindowDimensions();
  const phone = width < 768;
  const { menu, sheet } = useTitleMenu();
  const place = usePlace(!!lists.data && !!cols.data);
  const items = lists.data?.items ?? [];
  const watchlist = items.find((l) => l.kind === "watchlist");
  const tiles = tileLists(items);
  const columns = width >= 1024 ? 3 : width >= 600 ? 2 : 1;
  // Rows run to the right edge like Home's (ContentRow reaches over the left gutter itself).
  const bleedRight = { marginRight: -gutter(width, isTV) };

  return (
    <ScrollView style={styles.page}>
      <View
        ref={place}
        role="main"
        style={[
          styles.column,
          {
            // The content is 1344 wide like Page's (collections, requests): the gutter sits outside it.
            maxWidth: isTV ? 1920 : 1344 + 2 * gutter(width),
            paddingHorizontal: gutter(width, isTV),
            paddingTop: phone ? space[4] : 40,
            paddingBottom: space[16],
          },
        ]}
      >
        <View style={styles.head}>
          <Text role="heading" aria-level={1} style={[type.t1, !phone && styles.bigTitle]}>
            {t("listsYours")}
          </Text>
          <Button label={t("listNew")} icon="plus" variant="outline" onPress={() => setMaking(!making)} />
        </View>
        {making ? <NewList onCancel={() => setMaking(false)} /> : null}
        <View style={bleedRight} {...placeRow("mylist")}>
          {watchlist ? <MyList list={watchlist} menu={menu} /> : lists.data || lists.error ? null : <SkeletonRow />}
        </View>
        {/* The rest lands in one go once lists and collections are in: new parts below never move what is shown. */}
        {(lists.data || lists.error) && (cols.data || cols.error) ? (
          <>
            {lists.data ? (
              <Section title={t("listsMixed")}>
                {tiles.length ? null : <Text style={type.meta}>{t("listsNoPlaylists")}</Text>}
                <View style={styles.tiles}>
                  {tiles.map((l) => (
                    <View key={l.id} style={{ width: `${100 / columns}%`, padding: space[2] }}>
                      <ListTile list={l} />
                    </View>
                  ))}
                </View>
              </Section>
            ) : null}
            {cols.data ? (
              <View style={bleedRight} {...placeRow("collections")}>
                <ContentRow
                  title={t("collectionsTitle")}
                  caption={t("collectionsHousehold")}
                  more={{ label: t("listsSeeAll"), onPress: () => router.push("/collections") }}
                  arrows={rowArrows()}
                >
                  {cols.data.items.length ? (
                    cols.data.items.map((c) => (
                      <PosterCard
                        key={c.id}
                        title={c.name}
                        image={art(c.poster?.url ?? null)}
                        meta={[
                          t("collectionTitles", { n: c.titles }),
                          t(c.source === "tmdb" ? "collectionTmdb" : "collectionManual"),
                        ].join(" · ")}
                        width={posterWidth(width)}
                        href={`/collections/${c.id}`}
                        onPress={() => router.push({ pathname: "/collections/[co]", params: { co: c.id } })}
                      />
                    ))
                  ) : (
                    <Text style={type.meta}>{t("collectionsNone")}</Text>
                  )}
                </ContentRow>
              </View>
            ) : null}
          </>
        ) : null}
        {/* Both fail together without a server: one message, and its Try again loads both. */}
        <Failed
          of={lists.failure && cols.failure ? { ...lists, reload: () => (lists.reload(), cols.reload()) } : lists}
        />
        {lists.failure ? null : <Failed of={cols} />}
      </View>
      {sheet}
    </ScrollView>
  );
}

/**
 * My list: its first 20 entries as posters, each title with the card menu; a wanted title is the pending card with
 * "Not in the library yet". Until the entries are in, a row of skeletons in the cards' size.
 */
function MyList({ list, menu }: { list: List; menu: Menu }) {
  const { width } = useWindowDimensions();
  const entries = useLoad(
    () => call(api().GET("/api/v1/me/lists/{ls}/entries", { params: { path: { ls: list.id }, query: { limit: 20 } } })),
    [list.id, list.updatedAt],
  );
  // The list knows its size: an empty one draws its line at once, a full one holds the row's place.
  if (!entries.data && !entries.error && list.entries > 0) return <SkeletonRow />;
  const got = entries.data?.items ?? [];
  const w = posterWidth(width);
  return (
    <>
      <ContentRow
        title={t("myList")}
        caption={t("listsToWatch", { n: list.entries })}
        more={list.entries > 0 ? { label: t("listsSeeAll"), onPress: () => openList(list.id) } : undefined}
        arrows={rowArrows()}
      >
        {got.length ? (
          got.map((e) =>
            e.card ? (
              <TitleCard key={e.ref} card={e.card} width={w} menu={menu(e.card)} />
            ) : (
              <PosterCard
                key={e.ref}
                title={entryLabel(e).name}
                image={art(entryPoster(e))}
                pending={e.wanted ? t("listWanted") : undefined}
                width={w}
                onPress={() => (e.wanted ? openDiscover({ titleId: null, subject: e.ref }) : openList(list.id))}
              />
            ),
          )
        ) : (
          <Text style={type.meta}>{t("listEmpty")}</Text>
        )}
      </ContentRow>
      <Failed of={entries} />
    </>
  );
}

/** A playlist (three poster strips) or a smart list (the filter icon), its name and "Playlist · 6 titles". */
function ListTile({ list }: { list: List }) {
  const strip = useLoad(
    () =>
      list.kind === "playlist" && list.entries > 0
        ? call(api().GET("/api/v1/me/lists/{ls}/entries", { params: { path: { ls: list.id }, query: { limit: 6 } } }))
        : Promise.resolve(null),
    [list.id, list.updatedAt],
  );
  const posters = stripPosters(strip.data?.items ?? []);
  const name = list.name ?? t("myList");
  const caption = listCaption(
    list,
    t(list.kind === "smart" ? "listSmart" : "listPlaylist"),
    t("listMatches", { n: list.entries }),
  );
  return (
    <Focusable
      accessibilityRole="link"
      aria-label={`${name}, ${caption}`}
      onPress={() => openList(list.id)}
      style={(s: PressState) => [styles.tile, { backgroundColor: stateFill(color.ink2, color.cream, s) }]}
    >
      <View style={styles.thumb} aria-hidden>
        {posters.length ? (
          posters.map((p) => <CardImage key={p} uri={art(p) ?? ""} style={styles.strip} />)
        ) : (
          <View style={styles.thumbIcon}>
            <Icon name={list.kind === "smart" ? "filter" : "list"} size={32} tint={color.amber} />
          </View>
        )}
      </View>
      <View style={styles.tileText}>
        <Text style={type.t3}>{name}</Text>
        <Text style={type.meta}>{caption}</Text>
      </View>
    </Focusable>
  );
}

/** The new-list form: a name and the kind; a smart list adds films or shows, a minimum rating, unwatched and sort. */
function NewList({ onCancel }: { onCancel: () => void }) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<Kind>("playlist");
  const [rules, setRules] = useState(smartFields(null));
  const act = useAction();
  const create = () =>
    act.run(async () => {
      const made = await call(
        api().POST("/api/v1/me/lists", {
          body: {
            kind,
            name: name.trim(),
            ...(kind === "smart" ? { filter: smartFilter(rules) } : {}),
          },
        }),
      );
      openList(made.id);
    });
  return (
    <View style={styles.form}>
      <Section title={t("listNew")}>
        <Field label={t("listName")} value={name} onChangeText={setName} maxLength={60} />
        <Choice<Kind>
          label={t("listKind")}
          value={kind}
          onChange={setKind}
          options={[
            { value: "playlist", label: t("listPlaylist") },
            { value: "smart", label: t("listSmart") },
          ]}
        />
        {kind === "smart" ? <SmartForm value={rules} set={setRules} /> : null}
        <View style={styles.newRow}>
          <Button label={t("listCreate")} onPress={create} primary disabled={act.busy || !name.trim()} />
          <Button label={t("cancel")} variant="ghost" onPress={onCancel} />
        </View>
        <Notice text={act.error} danger />
      </Section>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  column: { width: "100%", alignSelf: "center", gap: 40 },
  head: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    alignItems: "flex-end",
    gap: space[6],
  },
  bigTitle: { fontSize: 40, lineHeight: 44 },
  newRow: { flexDirection: "row", flexWrap: "wrap", gap: space[2] },
  form: { backgroundColor: color.ink2, borderRadius: radius.md, padding: space[5], maxWidth: 640 },
  tiles: { flexDirection: "row", flexWrap: "wrap", margin: -space[2] },
  tile: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[4],
    padding: space[4],
    borderRadius: radius.md,
  },
  thumb: {
    width: 96,
    height: 72,
    borderRadius: radius.sm,
    overflow: "hidden",
    flexDirection: "row",
    backgroundColor: color.ink3,
  },
  strip: { flex: 1, height: "100%" },
  thumbIcon: { flex: 1, alignItems: "center", justifyContent: "center" },
  tileText: { flex: 1, minWidth: 0, gap: 2 },
});
