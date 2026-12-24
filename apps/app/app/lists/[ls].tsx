// One list, in the ListsDesk language: My list (titles, and wanted titles not in the library yet), a playlist (films
// and episodes, in order, each playable) or a smart list (the titles its filter matches now, as posters). Up moves an
// entry one place; playlists and smart lists can be renamed or deleted, My list cannot. Smart lists' cards carry the
// card menu; Back from a title puts the place back (src/place-ui.ts).

import type { Schemas } from "@catodi/client";
import { Button, color, Empty, Field, Notice, Page, radius, Section, Skeleton, space, type } from "@catodi/ui-core";
import { useQueryClient } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { api, call, serverBase } from "../../src/api";
import { useTitleMenu } from "../../src/cardmenu";
import { CardGrid } from "../../src/cards";
import { useAction, useLoad } from "../../src/hooks";
import { entryLabel, moveUpBefore, smartFields, smartFilter } from "../../src/household";
import { t } from "../../src/i18n";
import { artUrl } from "../../src/library";
import { SmartForm, ThumbRow, usePageBack } from "../../src/listparts";
import { entryPoster, listCaption } from "../../src/lists";
import { openDiscover } from "../../src/open-subject";
import { usePlace } from "../../src/place-ui";
import { useScope } from "../../src/query";
import { useListEntries } from "../../src/screens";
import { setOnList } from "../../src/title";
import { backOr, Confirm, Failed, playOver } from "../../src/ui";

export default function List() {
  const { ls } = useLocalSearchParams<{ ls: string }>();
  const lists = useLoad(() => call(api().GET("/api/v1/me/lists")), []);
  const entries = useListEntries(ls);
  const list = lists.data?.items.find((l) => l.id === ls);
  const [editing, setEditing] = useState(false);
  const act = useAction();
  const scope = useScope();
  const qc = useQueryClient();
  const run = (go: () => Promise<unknown>) =>
    act.run(async () => {
      await go();
      await entries.refetch();
      lists.reload();
    });
  const path = (ref: string) => ({ params: { path: { ls, ref } } });
  const items = entries.data?.pages.flatMap((p) => p.items) ?? [];
  const title = list ? (list.name ?? t("myList")) : t("loading");
  const back = usePageBack("/lists");
  const { menu, sheet } = useTitleMenu();
  const place = usePlace(!!entries.data);

  if (lists.data && !list)
    return (
      <Page title={t("listGone")} back={back}>
        <Empty title={t("listGone")} action={<Button label={t("back")} onPress={backOr("/lists")} />} />
      </Page>
    );

  return (
    <Page title={title} back={back} maxWidth={1100} loading={!list && !lists.error}>
      {/* A failed load says so with Retry; the skeleton stays only while something is still on its way. */}
      <Failed of={lists} />
      <Failed of={entries} />
      {!list && !lists.error ? <Skeleton style={{ height: 22, width: 140, borderRadius: radius.xs }} /> : null}
      {!entries.data && !entries.error
        ? Array.from({ length: 4 }, (_, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: placeholders without identity
            <Skeleton key={i} style={{ height: 96, borderRadius: radius.md }} />
          ))
        : null}
      {list ? (
        <View style={styles.head}>
          <Text style={[type.body, styles.grow, { color: color.sand }]}>
            {list.kind === "watchlist"
              ? t("listsToWatch", { n: list.entries })
              : listCaption(
                  list,
                  t(list.kind === "smart" ? "listSmart" : "listPlaylist"),
                  t("listMatches", { n: list.entries }),
                )}
          </Text>
          {list.kind !== "watchlist" ? (
            <Button
              label={t("listEdit")}
              icon="gear"
              variant="outline"
              pressed={editing}
              onPress={() => setEditing(!editing)}
            />
          ) : null}
        </View>
      ) : null}
      {list && editing ? <EditList list={list} done={() => setEditing(false)} reload={lists.reload} /> : null}
      {entries.data && !items.length ? (
        <Empty title={t(list?.kind === "smart" ? "listSmartEmpty" : "listEmpty")} />
      ) : null}
      {list?.kind === "smart" ? (
        <View ref={place}>
          <CardGrid cards={items.flatMap((e) => (e.card ? [e.card] : []))} menu={menu} />
        </View>
      ) : (
        <View ref={place} style={styles.rows}>
          {items.map((e, i) => {
            const l = entryLabel(e);
            const up = moveUpBefore(items, i, (x) => x.ref);
            const poster = entryPoster(e);
            return (
              <ThumbRow
                key={e.ref}
                title={l.name}
                image={poster ? artUrl(poster, serverBase()) : null}
                detail={e.wanted ? t("listWanted") : undefined}
                end={
                  <>
                    {l.itemId ? (
                      <Button
                        label={t("play")}
                        name={`${t("play")}, ${l.name}`}
                        icon="play"
                        onPress={() => e.item && playOver(e.item.item)}
                      />
                    ) : l.titleId || e.wanted ? (
                      <Button
                        label={t("open")}
                        name={`${t("open")}, ${l.name}`}
                        onPress={() => openDiscover({ titleId: l.titleId, subject: e.ref })}
                      />
                    ) : null}
                    {up ? (
                      <Button
                        label={t("moveUp")}
                        name={`${t("moveUp")}, ${l.name}`}
                        variant="ghost"
                        onPress={() =>
                          run(() =>
                            call(
                              api().POST("/api/v1/me/lists/{ls}/entries/{ref}/move", {
                                ...path(e.ref),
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
                      name={`${t("remove")}, ${l.name}`}
                      onPress={() =>
                        run(async () => {
                          await call(api().DELETE("/api/v1/me/lists/{ls}/entries/{ref}", path(e.ref)));
                          if (list?.kind !== "watchlist") return;
                          // The title page and Home's cards show My list too: no old label after Back.
                          setOnList(qc, scope, e.ref, false);
                          void qc.invalidateQueries({ queryKey: [...scope, "watchlist", "refs"] });
                        })
                      }
                      disabled={act.busy}
                      danger
                    />
                  </>
                }
              />
            );
          })}
        </View>
      )}
      {entries.hasNextPage ? (
        <Button
          label={t("browseMore")}
          onPress={() => void entries.fetchNextPage()}
          disabled={entries.isFetchingNextPage}
        />
      ) : null}
      <Notice text={act.error ?? lists.error ?? null} danger />
      {sheet}
    </Page>
  );
}

/** A playlist's or smart list's name, a smart list's rules, and Delete: under the title, behind Edit. */
function EditList({ list, done, reload }: { list: Schemas["List"]; done: () => void; reload: () => void }) {
  const [name, setName] = useState(list.name ?? "");
  const [rules, setRules] = useState(smartFields(list.filter));
  const act = useAction();
  const qc = useQueryClient();
  const scope = useScope();
  const save = () =>
    act.run(async () => {
      await call(
        api().PATCH("/api/v1/me/lists/{ls}", {
          params: { path: { ls: list.id } },
          body: { name: name.trim(), ...(list.kind === "smart" ? { filter: smartFilter(rules, list.filter) } : {}) },
        }),
      );
      reload();
      void qc.invalidateQueries({ queryKey: [...scope, "list-entries", list.id] });
      done();
    });
  return (
    <View style={styles.form}>
      <Section title={t("listChange")}>
        <Field label={t("listName")} value={name} onChangeText={setName} maxLength={60} />
        {list.kind === "smart" ? <SmartForm value={rules} set={setRules} /> : null}
        <View style={styles.buttons}>
          <Button label={t("save")} primary onPress={save} disabled={act.busy || !name.trim()} />
          <Button label={t("cancel")} variant="ghost" onPress={done} />
          <Confirm
            label={t("listDelete")}
            ask={t("listDeleteAsk")}
            onConfirm={() =>
              act.run(async () => {
                await call(api().DELETE("/api/v1/me/lists/{ls}", { params: { path: { ls: list.id } } }));
                backOr("/lists")();
              })
            }
          />
        </View>
        <Notice text={act.error} danger />
      </Section>
    </View>
  );
}

const styles = StyleSheet.create({
  rows: { gap: space[2] },
  head: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space[3] },
  grow: { flexGrow: 1, flexShrink: 1 },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: space[2] },
  form: { backgroundColor: color.ink2, borderRadius: radius.md, padding: space[5], maxWidth: 640 },
});
