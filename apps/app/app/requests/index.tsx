// My requests (core/requests spec §4, §9; board WishesDesk): find a film or series outside the library (TMDB, through
// the server) and request it where a target exists, then follow each request's status and phase. Pending ones can be
// withdrawn, available ones opened. From 1024 the finder and the list sit side by side, below that one under the other.
// Back from a title opened here puts the scroll position back (src/place-ui.ts).
import { Button, color, Empty, Field, Notice, Page, Picture, radius, space, type } from "@catodi/ui-core";
import { useQuery } from "@tanstack/react-query";
import { router } from "expo-router";
import { useEffect, useState } from "react";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { api, call } from "../../src/api";
import { t } from "../../src/i18n";
import { usePlace } from "../../src/place-ui";
import { useScope } from "../../src/query";
import { canRequest } from "../../src/requests";
import {
  Overline,
  RequestButtons,
  RequestRow,
  RequestTabs,
  useRequestAction,
  useRequests,
} from "../../src/requests-ui";
import { queryError } from "../../src/screens";
import { useSession } from "../../src/session";
import { Failed } from "../../src/ui";

const openTitle = (ti: string) => router.push({ pathname: "/title/[ti]", params: { ti } });

export default function Requests() {
  const { me } = useSession();
  const allowed = canRequest(me);
  const wide = useWindowDimensions().width >= 1024;
  const scope = useScope();
  const [text, setText] = useState("");
  const [q, setQ] = useState("");
  useEffect(() => {
    const id = setTimeout(() => setQ(text.trim()), 300);
    return () => clearTimeout(id);
  }, [text]);
  const found = useQuery({
    queryKey: [...scope, "requests", "search", q],
    queryFn: () => call(api().GET("/api/v1/requests/search", { params: { query: { q } } })),
    enabled: allowed && q.length >= 2,
  });
  const mine = useRequests({ mine: true }, allowed);
  const cancel = useRequestAction((rq: string) =>
    call(api().POST("/api/v1/requests/{rq}/cancel", { params: { path: { rq } } })),
  );
  const place = usePlace(!!mine.data);
  const items = mine.data?.items ?? [];
  const hits = found.data?.items ?? [];

  return (
    <Page title={t("requestsTitle")} maxWidth={1344}>
      {/* The heading first, the switch under it (the design; VAPP-21). */}
      <RequestTabs />
      {!allowed ? (
        <Notice text={t("request.not-allowed")} />
      ) : (
        <View ref={place} style={[styles.columns, wide && styles.wide]}>
          <View style={wide ? styles.finder : null}>
            <Overline title={t("requestsFind")}>
              <Field label={t("requestsFindLabel")} value={text} onChangeText={setText} inputMode="search" />
              <Failed of={found} />
              {q.length >= 2 && found.data && hits.length === 0 ? <Notice text={t("searchNone", { q })} /> : null}
              {hits.length > 0 ? (
                <View style={styles.group}>
                  {hits.map((x, i) => (
                    <View key={x.subject} style={[styles.li, i > 0 && styles.hair]}>
                      <View style={styles.thumb}>
                        <Picture uri={x.posterUrl} ratio={2 / 3} small />
                      </View>
                      <View style={styles.liText}>
                        <Text style={type.label}>{x.year ? `${x.name} (${x.year})` : x.name}</Text>
                        <Text style={type.meta}>
                          {[
                            t(x.kind === "movie" ? "requestKindMovie" : "requestKindSeries"),
                            x.titleId ? t("requestInLibrary") : null,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </Text>
                      </View>
                      <View style={styles.actions}>
                        {x.titleId ? (
                          <Button
                            label={t("heroOpen")}
                            variant="outline"
                            onPress={() => openTitle(x.titleId as string)}
                          />
                        ) : null}
                        {/* Catodi has no album targets (album is Catodi Music's kind in the shared contract). */}
                        <RequestButtons
                          subject={x.subject}
                          kind={x.kind as "movie" | "series"}
                          have={x.have}
                          what={x.name}
                          primary
                        />
                      </View>
                    </View>
                  ))}
                </View>
              ) : null}
            </Overline>
          </View>
          <View style={styles.grow}>
            <Overline title={t("requestsMine")}>
              <Failed of={mine} />
              <Notice text={cancel.error ? queryError(cancel) : null} danger />
              {mine.data && items.length === 0 ? (
                <Empty title={t("requestsNone")} body={t("requestsNoneBody")} />
              ) : null}
              {items.map((r) => (
                <RequestRow
                  key={r.id}
                  r={r}
                  end={
                    r.status === "pending" ? (
                      <Button
                        label={t("requestCancel")}
                        variant="outline"
                        onPress={() => cancel.mutate(r.id)}
                        disabled={cancel.isPending}
                      />
                    ) : r.status === "available" && r.titleId ? (
                      <Button
                        label={t("requestWatch")}
                        variant="outline"
                        onPress={() => openTitle(r.titleId as string)}
                      />
                    ) : null
                  }
                />
              ))}
            </Overline>
          </View>
        </View>
      )}
    </Page>
  );
}

const styles = StyleSheet.create({
  columns: { gap: space[8] },
  wide: { flexDirection: "row", alignItems: "flex-start", gap: space[12] },
  finder: { width: 520 },
  grow: { flex: 1, minWidth: 0 },
  group: { borderRadius: radius.md, backgroundColor: color.ink2, overflow: "hidden" },
  li: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space[3],
    minHeight: 56,
    paddingVertical: 10,
    paddingHorizontal: space[4],
  },
  hair: { boxShadow: `inset 0 1px 0 ${color.line}` },
  thumb: { width: 44 },
  liText: { flexGrow: 1, flexShrink: 1, flexBasis: 140, gap: 2 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: space[2], maxWidth: "100%" },
});
