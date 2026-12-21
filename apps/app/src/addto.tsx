// "Add to": a title onto the profile's playlists and manual collections, from the title page's More menu and a card's
// menu. Its own module so cardmenu.tsx and titleparts.tsx do not import each other.
import type { Schemas } from "@catodi/client";
import { Button, Notice, Section } from "@catodi/ui-core";
import { useState } from "react";
import { api, call } from "./api.ts";
import { Pills } from "./cards.tsx";
import { useAction, useLoad } from "./hooks.ts";
import { t } from "./i18n.ts";
import { useSession } from "./session.tsx";
import { Failed } from "./ui.tsx";

/** A movie's item onto one of the profile's playlists; manual collections take the title (manage-collections flag). */
export function AddTo({ ti, itemId }: { ti: string; itemId: string | null }) {
  const { me } = useSession();
  const manage = !!me?.flags.manageCollections;
  const lists = useLoad(
    () => (itemId ? call(api().GET("/api/v1/me/lists")) : Promise.resolve({ items: [] as Schemas["List"][] })),
    [itemId],
  );
  const cols = useLoad(
    () =>
      manage
        ? call(api().GET("/api/v1/collections", { params: { query: { limit: 200 } } }))
        : Promise.resolve({ items: [] as Schemas["Collection"][], nextCursor: null }),
    [manage],
  );
  const act = useAction();
  const [done, setDone] = useState<string | null>(null);
  const playlists = (lists.data?.items ?? []).filter((l) => l.kind === "playlist");
  const manual = (cols.data?.items ?? []).filter((c) => c.source === "manual");
  if (!playlists.length && !manual.length)
    return lists.error ? <Failed of={lists} /> : lists.data ? <Notice text={t("addToNone")} /> : null;
  const add = (name: string, go: () => Promise<unknown>) =>
    act.run(async () => {
      await go();
      setDone(t("addedTo", { name }));
    });
  return (
    <Section title={t("addToTitle")}>
      <Pills>
        {itemId
          ? playlists.map((l) => (
              <Button
                key={l.id}
                label={l.name ?? ""}
                onPress={() =>
                  add(l.name ?? "", () =>
                    call(
                      api().POST("/api/v1/me/lists/{ls}/entries", {
                        params: { path: { ls: l.id } },
                        body: { ref: itemId },
                      }),
                    ),
                  )
                }
                disabled={act.busy}
              />
            ))
          : null}
        {manual.map((c) => (
          <Button
            key={c.id}
            label={c.name}
            onPress={() =>
              add(c.name, () =>
                call(
                  api().POST("/api/v1/collections/{co}/titles", {
                    params: { path: { co: c.id } },
                    body: { titleId: ti },
                  }),
                ),
              )
            }
            disabled={act.busy}
          />
        ))}
      </Pills>
      <Notice text={act.error ?? done} danger={!!act.error} />
    </Section>
  );
}
