// Content parts of the design system: Picture, PosterCard (incl. pending, with its menu), ContentRow, Tabs, Veil,
// Backdrop, Hero with its dots, EpisodeRow and Skeleton. Each follows its components/<Name>/README.md and README
// "Desktop interactions". Sizes by window width: phone < 768, desktop from 1024, TV on the Android TV build.
import {
  Children,
  type ComponentRef,
  createContext,
  isValidElement,
  type ReactElement,
  type ReactNode,
  type RefObject,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  AccessibilityInfo,
  Animated,
  FlatList,
  Image,
  type ImageProps,
  type ImageStyle,
  PanResponder,
  Platform,
  ScrollView,
  type StyleProp,
  StyleSheet,
  Text,
  TVFocusGuideView,
  useWindowDimensions,
  View,
  type ViewStyle,
} from "react-native";
import { Badge, type BadgeKind, type MenuAt, type MenuItem, MenuPopover } from "./controls.tsx";
import { Icon } from "./icon.tsx";
import { linkPress } from "./link.ts";
import { color, shadow, stateFill } from "./palette.ts";
import { Button, Focusable, finePointer, onStage, type PressState, tvLit, useTvFocus } from "./parts.tsx";
import { heroLogoSize, heroStep, listWindow, rowEdges, sameEdges, swipeDir, tabScroll } from "./rules.ts";
import {
  decorative,
  focusScale,
  font,
  gutter,
  heroFocusY,
  isTV,
  isWeb,
  noInvert,
  radius,
  size,
  space,
  tvSafe,
  type,
} from "./tokens.ts";

type ViewRef = ComponentRef<typeof View>;

/** Poster card width (README: phone 120, desktop 176, TV 240; 136 between). */
export const posterWidth = (w: number) => (isTV ? 240 : w < 768 ? 120 : w < 1024 ? 136 : 176);
/** Continue-watching (16:9) card width. */
export const wideWidth = (w: number) => (isTV ? 400 : w < 768 ? 220 : 320);

/** Web-only props (react-native-web forwards them to the element); typed loosely because react-native has none. */
export const web = (props: Record<string, unknown>) => (isWeb ? (props as object) : {});

/** The hover look of cards, cast and tiles: a 2px sand outline 3px off the art (outline, so nothing moves). */
export const hoverOutline: ViewStyle = {
  outlineWidth: 2,
  outlineStyle: "solid",
  outlineColor: color.sand,
  outlineOffset: 3,
} as ViewStyle;
const underline = { textDecorationLine: "underline" } as const;

/** Pictures that came near once: a page that opens again shows them in its first paint. */
const met = new Set<string>();
const coming = new Map<Element, () => void>();
/**
 * Web: tells a picture that it is within a screen of what shows, inside the page's own scrollers too (`scrollMargin`).
 * A browser without that would tell it only once it shows, so there every picture loads at once. Native needs none:
 * its lists mount only what is near.
 */
const lookout =
  isWeb && "scrollMargin" in (globalThis.IntersectionObserver?.prototype ?? {})
    ? new IntersectionObserver(
        (seen) => {
          for (const e of seen) if (e.isIntersecting) coming.get(e.target)?.();
        },
        { rootMargin: "100%", scrollMargin: "100%" } as IntersectionObserverInit,
      )
    : null;

/** Whether the picture `uri` in `box` may load: once it is about a screen away, and from then on. */
function useNearby(uri: string) {
  const box = useRef<ViewRef>(null);
  const [near, setNear] = useState(() => !lookout || met.has(uri));
  useEffect(() => {
    const el = box.current as unknown as Element | null;
    if (!lookout || !el) return;
    if (near) return void met.add(uri);
    coming.set(el, () => setNear(true));
    lookout.observe(el);
    return () => {
      coming.delete(el);
      lookout.unobserve(el);
    };
  }, [near, uri]);
  return { box, near };
}

/** A card's picture: an Image that loads once it is about a screen away (`useNearby`). */
export function CardImage({ uri, ...p }: Omit<ImageProps, "source"> & { uri: string }) {
  const { box, near } = useNearby(uri);
  // Web: a picture that failed without a network comes once the browser is back online; an Image never asks twice.
  const [tries, setTries] = useState(0);
  const again = () => globalThis.addEventListener("online", () => setTries((n) => n + 1), { once: true });
  return (
    <Image
      key={tries}
      ref={box as never}
      source={near ? { uri } : undefined}
      onError={isWeb ? again : undefined}
      {...decorative}
      {...noInvert}
      {...p}
    />
  );
}

/**
 * Artwork with the tube corner and a fixed aspect ratio (its size is known before the picture arrives), or,
 * without a picture, `ink-100` with the title set in type (never a grey box). Decorative: the card names it.
 */
export function Picture({
  uri,
  ratio,
  title,
  small = false,
  children,
}: {
  uri: string | null;
  ratio: number;
  title?: string;
  /** Stills and small covers: `radius-sm`. */
  small?: boolean;
  /** Overlays inside the frame (progress). */
  children?: ReactNode;
}) {
  return (
    <View style={[styles.art, { aspectRatio: ratio, borderRadius: small ? radius.sm : radius.md }]} aria-hidden>
      {uri ? (
        <CardImage uri={uri} style={StyleSheet.absoluteFill} fadeDuration={isTV ? 0 : undefined} />
      ) : title ? (
        <Text style={[type.t3, styles.missingArt]} numberOfLines={small ? 2 : 4}>
          {title}
        </Text>
      ) : null}
      {children}
    </View>
  );
}

/**
 * The wide frame without a backdrop (`art wide nobd` + `inposter`, README "Home rhythm"): the poster stands inside
 * the 16:9 frame on an `ink-200` ground lit from the left; without even a poster the ground stays empty. The title
 * is never printed inside: the card names it once, below.
 */
export function InPoster({ uri, children }: { uri: string | null; children?: ReactNode }) {
  return (
    <View style={[styles.art, styles.nobd, { aspectRatio: 16 / 9, borderRadius: radius.md }]} aria-hidden>
      {uri ? <CardImage uri={uri} style={styles.inposter} /> : null}
      {children}
    </View>
  );
}

/** The amber progress bar inside a picture (0–1); the card never grows for it. */
export const Progress = ({ value }: { value: number }) => (
  <View style={styles.prog}>
    <View style={[styles.progFill, { width: `${Math.round(Math.min(1, Math.max(0, value)) * 100)}%` }]} />
  </View>
);

/** A card's menu: the ⋯ button's accessible name ("Mehr zu Der Pate") and the items the screen passes in. */
export type CardMenu = { label: string; items: readonly MenuItem[] };

/** Opens a card menu from the ⋯ button, a right-click, Shift + F10 / the menu key, or a long press. */
export function useCardMenu(menu: CardMenu | undefined) {
  const [at, setAt] = useState<MenuAt | null>(null);
  const more = useRef<ViewRef>(null);
  const fromButton = () =>
    more.current?.measureInWindow((x, y, w, h) => setAt({ x: x + w, y: y + h + space[1], from: "button" }));
  const events = menu
    ? web({
        onContextMenu: (e: MouseEvent) => {
          // Shift + right-click keeps the browser's own menu; Shift + F10 (button 0) is the keyboard's way in.
          if (e.shiftKey && e.button === 2) return;
          e.preventDefault();
          if (e.button === 2) setAt({ x: e.clientX, y: e.clientY, from: "pointer" });
          else fromButton();
        },
      })
    : {};
  const popover = menu ? (
    <MenuPopover label={menu.label} sections={[{ items: menu.items }]} at={at} onClose={() => setAt(null)} />
  ) : null;
  return {
    more,
    open: at !== null,
    events,
    fromButton,
    /** A long press on touch: the menu as a bottom sheet. */
    sheet: () => setAt({ x: 0, y: 0, from: "touch" }),
    popover,
  };
}

/**
 * The ⋯ button of a card (`cmore`): a sibling of the card's link, at the art's top right, shown while the card is
 * hovered or has focus (always in the DOM, never a Tab stop: Shift + F10 opens the same menu from the card). Only
 * with a fine pointer; touch opens the menu with a long press.
 */
export function MoreButton({
  label,
  shown,
  onPress,
  anchor,
}: {
  label: string;
  shown: boolean;
  onPress: () => void;
  anchor: RefObject<ViewRef | null>;
}) {
  if (!finePointer()) return null;
  return (
    <View ref={anchor} style={[styles.more, { opacity: shown ? 1 : 0 }]}>
      <Focusable
        accessibilityRole="button"
        aria-label={label}
        aria-haspopup="menu"
        tabIndex={-1}
        onPress={onPress}
        style={(s: PressState) => [
          styles.moreHit,
          { backgroundColor: s.hovered || s.pressed ? stateFill(color.ink3, color.cream, s) : color.veil },
        ]}
      >
        <Icon name="more" tint={color.cream} />
      </Focusable>
    </View>
  );
}

/** Hover and focus-within of a card's frame (web): what shows the ⋯ button and the outline. */
export function useNear() {
  const [near, setNear] = useState(false);
  const [inside, setInside] = useState(false);
  return {
    near: near || inside,
    events: web({
      onPointerEnter: () => setNear(true),
      onPointerLeave: () => setNear(false),
      onFocus: () => setInside(true),
      onBlur: (e: FocusEvent) => {
        const to = e.relatedTarget as Node | null;
        if (!to || !(e.currentTarget as HTMLElement).contains(to)) setInside(false);
      },
    }),
  };
}

/**
 * A series' episode band inside the poster (`eps`, README "Films and series apart"): an optional green "2 neu" line,
 * then groups that wrap only between each other ("14 / 16", "Folgen"), never inside one. `b` is the bold cream
 * number, `check` the ✓ that stays with its word. `seen` (all watched) dims the poster to 55%.
 */
export type EpisodeBand = {
  fresh?: string;
  groups: { b?: string; rest?: string; check?: boolean }[];
  seen?: boolean;
};

/** The band: grows upwards from the poster's bottom on its own ink ramp, in flow so a text-only poster's name stays above it. */
export function EpsBand({ band, narrow }: { band: EpisodeBand; narrow: boolean }) {
  return (
    <View style={[styles.eps, styles.epsRamp, isTV ? styles.epsTV : narrow ? styles.epsPhone : null]}>
      {band.fresh ? (
        <View style={styles.epsNew}>
          <View style={styles.epsDot} />
          <Text style={[styles.epsText, styles.epsB, { color: color.available }]}>{band.fresh}</Text>
        </View>
      ) : null}
      <View style={styles.epsGroups}>
        {band.groups.map((g, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: fixed parts of one line
          <Text key={i} style={styles.epsText}>
            {g.b ? <Text style={styles.epsB}>{g.b}</Text> : null}
            {g.rest}
            {g.check ? <Text style={styles.epsB}>{"\u00a0✓"}</Text> : null}
          </Text>
        ))}
      </View>
    </View>
  );
}

export type PosterCardProps = {
  title: string;
  image: string | null;
  meta?: string;
  /** Leads the meta line in bold cream (`kind`): "**Serie** · 2 Staffeln". */
  kind?: string;
  /** Series only: the episode band (films have none, nor do wide or pending cards). */
  eps?: EpisodeBand | null;
  progress?: number | null;
  pending?: string;
  /** Why it is here, one short line under the meta ("Auch mit Alba Ferri"). */
  why?: string;
  /** Quality badges on the art, top left, at most two ("4K", "HDR"); never wrap. */
  badges?: string[];
  /** Every file is gone (grace period): the art fades, as on EpisodeRow. */
  missing?: boolean;
  /** A small badge in the art's top left corner ("Gesehen" on a collection's film). */
  badge?: string;
  /** Its colour: blue for "Requested". */
  badgeKind?: BadgeKind;
  wide?: boolean;
  /**
   * A wide card whose `image` is the poster, not a backdrop (the server's art fallback): drawn standing inside the
   * 16:9 frame (`nobd` + `inposter`). A wide card without any image looks the same, empty.
   */
  nobd?: boolean;
  width: number;
  /** The title page's address: the card is then a real link (Cmd/Ctrl-click, middle-click open a new tab). */
  href?: string;
  onPress?: () => void;
  menu?: CardMenu;
  /** The accessible name; default `title, meta`. */
  label?: string;
};

/**
 * PosterCard: 2:3 poster (16:9 with `wide`), name (two lines, then clamped, full name in the label), a meta line,
 * optional language chips, a `why` line and progress. `pending` (requested, coming) draws the hairline frame with
 * the title in type and a blue badge with that word. The whole card is ONE link; hover draws a 2px sand outline
 * around the art and underlines the name, and fades in the ⋯ button of `menu` (also on right-click, Shift + F10
 * and a long press). Nothing moves or grows. TV focus scales the art only, with the bloom.
 */
export function PosterCard({
  title,
  image,
  meta,
  kind,
  eps,
  progress,
  pending,
  why,
  badges,
  missing = false,
  badge,
  badgeKind,
  wide = false,
  nobd = false,
  width,
  href,
  onPress,
  menu,
  label,
}: PosterCardProps) {
  const { near, events } = useNear();
  const m = useCardMenu(isTV ? undefined : menu);
  const ratio = wide ? 16 / 9 : 2 / 3;
  const name = label ?? (meta ? `${title}, ${meta}` : title);
  const band = eps && !wide && !pending ? eps : null;
  const face = (lit: boolean, focused: boolean) => (
    <>
      <View
        style={[
          styles.artFrame,
          lit && hoverOutline,
          isTV &&
            focused && {
              transform: [{ scale: focusScale.card }],
              boxShadow: shadow.tvFocus,
            },
          missing ? { opacity: 0.4 } : band?.seen ? { opacity: 0.55 } : null,
        ]}
      >
        {pending ? (
          <View style={[styles.art, styles.pending, { aspectRatio: ratio }]} aria-hidden>
            <Text style={[type.label, styles.center, { color: color.sand }]}>{title}</Text>
          </View>
        ) : wide && (nobd || !image) ? (
          <InPoster uri={image}>{progress ? <Progress value={progress} /> : null}</InPoster>
        ) : (
          <Picture uri={image} ratio={ratio} title={title}>
            {badges?.length ? (
              <View style={styles.badges}>
                {badges.slice(0, 2).map((b) => (
                  <Text key={b} style={styles.badge} numberOfLines={1}>
                    {b}
                  </Text>
                ))}
              </View>
            ) : null}
            {band ? <EpsBand band={band} narrow={width < 150} /> : null}
            {badge ? (
              <View style={styles.cardBadge}>
                <Badge label={badge} kind={badgeKind} />
              </View>
            ) : null}
            {progress ? <Progress value={progress} /> : null}
          </Picture>
        )}
      </View>
      <Text style={[isTV ? type.tvLabel : styles.ctitle, lit && underline]} numberOfLines={2}>
        {title}
      </Text>
      {meta || kind || pending ? (
        <View style={styles.cmeta}>
          {pending ? <Badge label={pending} kind="requested" /> : null}
          {meta || kind ? (
            <Text style={type.meta} numberOfLines={1}>
              {kind ? <Text style={styles.kind}>{kind}</Text> : null}
              {kind && meta ? " · " : null}
              {meta}
            </Text>
          ) : null}
        </View>
      ) : null}
      {why ? <Text style={styles.why}>{why}</Text> : null}
    </>
  );
  return (
    <View style={[styles.card, { width }]} {...events} {...m.events}>
      {onPress ? (
        <Focusable
          accessibilityRole="link"
          aria-label={name}
          {...web({ href, dataSet: { card: "" } })}
          onPress={linkPress(href, onPress)}
          onLongPress={menu && !isTV ? m.sheet : undefined}
          focusInside
          style={styles.cardLink}
        >
          {/* Pressed lights the card like hover, so a tap on touch answers in the same frame. */}
          {(s: PressState) => face(!isTV && (near || !!s.hovered || !!s.pressed), isTV && !!s.focused)}
        </Focusable>
      ) : (
        // Nothing to open (a pending card without a status page): the same card, not a link, not faded.
        <View role="group" aria-label={name} style={styles.cardLink}>
          {face(false, false)}
        </View>
      )}
      {menu && !isTV ? (
        <MoreButton label={menu.label} shown={near || m.open} onPress={m.fromButton} anchor={m.more} />
      ) : null}
      {m.popover}
    </View>
  );
}

/** Text line heights of a card under its art: name (one line) and meta. */
const CARD_TEXT = isTV ? [30, 28] : ([20, 18] as const);

/** The most a poster card `width` wide takes: two lines of name and one of meta, as large as the person reads. */
export const posterHeight = (width: number, fontScale: number) =>
  width * 1.5 + 2 * CARD_GAP + (2 * (CARD_TEXT[0] as number) + (CARD_TEXT[1] as number)) * fontScale;

/** A card while it loads: the art box and one line each for name and meta, in the card's exact size. */
export function CardSkeleton({ width, wide = false }: { width: number; wide?: boolean }) {
  return (
    <View style={[styles.card, { width }]}>
      <Skeleton style={{ width, aspectRatio: wide ? 16 / 9 : 2 / 3, ...ART_FOOT }} />
      <Skeleton style={{ height: CARD_TEXT[0] as number, width: "72%", borderRadius: radius.xs }} />
      <Skeleton style={{ height: CARD_TEXT[1] as number, width: "44%", borderRadius: radius.xs }} />
    </View>
  );
}

/** A ContentRow while it loads: its head and a track of card skeletons, so the real row lands in place. */
export function SkeletonRow({ count = 8, wide = false }: { count?: number; wide?: boolean }) {
  const { width } = useWindowDimensions();
  const w = wide ? wideWidth(width) : posterWidth(width);
  return (
    <View style={styles.rowWrap} aria-hidden>
      <View style={styles.rowhead}>
        <Skeleton style={{ height: 28, width: 200, borderRadius: radius.xs }} />
      </View>
      <View style={[styles.track, styles.skelTrack, { gap: trackGap(width) }]}>
        {Array.from({ length: count }, (_, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: placeholders without identity
          <CardSkeleton key={i} width={w} wide={wide} />
        ))}
      </View>
    </View>
  );
}

const trackGap = (w: number) => (isTV ? space[8] : w < 768 ? space[3] : space[5]);

/**
 * Keyboard in a row (web): ONE Tab stop per row (roving tabindex over the cards' links), ← / → move within it, Tab
 * leaves it. `root` is the row's element; the remembered card is the one focused last.
 */
function useRoving(root: RefObject<ViewRef | null>, start = 0) {
  const current = useRef(Math.max(0, start));
  const links = () => [
    ...((root.current as unknown as HTMLElement | null)?.querySelectorAll<HTMLElement>("[data-card]") ?? []),
  ];
  useLayoutEffect(() => {
    if (!isWeb) return;
    const all = links();
    current.current = Math.min(current.current, Math.max(0, all.length - 1));
    all.forEach((l, i) => {
      l.tabIndex = i === current.current ? 0 : -1;
    });
  });
  return web({
    onFocus: (e: FocusEvent) => {
      const all = links();
      const i = all.indexOf(e.target as HTMLElement);
      if (i < 0) return;
      current.current = i;
      all.forEach((l, j) => {
        l.tabIndex = j === i ? 0 : -1;
      });
    },
    onKeyDown: (e: KeyboardEvent) => {
      const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
      if (!step) return;
      const all = links();
      const i = all.indexOf(document.activeElement as HTMLElement);
      const next = all[i + step];
      if (i < 0 || !next) return;
      e.preventDefault();
      next.focus();
      next.scrollIntoView({ block: "nearest", inline: "nearest" });
    },
  });
}

/** The left edge of the content when the page centres a column inside full-width bands (Home); null: the gutter. */
export const Edge = createContext<number | null>(null);

/**
 * TV: told a row's top (head included) and height on the stage whenever one of its cards takes the focus, so the page can scroll
 * it out from under a floating bar (Home, ATV-4). Null: native focus scrolling alone.
 */
export const RowFocus = createContext<((top: number, height: number) => void) | null>(null);

/** TV: an `onFocus` that tells the page (`RowFocus`) where the view `box` lies, with `below` px of words beside it. */
export function useReveal(box: RefObject<ViewRef | null>, below = 0) {
  const reveal = useContext(RowFocus);
  return reveal
    ? () => box.current?.measureInWindow((_x, top, _w, h) => reveal(onStage(top), onStage(h) + below))
    : undefined;
}

/**
 * ContentRow: a titled row of cards that scrolls sideways (the row, never the page) and snaps to cards. From 1024
 * (not TV) two arrow buttons sit over the row's left and right edges while the row is hovered or has focus, page by
 * the visible width and hide at the start or end; they overlay the cards and never push them. `arrows` holds their
 * labels. One Tab stop per row, ← / → inside. Hide a row that is empty. Under a SectionHead the row's heading is
 * `level` 3; a row that the head or a panel beside it already names (`head={false}`) keeps `title` as its label.
 */
export function ContentRow({
  title,
  caption,
  more,
  arrows,
  level = 2,
  head = true,
  bleed = true,
  children,
}: {
  title: string;
  caption?: string;
  /** The "see all" link. */
  more?: { label: string; onPress: () => void };
  arrows: { back: string; next: string };
  level?: 2 | 3;
  head?: boolean;
  /**
   * The row sits on the page gutter (Home, title pages, lists): its scroller reaches out over the gutter to the left
   * edge, so cards slide out to the edge on both sides, and the track starts at the gutter. Off for a row that starts
   * beside something (a genre panel).
   */
  bleed?: boolean;
  children: ReactNode;
}) {
  const { width } = useWindowDimensions();
  const edge = useContext(Edge);
  const wrap = useRef<ViewRef>(null);
  const reveal = useReveal(wrap);
  const inset = bleed ? (edge ?? gutter(width, isTV)) : 0;
  const scroller = useRef<ComponentRef<typeof ScrollView> | FlatList<ReactNode> | null>(null);
  const root = useRef<ViewRef>(null);
  const { near, events } = useNear();
  const roving = useRoving(root);
  const desk = !isTV && width >= 1024;
  const { pos, edges, watch } = useSideways(desk);
  const page = (dir: 1 | -1) => {
    const x = Math.max(0, pos.current.x + dir * pos.current.view);
    const s = scroller.current;
    if (s && "scrollToOffset" in s) s.scrollToOffset({ offset: x, animated: true });
    else s?.scrollTo({ x, animated: true });
  };
  const atStart = edges.start;
  const atEnd = edges.end;
  const track = {
    horizontal: true,
    showsHorizontalScrollIndicator: false,
    ...watch,
    snapToAlignment: "start" as const,
    decelerationRate: width < 768 ? ("fast" as const) : ("normal" as const),
    style: [
      styles.scroller,
      isWeb && (styles.snap as ViewStyle),
      isWeb && ({ scrollPaddingLeft: TRACK_PAD + inset } as ViewStyle),
    ],
  };
  return (
    <View
      ref={wrap}
      style={styles.rowWrap}
      {...(head ? {} : { role: "region" as const, "aria-label": title })}
      // The focus event bubbles up from the card.
      onFocus={reveal}
    >
      {head ? (
        <View
          style={[
            styles.rowhead,
            !caption && { flexWrap: "nowrap" },
            { paddingRight: isTV ? tvSafe.x : (edge ?? gutter(width)) },
          ]}
        >
          <Text
            role="heading"
            aria-level={level}
            style={[type.section, styles.shrink, width < 768 && { fontSize: 20 }]}
          >
            {title}
          </Text>
          {caption ? (
            <Text style={[type.body, styles.grow, { color: color.dust }]}>{caption}</Text>
          ) : (
            <View style={styles.grow} />
          )}
          {more ? <Button label={more.label} onPress={more.onPress} variant="ghost" /> : null}
        </View>
      ) : null}
      {/* TV: the D-pad stays in the row at its ends (ATV-3: past the last card native focus search jumped to the
          nearest card of another row); the list traps only while it has cards to mount. Left stays open where
          something sits beside the row (a genre panel). */}
      <Track
        ref={root}
        style={{ marginLeft: -inset }}
        {...events}
        {...roving}
        {...(isTV ? { trapFocusRight: true, trapFocusLeft: bleed } : {})}
      >
        {isWeb ? (
          // The web keeps every card in the DOM: one Tab stop per row (useRoving) and the place restore find them.
          <ScrollView
            ref={scroller as RefObject<ComponentRef<typeof ScrollView> | null>}
            {...track}
            contentContainerStyle={[styles.track, { gap: trackGap(width), paddingLeft: TRACK_PAD + inset }]}
          >
            {children}
          </ScrollView>
        ) : (
          // Native mounts only the cards near the screen (FlatList). A separator, not `gap`: the list's spacers for
          // unmounted cards would get a gap of their own and shift the cards when one appears.
          <FlatList<ReactNode>
            ref={scroller as RefObject<FlatList<ReactNode> | null>}
            {...track}
            {...listWindow("row", isTV, Platform.OS === "android")}
            data={Children.toArray(children)}
            keyExtractor={cardKey}
            renderItem={cardItem}
            ItemSeparatorComponent={gapOf(trackGap(width))}
            contentContainerStyle={[styles.track, { paddingLeft: TRACK_PAD + inset }]}
          />
        )}
        {desk && near && !atStart ? (
          <View style={[styles.arrow, { left: inset }]}>
            <Button label={arrows.back} icon="back" iconOnly onPress={() => page(-1)} />
          </View>
        ) : null}
        {desk && near && !atEnd ? (
          <View style={[styles.arrow, { right: gutter(width) }]}>
            <Button label={arrows.next} icon="next" iconOnly onPress={() => page(1)} />
          </View>
        ) : null}
      </Track>
    </View>
  );
}

/**
 * Where a sideways scroller stands. The position lives in a ref; state changes only when the row reaches or leaves an
 * end (rules.ts rowEdges), and only while `on` (where the ends show): a state update per scroll event re-rendered the
 * row every frame. Spread `watch` on the scroller.
 */
function useSideways(on: boolean) {
  const pos = useRef({ x: 0, view: 0, content: 0 });
  const [edges, setEdges] = useState({ start: true, end: true });
  const shown = useRef(edges);
  const moved = (next: Partial<typeof pos.current>) => {
    const p = Object.assign(pos.current, next);
    const e = rowEdges(p.x, p.view, p.content);
    if (!on || sameEdges(e, shown.current)) return;
    shown.current = e;
    setEdges(e);
  };
  const watch = {
    onScroll: (e: { nativeEvent: ScrollMetrics }) => {
      const n = e.nativeEvent;
      moved({ x: n.contentOffset.x, view: n.layoutMeasurement.width, content: n.contentSize.width });
    },
    onLayout: (e: { nativeEvent: { layout: { width: number } } }) => moved({ view: e.nativeEvent.layout.width }),
    onContentSizeChange: (content: number) => moved({ content }),
    scrollEventThrottle: 64,
  };
  return { pos, edges, watch };
}

/** How far a tab row fades out where more tabs follow. */
const FADE = isTV ? 96 : 40;

/**
 * A row of navigation pills; the current one is cream (selected is never amber). One line that scrolls sideways
 * however many there are (30 seasons), opens with the current one in view and fades out where more follow; with a
 * mouse, `arrows` (their labels) page it, as in ContentRow. One Tab stop, ← / → inside.
 */
export function Tabs({
  label,
  items,
  arrows,
  ground = color.ink0,
  focus = false,
}: {
  label: string;
  items: readonly { label: string; current: boolean; onPress: () => void }[];
  arrows?: { back: string; next: string };
  /** What the row lies on: the fade's colour. */
  ground?: string;
  /** TV: the page opens with the remote on the current one. */
  focus?: boolean;
}) {
  const scroller = useRef<ComponentRef<typeof ScrollView>>(null);
  const root = useRef<ViewRef>(null);
  const [shown, setShown] = useState<ViewRef | null>(null);
  const current = items.findIndex((i) => i.current);
  const first = useRef(current);
  const { pos, edges, watch } = useSideways(true);
  const roving = useRoving(root, current);
  const spots = useRef<{ x: number; w: number }[]>([]);
  const opened = useRef(false);
  const show = () => {
    const spot = spots.current[current];
    if (!spot || !pos.current.view || !pos.current.content) return;
    const x = tabScroll(spot, pos.current, FADE);
    if (x !== null) scroller.current?.scrollTo({ x, animated: opened.current });
    opened.current = true;
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new current tab moves the row; layouts call it too
  useEffect(show, [current]);
  const page = (dir: 1 | -1) =>
    scroller.current?.scrollTo({ x: Math.max(0, pos.current.x + dir * (pos.current.view - 2 * FADE)), animated: true });
  const fade = { start: edges.start ? 0 : FADE, end: edges.end ? 0 : FADE };
  const more = (side: "left" | "right", hidden: boolean) =>
    hidden ? null : (
      <>
        {/* Android fades the tabs themselves (fadingEdgeLength) and keeps the focused one clear of it. */}
        {Platform.OS === "android" ? null : (
          <View
            pointerEvents="none"
            style={[
              styles.tabFade,
              {
                [side]: -TRACK_PAD,
                backgroundImage: `linear-gradient(to ${side}, ${ground}00, ${ground})`,
              } as ViewStyle,
            ]}
          />
        )}
        {arrows && finePointer() ? (
          <View style={[styles.arrow, { [side]: 0 }]}>
            <Button
              label={side === "left" ? arrows.back : arrows.next}
              icon={side === "left" ? "back" : "next"}
              iconOnly
              onPress={() => page(side === "left" ? -1 : 1)}
            />
          </View>
        ) : null}
      </>
    );
  return (
    <Track
      ref={root}
      role="navigation"
      aria-label={label}
      style={styles.tabs}
      {...roving}
      // TV: the remote enters the row on the current tab, and the row slides back to it once the remote has left.
      {...(isTV && !isWeb ? { destinations: shown ? [shown] : [], onFocusLeave: show } : {})}
    >
      <ScrollView
        ref={scroller}
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        {...watch}
        onLayout={(e) => {
          watch.onLayout(e);
          show();
        }}
        onContentSizeChange={(w) => {
          watch.onContentSizeChange(w);
          show();
        }}
        fadingEdgeLength={fade}
        style={[styles.tabScroller, isWeb && ({ scrollPaddingInline: FADE } as ViewStyle)]}
        contentContainerStyle={styles.tabTrack}
      >
        {items.map((i, n) => (
          <Focusable
            key={i.label}
            ref={i.current ? setShown : undefined}
            hasTVPreferredFocus={focus && n === first.current}
            accessibilityRole="link"
            aria-current={i.current ? "page" : undefined}
            aria-label={i.label}
            {...web({ dataSet: { card: "" } })}
            onPress={i.onPress}
            onLayout={(e) => {
              spots.current[n] = { x: e.nativeEvent.layout.x, w: e.nativeEvent.layout.width };
              if (i.current) show();
            }}
            style={(s: PressState) => [
              styles.tab,
              {
                backgroundColor: tvLit(s)
                  ? color.amber
                  : stateFill(i.current ? color.cream : "transparent", i.current ? color.ink0 : color.sand, s),
              },
            ]}
          >
            {(s: PressState) => (
              <Text
                style={[
                  type.button,
                  styles.center,
                  { color: tvLit(s) ? color.onAmber : i.current ? color.ink0 : color.sand },
                ]}
              >
                {i.label}
              </Text>
            )}
          </Focusable>
        ))}
      </ScrollView>
      {more("left", edges.start)}
      {more("right", edges.end)}
    </Track>
  );
}

/** Between a card's lines. */
const CARD_GAP = isTV ? space[1] : space[2];
/** TV: under a card's art, so its ring and scale stay clear of the title. */
export const ART_FOOT: ViewStyle = isTV ? { marginBottom: 20 } : {};

/** Around a row's cards: a focused TV poster (360 high, scaled 1.08, 4px ring) reaches 19px past its place. */
const TRACK_PAD = isTV ? 20 : space[2];

/** A row's track: a focus guide on TV (ContentRow), a plain View elsewhere (react-native-web has no guide). */
const Track = (isTV && !isWeb ? TVFocusGuideView : View) as typeof View;

type ScrollMetrics = {
  contentOffset: { x: number };
  layoutMeasurement: { width: number };
  contentSize: { width: number };
};
const cardKey = (el: ReactNode, i: number) => (isValidElement(el) && el.key != null ? String(el.key) : String(i));
const cardItem = ({ item }: { item: ReactNode }) => item as ReactElement;
/** One separator component per gap size, made once: a new component per render would remount every separator. */
const gaps = new Map<number, () => ReactElement>();
function gapOf(w: number) {
  let g = gaps.get(w);
  if (!g) {
    g = () => <View style={{ width: w }} />;
    gaps.set(w, g);
  }
  return g;
}

/** Gap between rows: TV 64, desktop 48, phone 32. */
export const rowGap = (w: number) => (isTV ? space[16] : w < 768 ? space[8] : space[12]);

type Ramp = [x2: number, y2: number, stops: [offset: number, alpha: number][]];
/**
 * The veil ramps, strong enough for bright and busy art (the owner's "Superman", 25 Nov): `left` (desktop: from the
 * left, and from the bottom into solid `ink-000`), `top` (under the bar: the glass buttons' cream text stays 4.5:1 over near-white art), `bottom` (phone: solid at the bottom,
 * 80% up to where a kicker sits above two buttons and the dots, never lighter than 45% at the top) and `title` (desktop title pages, DeskFilm: text runs across the whole width,
 * the language table on the right too, so the bottom half is at least 80% ink everywhere and the left column more;
 * the picture shows in the top right). y2 −1 runs bottom to top.
 */
export type VeilKind = "left" | "top" | "bottom" | "title";
export const VEILS: Record<VeilKind, Ramp[]> = {
  left: [
    [
      1,
      0,
      [
        [0, 0.96],
        [0.38, 0.74],
        [0.66, 0],
      ],
    ],
    [
      0,
      -1,
      [
        [0, 1],
        [0.16, 0.9],
        [0.5, 0],
      ],
    ],
  ],
  top: [
    [
      0,
      1,
      [
        [0, 0.9],
        [0.14, 0.7],
        [0.32, 0],
      ],
    ],
  ],
  bottom: [
    [
      0,
      -1,
      [
        [0, 1],
        [0.16, 0.92],
        [0.6, 0.8],
        [1, 0.5],
      ],
    ],
  ],
  title: [
    [
      1,
      0,
      [
        [0, 0.96],
        [0.5, 0.88],
        [0.8, 0.5],
        [1, 0.3],
      ],
    ],
    [
      0,
      -1,
      [
        [0, 1],
        [0.2, 0.94],
        [0.5, 0.82],
        [0.75, 0.45],
        [1, 0.25],
      ],
    ],
  ],
};

/** Each ramp of a veil as a view with a CSS gradient, only as long as it shows: a GPU pays for clear pixels too. */
const veilLook = Object.fromEntries(
  Object.entries(VEILS).map(([kind, ramps]) => [
    kind,
    ramps.map(([, y2, stops]): ViewStyle => {
      const [end, alpha] = stops[stops.length - 1] as [number, number];
      const long = alpha ? 1 : end;
      const [to, box] = y2
        ? ([y2 < 0 ? "top" : "bottom", { left: 0, right: 0, height: `${long * 100}%` }] as const)
        : (["right", { top: 0, bottom: 0, width: `${long * 100}%` }] as const);
      const ramp = stops.map(([o, a]) => `rgba(11,9,8,${a}) ${Math.round((o / long) * 1000) / 10}%`).join(", ");
      return {
        position: "absolute",
        [{ top: "bottom", bottom: "top", right: "left" }[to]]: 0,
        ...box,
        backgroundImage: `linear-gradient(to ${to}, ${ramp})`,
      } as ViewStyle;
    }),
  ]),
) as Record<VeilKind, ViewStyle[]>;

/**
 * The veils over a backdrop, so text always meets 4.5:1 (`VEILS`). Fills its parent. View backgrounds, which the GPU
 * draws: as an SVG each veil was a bitmap painted by the CPU, 3840 x 2160 (33 MB) on the TV stage at 320 dpi.
 */
export const Veil = ({ kind }: { kind: VeilKind }) => (
  <View style={StyleSheet.absoluteFill} aria-hidden>
    {veilLook[kind].map((look, i) => (
      // biome-ignore lint/suspicious/noArrayIndexKey: fixed drawing
      <View key={i} style={look} />
    ))}
  </View>
);

/**
 * A wide picture filling its parent, cropped to `heroFocusY`, not the middle. Web: a CSS background (react-native-web's Image
 * sets its own `background-position: center` last, so a style cannot move it). Native (no such style): the picture is sized at 16:9 and shifted up by the same share of what is cropped.
 */
export function HeroImage({ uri, style }: { uri: string; style: StyleProp<ImageStyle> }) {
  const [box, setBox] = useState<{ w: number; h: number } | null>(null);
  const nearby = useNearby(uri);
  if (isWeb) {
    const bg = {
      backgroundImage: nearby.near ? `url("${uri}")` : undefined,
      backgroundSize: "cover",
      backgroundPosition: `center ${heroFocusY * 100}%`,
      backgroundRepeat: "no-repeat",
    } as ViewStyle;
    return <View ref={nearby.box} style={[style as StyleProp<ViewStyle>, bg]} />;
  }
  const full = box ? Math.max(box.h, (box.w * 9) / 16) : 0;
  return (
    <View style={style} onLayout={(e) => setBox({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })}>
      {box ? (
        <Image
          source={{ uri }}
          style={{ position: "absolute", left: 0, width: box.w, height: full, top: -(full - box.h) * heroFocusY }}
          resizeMode="cover"
          {...decorative}
          {...noInvert}
        />
      ) : null}
    </View>
  );
}

/**
 * A backdrop with its veils, filling its parent: the picture stops 1px short of the bottom and the veils reach 2px
 * past it (clipped), so at a fractional height or any browser zoom the last row is solid `ink-000`, never the
 * picture's lit edge (the hairline), and the bottom always fades into the ground. `phone` uses the bottom veil,
 * `title` the title pages' stronger one on wider screens.
 */
export function Backdrop({ uri, phone, title = false }: { uri: string | null; phone: boolean; title?: boolean }) {
  return (
    <View style={styles.backdrop} aria-hidden>
      {uri ? <HeroImage uri={uri} style={styles.backdropImage} /> : null}
      <View style={styles.veils}>
        <Veil kind={phone ? "bottom" : title ? "title" : "left"} />
        <Veil kind="top" />
      </View>
    </View>
  );
}

/** Hero height: phone 470, desktop 760 (the boards), TV the full screen. */
export const heroHeight = (w: number) => (isTV ? 1080 : w < 768 ? 470 : 760);

/**
 * Which hero shows and how to change it (README build default 9): `label` says the position in words ("Titel 1 von
 * 3", announced when it changes), `item(i)` names a dot ("Titel 2"), `prev` / `next` label the desktop arrows.
 * Without `onChange` the dots only show the position.
 */
export type HeroDotsProps = {
  count: number;
  index: number;
  label: string;
  onChange?: (index: number) => void;
  item?: (index: number) => string;
  prev?: string;
  next?: string;
};

/**
 * Hero: a full-bleed backdrop with its veils, an amber overline, the title in display size, one facts line (with
 * language chips), an optional overview (hidden on phone), the buttons and the position dots. It never rotates by
 * itself (D20). With `dots.onChange`: on desktop ← / → arrows over the edges while the hero is hovered or has
 * focus (hidden at the start and end), clickable dots and the ← / → keys inside it; on touch a swipe.
 */
/** A title's display size; a very long one is set smaller, so Play stays on the first screen. */
export const titleType = (name: string, phone: boolean) => {
  const full = isTV ? type.tvHero : phone ? type.displaySm : type.display;
  return !phone && name.length > 60 ? { ...full, fontSize: 48, lineHeight: 52 } : full;
};

/** The hero's heading: the name in type, or the title's logo when it has one (the name when the logo does not load). */
function HeroTitle({
  title,
  logo,
  logoRatio,
  level,
  phone,
}: {
  title: string;
  logo?: string | null;
  logoRatio?: number | null;
  level: 1 | 2;
  phone: boolean;
}) {
  const [failed, setFailed] = useState(false);
  if (logo && !failed) {
    const box = heroLogoSize(logoRatio, phone);
    return (
      <View role="heading" aria-level={level} aria-label={title}>
        <Image
          source={{ uri: logo }}
          {...decorative}
          resizeMode="contain"
          onError={() => setFailed(true)}
          style={{ width: box.width, aspectRatio: box.width / box.height, maxWidth: "100%" }}
        />
      </View>
    );
  }
  return (
    <Text role="heading" aria-level={level} style={titleType(title, phone)}>
      {title}
    </Text>
  );
}

export function Hero({
  image,
  overline,
  title,
  logo,
  logoRatio,
  facts,
  overview,
  actions,
  dots,
  level = 1,
  height,
}: {
  image: string | null;
  overline?: string;
  title: string;
  /** The title's own logo art (TMDB), drawn in place of the name; the name stays its accessible heading. */
  logo?: string | null;
  /** The logo's width over its height (its Image's w / h), so its box hugs it from the left. */
  logoRatio?: number | null;
  facts: readonly string[];
  overview?: string | null;
  actions?: ReactNode;
  dots?: HeroDotsProps;
  /** The title's heading level: 1 on a screen it names, 2 where the page has its own h1 (ui-rules: one h1). */
  level?: 1 | 2;
  /** Its least height when not `heroHeight` (Home's rows rise into the backdrop's faded end, board Main). */
  height?: number;
}) {
  const { width } = useWindowDimensions();
  const phone = width < 768;
  const { near, events } = useNear();
  const latest = useRef(dots);
  latest.current = dots;
  const go = (dir: 1 | -1) => {
    const d = latest.current;
    const n = d?.onChange ? heroStep(d.index, d.count, dir) : null;
    if (d?.onChange && n !== null) d.onChange(n);
  };
  const swipe = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dx) > 12 && Math.abs(g.dx) > Math.abs(g.dy),
      onPanResponderRelease: (_, g) => {
        const dir = swipeDir(g.dx, g.dy);
        if (dir) go(dir);
      },
    }),
  ).current;
  const many = !!dots && dots.count > 1;
  const steps = many && !!dots?.onChange;
  const arrows = steps && !isTV && finePointer() && !!dots?.prev && !!dots.next;
  const keys = steps
    ? web({
        onKeyDown: (e: KeyboardEvent) => {
          const dir = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
          if (!dir) return;
          e.preventDefault();
          go(dir);
        },
      })
    : {};
  const pad = useContext(Edge) ?? gutter(width);
  return (
    <View
      style={[styles.hero, { minHeight: height ?? heroHeight(width) }]}
      {...events}
      {...keys}
      {...(steps && !isTV ? swipe.panHandlers : {})}
    >
      <Backdrop uri={image} phone={phone} />
      <View
        style={[styles.heroText, { paddingHorizontal: isTV ? 96 : pad, maxWidth: phone ? undefined : 700 + 2 * pad }]}
      >
        {overline ? <Text style={[type.overline, { color: color.amber }]}>{overline}</Text> : null}
        <HeroTitle title={title} logo={logo} logoRatio={logoRatio} level={level} phone={phone} />
        <View style={styles.facts}>
          <Text style={[phone ? type.caption : type.body, { color: color.sand }]}>{facts.join(" · ")}</Text>
        </View>
        {overview && !phone ? (
          <Text style={[type.bodyLg, { color: color.sand }]} numberOfLines={2}>
            {overview}
          </Text>
        ) : null}
        {actions ? <View style={styles.actions}>{actions}</View> : null}
        {many && dots ? <HeroDots {...dots} /> : null}
      </View>
      {arrows && dots && dots.index > 0 ? (
        <View style={[styles.heroArrow, { left: space[4], opacity: near ? 1 : 0 }]}>
          <Button label={dots.prev as string} icon="back" iconOnly variant="glass" onPress={() => go(-1)} />
        </View>
      ) : null}
      {arrows && dots && dots.index < dots.count - 1 ? (
        <View style={[styles.heroArrow, { right: space[4], opacity: near ? 1 : 0 }]}>
          <Button label={dots.next as string} icon="next" iconOnly variant="glass" onPress={() => go(1)} />
        </View>
      ) : null}
    </View>
  );
}

/**
 * The hero's position dots: the current one long and cream, the others short and faint. With a pointer and
 * `onChange` each dot is a button with a 44px target around its small bar; elsewhere the position is announced
 * (`label`, a polite live region) and the dots are not tappable.
 */
export function HeroDots({ count, index, label, onChange, item }: HeroDotsProps) {
  const bars = (i: number) => <View style={[styles.dot, i === index && styles.dotOn]} />;
  if (onChange && !isTV && finePointer())
    return (
      <View style={[styles.dots, styles.dotsHit]} role="group" aria-label={label}>
        {Array.from({ length: count }, (_, i) => (
          <Focusable
            // biome-ignore lint/suspicious/noArrayIndexKey: positions
            key={i}
            accessibilityRole="button"
            aria-label={item ? item(i) : `${i + 1}`}
            aria-current={i === index || undefined}
            onPress={() => onChange(i)}
            style={(s: PressState) => [styles.dotHit, { backgroundColor: stateFill("transparent", color.cream, s) }]}
          >
            {bars(i)}
          </Focusable>
        ))}
      </View>
    );
  return (
    <View style={styles.dots} role="img" aria-label={label} aria-live="polite" accessibilityLiveRegion="polite">
      {Array.from({ length: count }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: positions
        <View key={i}>{bars(i)}</View>
      ))}
    </View>
  );
}

/**
 * EpisodeRow: 16:9 still with progress, a kicker (number and state; amber for the next one), the name, a meta line
 * and the overview (two lines on a phone, three above). `next` gets the glow-fill ground (one per list); `missing` fades the still and
 * has no play action. `menu` (the episode's ⋯ menu: mark watched, the season up to here) opens like a card's: the ⋯
 * button at the row's right on hover or focus, a right-click, Shift + F10, or a long press on touch. A click plays; hover or
 * focus shows a play mark on the still (VAPP-37). A missing episode has nothing to play: a click opens its menu.
 */
export function EpisodeRow({
  still,
  progress,
  kicker,
  title,
  meta,
  overview,
  next = false,
  missing = false,
  onPress,
  menu,
  focus = false,
}: {
  still: string | null;
  progress?: number | null;
  kicker: string;
  title: string;
  meta?: string;
  overview?: string | null;
  next?: boolean;
  missing?: boolean;
  onPress?: () => void;
  menu?: CardMenu;
  /** TV: takes the remote's focus when it appears (the player's episode list, on the one playing). */
  focus?: boolean;
}) {
  const { width } = useWindowDimensions();
  const phone = width < 768;
  const { near, events } = useNear();
  const m = useCardMenu(isTV ? undefined : menu);
  const box = useRef<ViewRef>(null);
  const reveal = useReveal(box);
  const got = useRef(false);
  useTvFocus(box, focus, got);
  const press = !missing ? onPress : menu && !isTV ? (finePointer() ? m.fromButton : m.sheet) : undefined;
  return (
    <View {...events} {...m.events}>
      <Focusable
        ref={box}
        onFocus={() => {
          got.current = true;
          reveal?.();
        }}
        // TV: the ring lies inside the row; outside, the screen's edge cut it.
        focusInside
        accessibilityRole={missing && !press ? undefined : "button"}
        aria-label={[kicker, title, meta].filter(Boolean).join(", ")}
        onPress={press}
        onLongPress={menu && !isTV ? m.sheet : undefined}
        disabled={!press}
        hasTVPreferredFocus={focus}
        style={(s: PressState) => [
          styles.ep,
          menu && !isTV && finePointer() && styles.epMenu,
          { backgroundColor: stateFill(next ? color.glowFill : "transparent", color.cream, s) },
          isTV && s.focused && { boxShadow: `inset 0 0 0 4px ${color.amber}` },
          isTV && s.focused && !next && { backgroundColor: color.ink2 },
        ]}
      >
        <View style={{ width: isTV ? 320 : phone ? 128 : 200 }}>
          <Picture uri={still} ratio={16 / 9} small>
            {progress ? <Progress value={progress} /> : null}
            {/* A click plays the episode (VAPP-37): the pointer near the row shows the play mark on its still. */}
            {missing || !onPress || isTV ? null : (
              <View aria-hidden style={[styles.epPlay, { opacity: near ? 1 : 0 }]}>
                <View style={styles.epPlayDot}>
                  <Icon name="play" tint={color.ink0} />
                </View>
              </View>
            )}
          </Picture>
        </View>
        <View style={styles.epText}>
          <Text style={[type.overline, { color: next ? color.amber : color.sand }]}>{kicker}</Text>
          <Text style={isTV ? type.tvLabel : type.t3}>{title}</Text>
          {meta ? <Text style={type.meta}>{meta}</Text> : null}
          {overview ? (
            <Text style={[phone ? type.meta : type.body, { color: color.sand }]} numberOfLines={phone ? 2 : 3}>
              {overview}
            </Text>
          ) : null}
        </View>
      </Focusable>
      {menu && !isTV ? (
        <MoreButton label={menu.label} shown={near || m.open} onPress={m.fromButton} anchor={m.more} />
      ) : null}
      {m.popover}
    </View>
  );
}

let reduceMotion = false;
void AccessibilityInfo.isReduceMotionEnabled?.()
  .then((on) => {
    reduceMotion = on;
  })
  .catch(() => {});

/** Until then (a second after the first skeleton) the app's first screen is up: it follows the splash, no delay. */
let coldUntil = 0;

/**
 * Skeleton: a still block in the exact size of what loads, shown only after 300 ms (most loads finish before) and
 * breathing in opacity; still with reduced motion. Never a spinner. The first screen after the splash shows its
 * skeletons at once: a cold load waits long, and 300 ms of a bare page (a heading alone) read as a jump.
 */
export function Skeleton({ style, delay = 300 }: { style: ViewStyle; delay?: number }) {
  if (!coldUntil) coldUntil = Date.now() + 1000;
  const [shown, setShown] = useState(() => delay === 0 || Date.now() < coldUntil);
  const fade = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    const t = setTimeout(() => setShown(true), delay);
    return () => clearTimeout(t);
  }, [delay]);
  useEffect(() => {
    if (!shown || reduceMotion) return;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(fade, { toValue: 0.5, duration: 900, useNativeDriver: !isWeb }),
        Animated.timing(fade, { toValue: 1, duration: 900, useNativeDriver: !isWeb }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [shown, fade]);
  return <Animated.View aria-hidden style={[styles.skel, style, { opacity: shown ? fade : 0 }]} />;
}

const styles = StyleSheet.create({
  // Never lower than a tab: in a column without room (the player's episode list) the row was squashed to nothing.
  tabs: { flexShrink: 1, maxWidth: "100%", minHeight: isTV ? size.tvButton : size.touch },
  // The scroller clips: room for the focus ring, taken back by the margins (as `scroller`).
  tabScroller: { flexGrow: 0, margin: -TRACK_PAD },
  // TV: focused pills are scaled up, so they need room between them.
  tabTrack: { gap: isTV ? space[4] : space[1], padding: TRACK_PAD },
  tab: {
    minHeight: isTV ? size.tvButton : size.touch,
    paddingHorizontal: isTV ? 32 : 14,
    borderRadius: radius.pill,
    justifyContent: "center",
  },
  tabFade: { position: "absolute", top: 0, bottom: 0, width: FADE + TRACK_PAD },
  cardBadge: { position: "absolute", left: 8, top: 8 },
  badges: { position: "absolute", top: 6, left: 6, flexDirection: "row", gap: 4 },
  badge: {
    ...type.caption,
    fontWeight: "700",
    color: color.cream,
    backgroundColor: "rgba(10,9,8,0.72)",
    borderRadius: radius.xs,
    paddingHorizontal: 6,
    paddingVertical: 2,
    overflow: "hidden",
  },
  art: { width: "100%", overflow: "hidden", backgroundColor: color.ink1, justifyContent: "flex-end" },
  // Margins: the web draws a clamped text's next line into its padding.
  missingArt: { margin: space[3], marginBottom: space[6] },
  pending: {
    backgroundColor: "transparent",
    borderWidth: 1.5,
    borderColor: color.line,
    alignItems: "center",
    justifyContent: "center",
    padding: space[4],
  },
  center: { textAlign: "center" },
  inposter: {
    position: "absolute",
    left: isTV ? 20 : 14,
    top: isTV ? 20 : 14,
    bottom: isTV ? 32 : 24,
    aspectRatio: 2 / 3,
    borderRadius: 8,
    boxShadow: "0 8px 24px rgba(0,0,0,0.45)",
  },
  prog: {
    position: "absolute",
    left: isTV ? 14 : 10,
    right: isTV ? 14 : 10,
    bottom: isTV ? 14 : 10,
    height: isTV ? 6 : 4,
    borderRadius: 2,
    backgroundColor: "rgba(11,9,8,0.72)",
  },
  progFill: { height: "100%", borderRadius: 2, backgroundColor: color.amber },
  card: { gap: CARD_GAP, flexShrink: 0, ...(isWeb ? ({ scrollSnapAlign: "start" } as ViewStyle) : {}) },
  // TV: native scrolling keeps the focused view on screen, so 24px of it lie below the words, off the screen's edge.
  cardLink: {
    gap: CARD_GAP,
    borderRadius: radius.md,
    ...(isTV ? { paddingBottom: space[6], marginBottom: -space[6] } : {}),
  },
  artFrame: { borderRadius: radius.md, backgroundColor: color.ink1, ...ART_FOOT },
  ctitle: { ...type.label, lineHeight: 20 },
  cmeta: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 },
  why: { ...type.caption, color: color.dust },
  kind: { fontFamily: font(700), color: color.cream },
  eps: { paddingTop: 30, paddingHorizontal: space[3], paddingBottom: 10, gap: 0 },
  epsPhone: { paddingTop: 26, paddingHorizontal: space[2], paddingBottom: space[2] },
  epsTV: { paddingTop: 44, paddingHorizontal: space[4], paddingBottom: 14 },
  epsGroups: { flexDirection: "row", flexWrap: "wrap", columnGap: isTV ? 6 : 4 },
  epsText: {
    fontFamily: font(400),
    fontSize: isTV ? 22 : 13,
    lineHeight: isTV ? 28 : 17,
    color: color.sand,
    fontVariant: ["tabular-nums"],
    flexShrink: 0,
  },
  epsB: { fontFamily: font(700), color: color.cream },
  epsNew: { flexDirection: "row", alignItems: "center", gap: isTV ? 8 : 6 },
  epsDot: {
    width: isTV ? 12 : 8,
    height: isTV ? 12 : 8,
    borderRadius: radius.pill,
    backgroundColor: color.available,
  },
  more: { position: "absolute", top: space[2], right: space[2] },
  moreHit: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center" },
  rowWrap: { gap: space[4] },
  rowhead: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 14 },
  grow: { flexGrow: 1, flexShrink: 1 },
  shrink: { flexShrink: 1 },
  // The track starts inside the scroller, which clips: room for the first card's hover outline or the TV's focus. The
  // margins take it back, so a row keeps its 8px above and below.
  scroller: { marginLeft: -TRACK_PAD, marginVertical: space[2] - TRACK_PAD },
  // The ramp and the wide frame's lit ground as view backgrounds (one draw each), not an SVG per card (ar-perf).
  epsRamp: {
    backgroundImage: "linear-gradient(to top, rgba(11,9,8,0.94) 0%, rgba(11,9,8,0.94) 45%, rgba(11,9,8,0) 100%)",
  } as ViewStyle,
  nobd: {
    backgroundColor: color.ink2,
    backgroundImage: `radial-gradient(ellipse 70% 90% at 20% 50%, ${color.ink3} 0%, ${color.ink2} 100%)`,
  } as ViewStyle,
  snap: { scrollSnapType: "x mandatory" } as never,
  track: { paddingVertical: TRACK_PAD, paddingLeft: TRACK_PAD, paddingRight: space[4] },
  skelTrack: { flexDirection: "row", overflow: "hidden", marginLeft: -TRACK_PAD, marginVertical: space[2] - TRACK_PAD },
  arrow: { position: "absolute", top: 0, bottom: 0, justifyContent: "center" },
  backdrop: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, overflow: "hidden" },
  backdropImage: { position: "absolute", top: 0, left: 0, right: 0, bottom: 1 },
  veils: { position: "absolute", top: 0, left: 0, right: 0, bottom: -2 },
  hero: { width: "100%", justifyContent: "flex-end", overflow: "hidden" },
  heroText: { gap: space[3], paddingBottom: space[12] },
  facts: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space[2] },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: isTV ? space[6] : space[3], marginTop: space[2] },
  dots: { flexDirection: "row", alignItems: "center", gap: space[2], marginTop: space[5] },
  // 44px targets around the small bars; the negative margin keeps the bars where the plain dots sit.
  dotsHit: { gap: 0, marginTop: space[5] - 20, marginBottom: -20, marginLeft: -16 },
  dotHit: {
    minWidth: 44,
    minHeight: 44,
    paddingHorizontal: 8,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 22,
  },
  heroArrow: { position: "absolute", top: 0, bottom: 0, justifyContent: "center" },
  dot: { width: 12, height: 4, borderRadius: 2, backgroundColor: "rgba(246,236,221,0.3)" },
  dotOn: { width: 28, backgroundColor: color.cream },
  ep: { flexDirection: "row", gap: 14, padding: 10, borderRadius: radius.md },
  // Room for the ⋯ button, so it never covers the episode's words.
  epMenu: { paddingRight: 52 },
  epText: { flex: 1, minWidth: 0, gap: 2 },
  epPlay: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  epPlayDot: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(246,236,221,0.92)",
  },
  skel: { backgroundColor: color.ink2, borderRadius: radius.md },
});
