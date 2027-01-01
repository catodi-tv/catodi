// Home's own parts (boards Main, PhoneHome, PhoneHomeMore; README "Home rhythm" and build defaults 9, 10): the
// picked hero with its kicker and dots, the spotlight "Für heute Abend", and the Continue watching card with its
// 16:9 art (a poster inside the frame when the title has no backdrop). The words and the play target come from
// home.ts; the data is the home screen as the server sends it (each title once), never reordered here.
import type { Schemas } from "@catodi/client";
import { playTarget } from "@catodi/client/playback";
import {
  Button,
  type CardMenu,
  color,
  Edge,
  gutter,
  Hero,
  HeroImage,
  heroHeight,
  isTV,
  PosterCard,
  radius,
  space,
  type,
  Veil,
} from "@catodi/ui-core";
import { router } from "expo-router";
import { useContext, useState } from "react";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { api, call, serverBase } from "./api.ts";
import { useMyList } from "./cardmenu.tsx";
import { cardMeta } from "./cards.tsx";
import { heroKicker, heroPlay, KICKER, nextUpMeta, progressOf } from "./home.ts";
import { t } from "./i18n.ts";
import { artUrl } from "./library.ts";
import { playOver } from "./ui.tsx";

type Pick = Schemas["Hero"];
type ContinueCardData = Schemas["ContinueCard"];

export const art = (i: Schemas["Image"] | null) => (i ? artUrl(i.url, serverBase()) : null);
export const openTitle = (ti: string) => router.push({ pathname: "/title/[ti]", params: { ti } });
/** Home skips the title page: it goes under the player (src/nav.ts `playOverTitle`). */
const play = (item: Parameters<typeof playOver>[0], start?: number) =>
  playOver(item, start === undefined ? {} : { start: String(start) });

/**
 * Home's hero is shorter than the backdrop's board height: its text sits where boards Main and PhoneHome put it and
 * the rows rise into the backdrop's faded end.
 */
export const homeHero = (w: number) => (isTV ? heroHeight(w) : w < 768 ? 510 : 600);

/**
 * Play a pick (hero or spotlight): the entry Home already knows (a continue pick), else a film's best copy or a
 * series' first available episode from the title screen; without either the title page opens.
 */
async function playPick(p: Pick) {
  const known = heroPlay(p, t);
  if (known.item && p.resume) return play(p.resume.item, known.startMs);
  const screen = await call(
    api().GET("/api/v1/screens/title/{ti}", { params: { path: { ti: p.id }, query: {} } }),
  ).catch(() => null);
  // The shared rule (as on the title page): a film's first copy, a series' next-up episode, else its first one.
  const it = screen ? playTarget(screen) : null;
  return it ? play({ id: it, titleId: p.id, season: null }) : openTitle(p.id);
}

/**
 * The hero: the day's pick, one title at a time. Its kicker says why it is here; "Abspielen" / "S1 · F1 abspielen" /
 * "Fortsetzen ab …" in amber, "Details zeigen" beside it, My list from 768. It changes only by the dots, the arrows
 * on hover or focus and ← / → (desktop) or a swipe (phone, dots announced): ui-core's Hero does all of it, with no
 * timer (D20).
 */
export function HomeHero({ heroes, focusKey = 0 }: { heroes: Pick[]; focusKey?: number }) {
  const { width } = useWindowDimensions();
  const [index, setIndex] = useState(0);
  const list = useMyList();
  const count = heroes.length;
  const i = Math.min(index, count - 1); // the chips can shorten the list
  const h = heroes[i] as Pick;
  const main = heroPlay(h, t);
  const listed = list.on(h.id);
  const large = !isTV;
  return (
    <View role="region" aria-label={t("heroLabel")} aria-roledescription="carousel">
      <Hero
        image={art(h.backdrop)}
        overline={heroKicker(h, t)}
        title={h.name}
        logo={art(h.logo)}
        logoRatio={h.logo && h.logo.h ? h.logo.w / h.logo.h : null}
        facts={[cardMeta(h)].filter(Boolean)}
        overview={h.overview}
        actions={
          <>
            <Button
              // A new key takes the focus again (TV Home's Back to the top, ATV-5).
              key={focusKey}
              label={main.label}
              icon="play"
              primary
              large={large}
              glow
              autoFocus
              onPress={() => void playPick(h)}
            />
            <Button label={t("heroOpen")} variant="glass" large={large} onPress={() => openTitle(h.id)} />
            {width >= 768 && !isTV ? (
              <Button
                label={t(listed ? "homeOnMyList" : "myListAdd")}
                icon={listed ? "check" : "plus"}
                iconOnly
                variant="glass"
                large
                onPress={() => void list.toggle(h.id)}
              />
            ) : null}
          </>
        }
        dots={{
          count,
          index: i,
          label: t("heroPosition", { n: i + 1, total: count }),
          onChange: setIndex,
          item: (n) => t("heroItem", { n: n + 1 }),
          prev: t("heroPrev"),
          next: t("heroNext"),
        }}
        height={homeHero(width)}
      />
    </View>
  );
}

/**
 * Für heute Abend (`spot`): one unwatched title on its big backdrop, between the new titles and Entdecken. Desktop
 * 420px with the veil from the left, phone a tall 440px card with the veil from the bottom. Not on TV: Home shows
 * the pick there as a plain row.
 */
export function Spotlight({ pick }: { pick: Pick }) {
  const { width } = useWindowDimensions();
  const phone = width < 768;
  const edge = useContext(Edge) ?? gutter(width, isTV);
  const list = useMyList();
  const listed = list.on(pick.id);
  const meta = cardMeta(pick);
  return (
    <View
      role="region"
      aria-label={t("homeTonight")}
      style={[styles.spot, phone ? styles.spotPhone : null, { marginRight: edge }]}
    >
      {pick.backdrop ? <HeroImage uri={art(pick.backdrop) ?? ""} style={styles.art} /> : null}
      {/* As ui-core's Backdrop: the picture stops 1px short, the veil reaches 2px past (clipped), so no lit last row. */}
      <View style={styles.veil}>
        <Veil kind={phone ? "bottom" : "left"} />
      </View>
      <View style={[styles.spotText, phone ? styles.spotTextPhone : null]}>
        <Text style={[type.overline, { color: color.amber }]}>
          {/* The phone board keeps the kicker short; desktop adds why (board Main). */}
          {phone ? t("homeTonight") : [t("homeTonight"), t(KICKER[pick.reason])].join(" · ")}
        </Text>
        <Text role="heading" aria-level={2} style={phone ? type.displaySm : type.t1}>
          {pick.name}
        </Text>
        <View style={styles.facts}>
          {meta ? <Text style={[phone ? type.caption : type.body, { color: color.sand }]}>{meta}</Text> : null}
        </View>
        {pick.overview && !phone ? (
          <Text style={[type.bodyLg, { color: color.sand }]} numberOfLines={2}>
            {pick.overview}
          </Text>
        ) : null}
        <View style={styles.actions}>
          <Button label={heroPlay(pick, t).label} icon="play" primary onPress={() => void playPick(pick)} />
          <Button label={t("homeDetails")} variant="glass" onPress={() => openTitle(pick.id)} />
          <Button
            label={t(listed ? "homeOnMyList" : "myListAdd")}
            icon={listed ? "check" : "plus"}
            iconOnly
            variant="glass"
            onPress={() => void list.toggle(pick.id)}
          />
        </View>
      </View>
    </View>
  );
}

/**
 * Continue watching (16:9): the server's art (backdrop, else the episode's still, else the poster standing inside
 * the frame, `nobd`), the progress, the title once below. A click plays from where it stopped.
 */
export function ContinueCard({ c, width, menu }: { c: ContinueCardData; width: number; menu: CardMenu }) {
  const meta = nextUpMeta(c, t);
  return (
    <PosterCard
      wide
      nobd={c.nobd}
      title={c.titleName}
      image={art(c.art)}
      meta={meta || undefined}
      progress={progressOf(c)}
      width={width}
      label={[c.titleName, meta].filter(Boolean).join(", ")}
      href={`/play/${c.item.id}`}
      menu={menu}
      onPress={() => play(c.item)}
    />
  );
}

const styles = StyleSheet.create({
  art: { position: "absolute", top: 0, left: 0, right: 0, bottom: 1 },
  veil: { position: "absolute", top: 0, left: 0, right: 0, bottom: -2 },
  spot: {
    height: 420,
    borderRadius: radius.lg,
    overflow: "hidden",
    justifyContent: "flex-end",
    backgroundColor: color.ink1,
  },
  spotPhone: { height: 440, borderRadius: radius.md },
  spotText: { paddingHorizontal: space[12], paddingVertical: 40, maxWidth: 620, gap: space[3] },
  spotTextPhone: { padding: space[5], maxWidth: undefined },
  facts: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space[2] },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: isTV ? space[6] : space[3], marginTop: space[1] },
});
