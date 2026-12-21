// The library parts on the design system: the title card (ui-core PosterCard fed with the server's Card), rows
// and grids of cards, skeletons in the same shape and the chip bar. The library's tabs moved to the shell (ui.tsx).
import type { Schemas } from "@catodi/client";
import { badgeLabels, yearRating } from "@catodi/client/home";
import {
  type CardMenu,
  CardSkeleton,
  Chip,
  Chips,
  ContentRow,
  gutter,
  isTV,
  Picture,
  PosterCard,
  posterWidth,
  radius,
  Skeleton,
  size,
  space,
  tvSafe,
} from "@catodi/ui-core";
import { router } from "expo-router";
import { type ReactNode, useState } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import { serverBase } from "./api.ts";
import { chunk, gridCard } from "./home.ts";
import { lang, t } from "./i18n.ts";
import { artUrl, type Chips as ChipState, episodeBand, langName, toggleChip } from "./library.ts";

export type Card = Schemas["Card"];
export type Art = Schemas["Image"] | null;

/** Card width by window width (components/PosterCard: 120 / 136 / 176, TV 240). */
export const cardWidth = posterWidth;

/** A picture from the server; decorative (the card or page names it), so screen readers skip it. */
export function Art({ art, width, ratio }: { art: Art; width: number | `${number}%`; ratio: number }) {
  return (
    <View style={{ width }}>
      <Picture uri={art ? artUrl(art.url, serverBase()) : null} ratio={ratio} />
    </View>
  );
}

/** "2016 · ★ 7.8", the card's meta line (the star is IMDb's rating); no type label and no language chips (the filter has the languages). */
export function cardMeta(c: Card): string {
  return [yearRating(c, lang()), c.availability === "missing" ? t("cardMissing") : null].filter(Boolean).join(" · ");
}

/** A series card's band, from the server's counts (W9.1); null for films. */
export const cardBand = (c: Card) => (c.kind === "series" ? episodeBand(c.eps, lang(), t) : null);

/** "Serie", for the accessible name only; the visible card has no type label. */
export const cardKind = (c: Card) => (c.kind === "series" ? t("requestKindSeries") : undefined);

/** The card's accessible name: name, kind and meta, the episode band. */
export const cardLabel = (c: Card) =>
  [c.name, [cardKind(c), cardMeta(c)].filter(Boolean).join(" · "), cardBand(c)?.label].filter(Boolean).join(", ");

export { badgeLabels };

/** What every poster card of a title shows: name, art, the kind and meta line, the episode band, the label. */
export const cardFace = (c: Card) => ({
  badges: badgeLabels(c.badges),
  title: c.name,
  image: c.poster ? artUrl(c.poster.url, serverBase()) : null,
  meta: cardMeta(c) || undefined,
  eps: cardBand(c),
  label: cardLabel(c),
  missing: c.availability === "missing",
});

/** A search hit's reason, when its own name does not say why it matched: another name, the person, or the plot's words. */
export const whyLine = (
  c: Card & { why?: { kind: "title" | "overview" | "person"; text: string } | null },
): string | undefined =>
  c.why
    ? c.why.kind === "title"
      ? t("searchWhyTitle", { name: c.why.text })
      : c.why.kind === "person"
        ? t("searchWhyPerson", { name: c.why.text })
        : t("searchWhyOverview", { text: c.why.text.replace(/^…\s*|\s*…$/g, "") })
    : undefined;

/** The title page's address (the card's real link). */
export const titleHref = (ti: string) => `/title/${ti}`;

/**
 * A title's card: one link to its title page (a real `href` on the web) and, when the screen passes `menu`, the
 * card menu (⋯, right-click, long press) with the screen's items.
 */
export function TitleCard({ card, width, menu }: { card: Card; width: number; menu?: CardMenu }) {
  return (
    <PosterCard
      href={titleHref(card.id)}
      menu={menu}
      {...cardFace(card)}
      why={whyLine(card)}
      width={width}
      onPress={() => router.push({ pathname: "/title/[ti]", params: { ti: card.id } })}
    />
  );
}

/** A named row of cards that scrolls sideways (the row, never the page); hidden when empty. */
export function CardRow({
  title,
  caption,
  cards,
  menu,
}: {
  title: string;
  caption?: string;
  cards: Card[];
  /** Each card's menu, from the screen. */
  menu?: (c: Card) => CardMenu;
}) {
  const w = cardWidth(useWindowDimensions().width);
  if (cards.length === 0) return null;
  return (
    <ContentRow title={title} caption={caption} arrows={{ back: t("rowBack"), next: t("rowNext") }}>
      {cards.map((c) => (
        <TitleCard key={c.id} card={c} width={w} menu={menu?.(c)} />
      ))}
    </ContentRow>
  );
}

/**
 * A grid of cards that fills its own width: as many columns as fit (3 on a phone, 7 at 1440), sharing the width so
 * both edges are flush. Until it is measured it assumes the window minus the gutters. While loading, `skeletons`
 * draws that many cards' still blocks in the same columns, so the cards land in place.
 */
export function CardGrid({
  cards,
  menu,
  skeletons = 0,
}: {
  cards: Card[];
  menu?: (c: Card) => CardMenu;
  skeletons?: number;
}) {
  const { width } = useWindowDimensions();
  const [measured, setMeasured] = useState(0);
  const phone = width < 768;
  const gap = gridGaps(phone);
  const { card } = gridCard(measured || width - 2 * (isTV ? tvSafe.x : gutter(width)), gridMin(phone), gap.column);
  return (
    <View
      style={[styles.grid, { columnGap: gap.column, rowGap: gap.row }]}
      onLayout={(e) => setMeasured(e.nativeEvent.layout.width)}
      aria-busy={skeletons > 0 || undefined}
      accessibilityLabel={skeletons > 0 ? t("loading") : undefined}
    >
      {cards.map((c) => (
        <TitleCard key={c.id} card={c} width={card} menu={menu?.(c)} />
      ))}
      {Array.from({ length: skeletons }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: placeholders without identity
        <CardSkeleton key={i} width={card} />
      ))}
    </View>
  );
}

/** CardGrid's gaps (between columns, between rows) and its least card width. */
const gridGaps = (phone: boolean) => ({
  column: isTV ? space[8] : phone ? space[3] : space[5],
  row: phone ? space[5] : space[8],
});
const gridMin = (phone: boolean) => (isTV ? 240 : phone ? 100 : 160);

/**
 * CardGrid cut into rows for a virtualised page (native Browse: a FlatList of rows mounts only the rows near the
 * screen). `width` is the grid's own width; the cards size as in CardGrid.
 */
export function useGridRows(cards: Card[], width: number) {
  const phone = useWindowDimensions().width < 768;
  const gap = gridGaps(phone);
  const { cols, card } = gridCard(width, gridMin(phone), gap.column);
  return { rows: chunk(cards, cols), card, gap };
}

/** One row of `useGridRows`. */
export const GridRow = ({
  cards,
  width,
  gap,
  menu,
}: {
  cards: Card[];
  width: number;
  gap: number;
  menu?: (c: Card) => CardMenu;
}) => (
  <View style={{ flexDirection: "row", columnGap: gap }}>
    {cards.map((c) => (
      <TitleCard key={c.id} card={c} width={width} menu={menu?.(c)} />
    ))}
  </View>
);

/** Loading: still blocks in the cards' exact size (art, name and meta lines), after 300 ms; never a spinner. */
export function SkeletonCards({ n = 8 }: { n?: number }) {
  const w = cardWidth(useWindowDimensions().width);
  return (
    <View style={styles.grid} aria-busy accessibilityLabel={t("loading")}>
      {Array.from({ length: n }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: placeholders without identity
        <CardSkeleton key={i} width={w} />
      ))}
    </View>
  );
}

/**
 * The language chips (components/Chip: on by fill only); a tap changes them for this session (`lang`). Until the
 * screen's chips are in (`chips` undefined), a still block of one chip row holds their place: a household has
 * libraries in several languages as a rule, so the content below does not move when they land.
 */
export function ChipBar({ chips, onChange }: { chips?: ChipState; onChange: (next: string[]) => void }) {
  if (!chips) return <Skeleton style={styles.chipsSkeleton} />;
  if (chips.langs.length < 2) return null;
  return (
    <Chips label={t("chipsLabel")}>
      {chips.langs.map((l) => (
        <Chip
          key={l}
          label={langName(l)}
          on={chips.selected.includes(l)}
          onPress={() => onChange(toggleChip(chips, l))}
        />
      ))}
    </Chips>
  );
}

/** A block of wrapped pills. */
export const Pills = ({ children, label }: { children: ReactNode; label?: string }) => (
  <View role={label ? "group" : undefined} aria-label={label} style={styles.pills}>
    {children}
  </View>
);

const styles = StyleSheet.create({
  grid: { flexDirection: "row", flexWrap: "wrap", gap: space[4] },
  pills: { flexDirection: "row", flexWrap: "wrap", flexShrink: 1, gap: space[2] },
  chipsSkeleton: { height: isTV ? size.tvButton : 36, width: 240, maxWidth: "100%", borderRadius: radius.pill },
});
