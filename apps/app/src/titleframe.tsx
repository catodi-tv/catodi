// The frame a title's page stands in (boards DeskFilm, PhoneFilm), shared by the library's title page (app/title) and
// the details of a title the library may lack (app/discover): the backdrop under the title pages' strong veil, the
// phone's Back row, one centred column, the bar's glass while scrolling, the loading page, and the head's words.
import {
  Backdrop,
  Badge,
  Button,
  backPlace,
  barGlass,
  color,
  gutter,
  isTV,
  isWeb,
  maxContent,
  Picture,
  RowFocus,
  radius,
  Skeleton,
  space,
  titleType,
  tvSafe,
  type,
} from "@catodi/ui-core";
import { useFocusEffect } from "expo-router";
import { type ComponentProps, type ComponentRef, type ReactNode, useCallback, useRef, useState } from "react";
import { ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { t } from "./i18n.ts";
import { ageLabel } from "./title.ts";
import { Failed, goBack, useBarCover, useBarOverHero, useBarScroll, useRowReveal } from "./ui.tsx";

/** The phone's Back row (README build default 7): Back's edge on the 16px gutter, 16px under the safe area. */
const phoneBar = (width: number, safeTop: number) => {
  const at = backPlace(width);
  return { top: safeTop + at.top, left: at.left, right: at.left };
};

/** Puts the sticky title bar in the top bar's place while it is mounted. */
function Cover({ children }: { children: ReactNode }) {
  useBarCover(children);
  return null;
}

/**
 * The page's measures by width (the boards): backdrop height and where the text starts under it. The page runs under
 * the top bar from here on.
 */
export function useTitleLayout(movie: boolean) {
  useBarOverHero();
  const { width } = useWindowDimensions();
  const safeTop = useSafeAreaInsets().top;
  const phone = width < 768;
  // Three columns (poster, text, languages) need room: at 1024 the text column was 192px, so they start at 1200.
  const wide = width >= 1200;
  return {
    width,
    safeTop,
    phone,
    wide,
    pad: isTV ? tvSafe.x : gutter(width),
    backdropH: phone ? (movie ? 360 : 340) : wide ? (movie ? 640 : 620) : 520,
    // Phone: under the 52px header row 48px down; desktop: under the 88px bar (DeskFilm 230, DeskSeries 96 more).
    top: phone ? safeTop + 48 + 52 + (movie ? 150 : 130) : movie ? (wide ? 318 : 240) : 184,
  };
}
type Layout = ReturnType<typeof useTitleLayout>;

/** The scrolling page: `children` start on the backdrop, `below` bleeds to the right edge, `foot` closes the page. */
export function TitleFrame({
  m,
  backdrop,
  icons,
  sticky,
  below,
  belowGap = 72,
  foot,
  children,
}: {
  m: Layout;
  backdrop: string | null;
  /** Phone: the buttons across from Back. */
  icons?: ReactNode;
  /** Desktop and tablet: takes the top bar's place once the hero passed under it. */
  sticky?: ReactNode;
  below?: ReactNode;
  belowGap?: number;
  foot?: ReactNode;
  children: ReactNode;
}) {
  const { phone, pad } = m;
  // Back on the web the browser puts the scroll back without a scroll event: the bar and the sticky title bar are
  // decided from the offset as it is then (VAPP-12: the floating Back sat over the season tabs).
  const scroller = useRef<ComponentRef<typeof ScrollView>>(null);
  const rescroll = useRef(() => {});
  const back = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (back.current && isWeb) requestAnimationFrame(() => rescroll.current());
      back.current = true;
    }, []),
  );
  // The page's text starts on the backdrop, so the top bar turns glass once that text reaches it (no words under a
  // see-through bar); once the hero's bottom, and with it the play button, passed under the bar, desktop and tablet
  // show the sticky title bar in its place.
  const bar = useBarScroll(m.top);
  const y = useRef(0);
  const reveal = useRowReveal(y, (to) => scroller.current?.scrollTo({ y: to, animated: true }));
  const [stuck, setStuck] = useState(false);
  const onScroll = (e: { nativeEvent: { contentOffset: { y: number } } }) => {
    bar.onScroll(e);
    y.current = e.nativeEvent.contentOffset.y;
    setStuck(barGlass(e.nativeEvent.contentOffset.y, m.safeTop + 72, m.backdropH));
  };
  rescroll.current = () => {
    const node = (
      scroller.current as unknown as { getScrollableNode?: () => HTMLElement | null } | null
    )?.getScrollableNode?.();
    if (node) onScroll({ nativeEvent: { contentOffset: { y: node.scrollTop } } });
  };
  return (
    <RowFocus.Provider value={isTV ? reveal : null}>
      <ScrollView
        ref={scroller}
        style={styles.page}
        contentContainerStyle={{ paddingBottom: space[8] }}
        onScroll={onScroll}
        scrollEventThrottle={bar.scrollEventThrottle}
      >
        {sticky && stuck && !phone && !isTV ? <Cover>{sticky}</Cover> : null}
        <View role="main">
          <View style={[styles.backdrop, { height: m.backdropH }]}>
            <Backdrop uri={backdrop} phone={phone} title />
          </View>
          {phone ? (
            <View style={[styles.bar, phoneBar(m.width, m.safeTop)]}>
              <Button label={t("back")} icon="back" iconOnly variant="glass" onPress={goBack} />
              <View style={styles.icons}>{icons}</View>
            </View>
          ) : null}
          {/* One column at most maxContent wide, centred: the body no longer stops short of the header's edge (V8). */}
          <View style={{ width: "100%", maxWidth: maxContent + 2 * pad, alignSelf: "center" }}>
            <View style={{ paddingTop: m.top, paddingHorizontal: pad }}>{children}</View>
            <View style={{ marginTop: phone ? space[8] : belowGap }}>{below}</View>
            <View style={[styles.col16, { paddingHorizontal: pad, marginTop: phone ? space[8] : space[12] }]}>
              {foot}
            </View>
          </View>
        </View>
      </ScrollView>
    </RowFocus.Provider>
  );
}

/** The page while it loads (or why it did not): the backdrop's place and skeletons where the head will be. */
export function TitleWait({ m, of }: { m: Layout; of: ComponentProps<typeof Failed>["of"] & { error: unknown } }) {
  return (
    <ScrollView style={styles.page} {...useBarScroll(m.top)}>
      <View role="main">
        <View style={[styles.backdrop, { height: m.backdropH }]}>
          <Backdrop uri={null} phone={m.phone} title />
        </View>
        {m.phone ? (
          <View style={[styles.bar, phoneBar(m.width, m.safeTop)]}>
            <Button label={t("back")} icon="back" iconOnly variant="glass" onPress={goBack} />
          </View>
        ) : null}
        <View style={[styles.col, { paddingTop: m.top, paddingHorizontal: m.pad, maxWidth: 760 + 2 * m.pad }]}>
          {of.error ? (
            <Failed of={of} />
          ) : (
            // From the first frame (no 300 ms wait): the page slides in with its skeleton, never blank.
            <View style={styles.col} aria-label={t("loading")}>
              <Skeleton delay={0} style={{ height: m.phone ? 40 : 76, width: "70%", borderRadius: radius.sm }} />
              <Skeleton delay={0} style={{ height: 20, width: "50%", borderRadius: radius.xs }} />
              <Skeleton delay={0} style={{ height: 52, width: m.phone ? "100%" : 220, borderRadius: radius.pill }} />
            </View>
          )}
        </View>
      </View>
    </ScrollView>
  );
}

/** Name, original name, tagline (from 768), and the facts line with the age rating as a badge beside it. */
export function TitleHead({
  name,
  original,
  tagline,
  certification,
  facts,
  phone,
}: {
  name: string;
  original: string | null;
  tagline: string | null;
  certification: string | null;
  facts: readonly (string | null)[];
  phone: boolean;
}) {
  return (
    <View style={phone ? styles.col8 : styles.col10}>
      <Text role="heading" aria-level={1} style={titleType(name, phone)}>
        {name}
      </Text>
      {original ? (
        <Text style={[type.caption, { color: color.dust }]}>{t("titleOriginalName", { name: original })}</Text>
      ) : null}
      {tagline && !phone ? <Text style={[type.bodyLg, styles.tagline, { color: color.sand }]}>{tagline}</Text> : null}
      <View style={styles.facts}>
        {certification ? (
          <View>
            <Badge label={ageLabel(certification, t)} />
          </View>
        ) : null}
        <Text style={[phone ? type.caption : type.body, { color: color.sand }]}>
          {facts.filter(Boolean).join(" · ")}
        </Text>
      </View>
    </View>
  );
}

/** The poster beside the head, from 768. */
export const TitlePoster = ({ uri, name, width }: { uri: string | null; name: string; width: number }) => (
  <View style={[styles.poster, { width }]}>
    <Picture uri={uri} ratio={2 / 3} title={name} />
  </View>
);

/** The overview at reading width; `quiet`: in sand (a series, whose episodes follow). */
export const Overview = ({ text, phone, quiet = false }: { text: string | null; phone: boolean; quiet?: boolean }) =>
  text ? (
    <Text
      // bodyLg has no TV size: on a TV it read smaller than the episodes' overviews under it (ATV-22).
      style={[
        isTV ? type.body : type.bodyLg,
        phone && styles.phoneOverview,
        quiet && !phone && { color: color.sand },
        { maxWidth: isTV ? 1040 : 720 },
      ]}
    >
      {text}
    </Text>
  ) : null;

const styles = StyleSheet.create({
  page: { flex: 1 },
  backdrop: { position: "absolute", top: 0, left: 0, right: 0, overflow: "hidden" },
  bar: { position: "absolute", zIndex: 5, flexDirection: "row", justifyContent: "space-between" },
  icons: { flexDirection: "row", gap: space[2] },
  col: { gap: space[5] },
  col16: { gap: space[4] },
  col10: { gap: 10 },
  col8: { gap: space[2] },
  facts: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space[2] },
  tagline: { fontStyle: "italic" },
  poster: { borderRadius: radius.md, boxShadow: "0 24px 60px rgba(0,0,0,0.6)", flexShrink: 0 },
  phoneOverview: { fontSize: 16, lineHeight: 24 },
});
