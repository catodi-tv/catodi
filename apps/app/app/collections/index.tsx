// Collections (products/video/collections), in the ListsDesk language: the household's, from TMDB and made by hand,
// with at least one title the profile may see, as posters (each a real link). People with the manage-collections flag
// make new ones. The grid holds its size while loading; Back from a collection puts the place back.
import {
  Button,
  CardSkeleton,
  Empty,
  Field,
  maxContent,
  Notice,
  Page,
  PosterCard,
  posterWidth,
  space,
} from "@catodi/ui-core";
import { router } from "expo-router";
import { useState } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import { api, call, serverBase } from "../../src/api";
import { useAction, useLoad } from "../../src/hooks";
import { t } from "../../src/i18n";
import { artUrl } from "../../src/library";
import { NewForm, usePageBack } from "../../src/listparts";
import { usePlace } from "../../src/place-ui";
import { useSession } from "../../src/session";
import { Failed } from "../../src/ui";

export default function Collections() {
  const { me } = useSession();
  const { width } = useWindowDimensions();
  // ponytail: the first 200 collections; a cursor when a household has more.
  const cols = useLoad(() => call(api().GET("/api/v1/collections", { params: { query: { limit: 200 } } })), []);
  const [making, setMaking] = useState(false);
  const [name, setName] = useState("");
  const act = useAction();
  const place = usePlace(!!cols.data);
  const w = posterWidth(width);
  const open = (co: string) => router.push({ pathname: "/collections/[co]", params: { co } });
  const create = () =>
    act.run(async () => {
      const made = await call(api().POST("/api/v1/collections", { body: { name: name.trim() } }));
      open(made.id);
    });

  const back = usePageBack("/lists");
  return (
    <Page title={t("collectionsTitle")} back={back} maxWidth={maxContent}>
      {me?.flags.manageCollections ? (
        <View style={styles.row}>
          <Button label={t("collectionNew")} icon="plus" variant="outline" onPress={() => setMaking(!making)} />
        </View>
      ) : null}
      {making ? (
        <NewForm title={t("collectionNew")} onCancel={() => setMaking(false)}>
          <Field
            label={t("listName")}
            value={name}
            onChangeText={setName}
            onSubmitEditing={() => void (name.trim() && !act.busy && create())}
            maxLength={80}
            autoFocus
          />
          <Button label={t("listCreate")} onPress={create} primary disabled={act.busy || !name.trim()} />
          <Button label={t("cancel")} variant="ghost" onPress={() => setMaking(false)} />
          <Notice text={act.error} danger />
        </NewForm>
      ) : null}
      {cols.data && !cols.data.items.length ? <Empty title={t("collectionsNone")} /> : null}
      <View ref={place} style={[styles.grid, { gap: width < 768 ? space[3] : space[5] }]}>
        {cols.data
          ? null
          : Array.from({ length: 7 }, (_, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: placeholders without identity
              <CardSkeleton key={i} width={w} />
            ))}
        {cols.data?.items.map((c) => (
          <PosterCard
            key={c.id}
            title={c.name}
            image={c.poster ? artUrl(c.poster.url, serverBase()) : null}
            meta={[
              t("collectionTitles", { n: c.titles }),
              t(c.source === "tmdb" ? "collectionTmdb" : "collectionManual"),
            ].join(" · ")}
            width={w}
            href={`/collections/${c.id}`}
            onPress={() => open(c.id)}
          />
        ))}
      </View>
      <Failed of={cols} />
    </Page>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: "row", flexWrap: "wrap" },
  row: { flexDirection: "row", flexWrap: "wrap", gap: space[2] },
});
