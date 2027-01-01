// The component gallery (dev only): every ui-core component of the design system next to its rule from
// docs/design/catodi/system/components/*/README.md, with long German samples so wrapping shows. Built in development,
// or with EXPO_PUBLIC_GALLERY=1 for the screenshot run; otherwise it sends people home. The rules and samples are
// developer text, not app copy, so they are not in packages/i18n.

import { languages, translator } from "@catodi/i18n";
import {
  AppIcon,
  ArrivalsPanel,
  Avatar,
  BackButton,
  Backdrop,
  Badge,
  Banner,
  BoxSet,
  Button,
  CardSkeleton,
  CastCard,
  Check,
  Chip,
  Chips,
  Choice,
  ContentRow,
  castWidth,
  color,
  DayMark,
  Dialog,
  decorative,
  Empty,
  EpisodeRow,
  Field,
  GenrePanel,
  GenreTile,
  Glyph,
  genreColor,
  glass,
  Hero,
  Icon,
  type IconName,
  icons,
  LangChips,
  LanguageTable,
  Menu,
  type MenuAt,
  type MenuItem,
  MenuPopover,
  PhoneHeader,
  PlaybackError,
  PosterCard,
  PreviewState,
  posterWidth,
  RankCard,
  RequestStatus,
  Row,
  Scrubber,
  SectionHead,
  SideNav,
  Skeleton,
  SkeletonRow,
  Stepper,
  Switch,
  signedMs,
  space,
  TabBar,
  Toast,
  TopBar,
  type TrickTile,
  type,
  Wordmark,
  wideWidth,
} from "@catodi/ui-core";
import { Redirect } from "expo-router";
import { type ComponentRef, type ReactNode, useRef, useState } from "react";
import { Image, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { episodeBand } from "../src/library";

const enabled = __DEV__ || process.env.EXPO_PUBLIC_GALLERY === "1";
const noop = () => {};
/** The band's states: not started, started, new, all watched, one episode, and four digits (W9.6). */
const BAND_STATES = [
  { total: 32, watched: 0, new: 0 },
  { total: 32, watched: 18, new: 0 },
  { total: 16, watched: 14, new: 2 },
  { total: 32, watched: 32, new: 0 },
  { total: 1, watched: 0, new: 0 },
  { total: 1504, watched: 1293, new: 1 },
];

// Sample artwork as inline SVG, so the gallery needs no server: a near-white sky over snow (the bright case the
// veil must hold), busy stripes, and calm posters in the cover colours.
// react-native-web encodes the SVG after `;utf8,` itself.
const svg = (body: string, w = 1280, h = 720) =>
  `data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">${body}</svg>`;
const bright = svg(
  '<defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#eef3fa"/><stop offset=".6" stop-color="#ffffff"/><stop offset=".62" stop-color="#f4f4f2"/><stop offset="1" stop-color="#fbfbfb"/></linearGradient></defs><rect width="1280" height="720" fill="url(#s)"/>',
);
const busy = svg(
  '<defs><pattern id="p" width="24" height="24" patternUnits="userSpaceOnUse" patternTransform="rotate(30)"><rect width="12" height="24" fill="#f2f2f2"/><rect x="12" width="12" height="24" fill="#202a20"/></pattern></defs><rect width="1280" height="720" fill="url(#p)"/>',
);
const poster = (a: string, b: string) =>
  svg(
    `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="200" height="300" fill="url(#g)"/><circle cx="140" cy="90" r="46" fill="${b}" opacity=".7"/>`,
    200,
    300,
  );
const posters = [
  poster(color.coverPlum, color.amber),
  poster(color.coverTeal, color.cream),
  poster(color.coverRust, color.coverOchre),
  poster(color.coverIndigo, color.requested),
  poster(color.coverMoss, color.available),
  poster(color.coverWine, color.sand),
];
const face = poster("#6b4f3a", "#e9c9a8");
// A trickplay sheet: 4 × 4 numbered tiles of 160 × 90 (encoded: it is a CSS background, not an Image).
const sheet = `data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360">${Array.from(
    { length: 16 },
    (_, i) =>
      `<rect x="${(i % 4) * 160}" y="${Math.floor(i / 4) * 90}" width="160" height="90" fill="${i % 2 ? "#2c3d6b" : "#6e5126"}"/><text x="${(i % 4) * 160 + 80}" y="${Math.floor(i / 4) * 90 + 56}" font-size="36" text-anchor="middle" fill="#f6ecdd">${i + 1}</text>`,
  ).join("")}</svg>`,
)}`;
const HOUR = 3_600_000;
const tile = (ms: number): TrickTile => {
  const n = Math.min(15, Math.floor((ms / (2 * HOUR)) * 16));
  return { uri: sheet, x: (n % 4) * 160, y: Math.floor(n / 4) * 90, w: 160, h: 90, sheetW: 640, sheetH: 360 };
};
const clock = (ms: number) => {
  const t = Math.round(ms / 1000);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const sec = t % 60;
  return `${h ? `${h}:${String(m).padStart(2, "0")}` : m}:${String(sec).padStart(2, "0")}`;
};
// A long track list: own languages, others A–Z, commentary last (README build default 3).
const langs = [
  "Dansk",
  "Eesti",
  "Français",
  "Hrvatski",
  "Magyar",
  "Nederlands",
  "Norsk",
  "Polski",
  "Português",
  "Suomi",
  "Svenska",
  "Türkçe",
];
const trackSections = (pick: string, set: (k: string) => void) => [
  {
    items: [{ label: "Aus", selected: pick === "off", onPress: () => set("off") }],
  },
  {
    title: "Deine Sprachen",
    items: [
      { label: "Deutsch", selected: pick === "de", onPress: () => set("de") },
      { label: "Deutsch", sub: "nur Schilder", selected: pick === "de-f", onPress: () => set("de-f") },
      { label: "Deutsch", sub: "für Hörgeschädigte", selected: pick === "de-sdh", onPress: () => set("de-sdh") },
      { label: "Italiano", selected: pick === "it", onPress: () => set("it") },
    ],
  },
  {
    title: "Weitere Sprachen",
    items: langs.map((l) => ({ label: l, selected: pick === l, onPress: () => set(l) })),
  },
];

const cardMenu = (title: string): { label: string; items: MenuItem[] } => ({
  label: `Mehr zu ${title}`,
  items: [
    { label: "Auf meine Liste", icon: "plus", onPress: noop },
    { label: "Hinzufügen zu …", icon: "list", onPress: noop },
    { label: "Auf Englisch wünschen", icon: "wish", onPress: noop },
    { label: "Als gesehen markieren", icon: "check", onPress: noop },
  ],
});

/** One control in rest, hover and pressed (forced with PreviewState), and disabled. */
function States({ label, of }: { label: string; of: (disabled: boolean) => ReactNode }) {
  return (
    <View style={styles.stateRow}>
      <Text style={[type.meta, styles.stateName]}>{label}</Text>
      <View style={styles.stateCell}>{of(false)}</View>
      <View style={styles.stateCell}>
        <PreviewState.Provider value="hover">{of(false)}</PreviewState.Provider>
      </View>
      <View style={styles.stateCell}>
        <PreviewState.Provider value="press">{of(false)}</PreviewState.Provider>
      </View>
      <View style={styles.stateCell}>{of(true)}</View>
    </View>
  );
}

function Item({ name, rule, children }: { name: string; rule: string; children: ReactNode }) {
  return (
    <View style={styles.item}>
      <View style={styles.rule}>
        <Text role="heading" aria-level={2} style={type.t2}>
          {name}
        </Text>
        <Text style={[type.body, { color: color.sand }]}>{rule}</Text>
      </View>
      <View style={styles.sample}>{children}</View>
    </View>
  );
}

export default function Gallery() {
  const { width } = useWindowDimensions();
  const [chips, setChips] = useState(["de", "it"]);
  const [copy, setCopy] = useState<string | null>("de");
  const [on, setOn] = useState(true);
  const [check, setCheck] = useState(false);
  const [text, setText] = useState("");
  const [listed, setListed] = useState(false);
  const [menuAt, setMenuAt] = useState<MenuAt | null>(null);
  const opener = useRef<ComponentRef<typeof View>>(null);
  const [track, setTrack] = useState("de");
  const [offset, setOffset] = useState(150);
  const [pos, setPos] = useState(HOUR * 0.6);
  const [hero, setHero] = useState(0);
  const [dialog, setDialog] = useState(false);
  if (!enabled) return <Redirect href="/" />;
  const toggle = (l: string) => setChips(chips.includes(l) ? chips.filter((c) => c !== l) : [...chips, l]);
  const tab = (label: string, icon: IconName, current = false) => ({ label, icon, current, onPress: noop });
  return (
    <ScrollView style={styles.page} contentContainerStyle={styles.content}>
      <View role="main" style={styles.column}>
        <Text role="heading" aria-level={1} style={type.t1}>
          Component gallery
        </Text>

        <Item
          name="Logo"
          rule="Use the files, never redraw the marks. Wordmark is live type: Cat in glow, odi in cream."
        >
          <View style={styles.wrap}>
            <AppIcon size={96} />
            <Glyph size={90} label="Catodi" />
            <Wordmark size={40} />
          </View>
        </Item>

        <Item name="Icons" rule="24px grid, 2px stroke, round caps, currentColor; playback icons filled. 20px in text.">
          <View style={styles.wrap}>
            {(Object.keys(icons) as IconName[]).map((n) => (
              <View key={n} style={styles.icon}>
                <Icon name={n} size={24} />
                <Text style={type.meta}>{n}</Text>
              </View>
            ))}
          </View>
        </Item>

        <Item
          name="Type"
          rule="Titles 800 with slight negative tracking; body 400–700; caption 13 is the smallest on phone."
        >
          <Text style={width < 768 ? type.displaySm : type.display}>Il treno di notte</Text>
          <Text style={type.t1}>Weiterschauen</Text>
          <Text style={type.t2}>Kürzlich hinzugefügt</Text>
          <Text style={type.t3}>Episode 4 · The lighthouse</Text>
          <Text style={type.bodyLg}>Ein Nachtzug quert die Alpen. Drei Fremde teilen ein Abteil.</Text>
          <Text style={type.body}>Audio: Deutsch · Untertitel: aus</Text>
          <Text style={type.label}>Fortsetzen</Text>
          <Text style={type.caption}>2019 · 1 h 52 min</Text>
          <Text style={type.overline}>Neu in der Mediathek</Text>
          <Text style={type.mono}>1:38 / 4:18</Text>
        </Item>

        <Item
          name="Button"
          rule="Exactly one primary per screen. Labels wrap, never truncate. Icon-only needs a label."
        >
          <View style={styles.wrap}>
            <Button label="Fortsetzen · 38 min übrig" icon="play" primary large glow onPress={noop} />
            <Button label="Details zeigen" variant="glass" large onPress={noop} />
            <Button label="Auf meine Liste" icon="plus" iconOnly variant="glass" large onPress={noop} />
            <Button label="Einschalten" variant="outline" onPress={noop} />
            <Button label="Abbrechen" onPress={noop} />
            <Button label="Nicht jetzt" variant="ghost" onPress={noop} />
            <Button label="Widerrufen" danger onPress={noop} />
            <Button label="Speichern" disabled onPress={noop} />
          </View>
        </Item>

        <Item
          name="Interaction states"
          rule="Colour only: hover mixes 8% of the label colour into the fill, pressed 16% (primary: glow-hot, glow-pressed); disabled 40% and inert. Nothing moves, grows or changes weight, so a click at the very edge still lands. Focus (Tab to it) is a 3px amber outline at 3px offset. Columns: rest, hover, pressed, disabled."
        >
          <States
            label="primary"
            of={(d) => <Button label="Abspielen" icon="play" primary disabled={d} onPress={noop} />}
          />
          <States label="filled" of={(d) => <Button label="Abbrechen" disabled={d} onPress={noop} />} />
          <States label="glass" of={(d) => <Button label="Details" variant="glass" disabled={d} onPress={noop} />} />
          <States
            label="outline"
            of={(d) => <Button label="Wünsche" variant="outline" disabled={d} onPress={noop} />}
          />
          <States
            label="ghost"
            of={(d) => <Button label="Nicht jetzt" variant="ghost" disabled={d} onPress={noop} />}
          />
          <States
            label="icon"
            of={(d) => <Button label="Suchen" icon="search" iconOnly variant="glass" disabled={d} onPress={noop} />}
          />
          <States label="chip" of={(d) => (d ? null : <Chip label="Deutsch" on={false} onPress={noop} />)} />
          <States label="chip on" of={(d) => (d ? null : <Chip label="Deutsch" on onPress={noop} />)} />
          <States
            label="segment"
            of={(d) =>
              d ? null : (
                <Choice
                  label="Sprache"
                  value="de"
                  onChange={noop}
                  options={[
                    { value: "de", label: "Deutsch" },
                    { value: "it", label: "Italiano" },
                  ]}
                />
              )
            }
          />
          <States
            label="check"
            of={(d) => (d ? null : <Check label="Auch für Kinder" checked={false} onChange={noop} />)}
          />
          <States label="switch" of={(d) => (d ? null : <Switch label="Untertitel" value onChange={noop} />)} />
          <States
            label="menu item"
            of={(d) =>
              d ? null : (
                <Menu label="Ton" sections={[{ items: [{ label: "Deutsch", selected: false, onPress: noop }] }]} />
              )
            }
          />
          <States
            label="card"
            of={(d) =>
              d ? null : (
                <PosterCard
                  title="Der Pate"
                  image={posters[0] as string}
                  meta="1972"
                  width={120}
                  href="/gallery"
                  onPress={noop}
                  menu={cardMenu("Der Pate")}
                />
              )
            }
          />
        </Item>

        <Item
          name="Toggle with a fixed width (swap)"
          rule="Both labels sit in one cell: the button keeps the longer label's width and nothing beside it moves; the icon changes inside the same 20px box."
        >
          <View style={styles.wrap}>
            <Button
              label={listed ? "Auf meiner Liste" : "Auf meine Liste"}
              swap={listed ? "Auf meine Liste" : "Auf meiner Liste"}
              icon={listed ? "check" : "plus"}
              variant="glass"
              large
              onPress={() => setListed(!listed)}
            />
            <Button label="Teilen" icon="share" variant="glass" large onPress={noop} />
          </View>
        </Item>

        <Item
          name="Tooltip, menu"
          rule="Icon-only buttons show their label below after 500 ms of hover, never over the button. Menus open on click, never on hover; Esc or a click outside closes them and the focus returns; ↑ / ↓ move, Enter picks. Below 768 px a menu is a bottom sheet."
        >
          <View style={styles.wrap}>
            <Button label="Auf meine Liste" icon="plus" iconOnly variant="glass" onPress={noop} />
            <View ref={opener}>
              <Button
                label="Menü öffnen"
                onPress={() =>
                  opener.current?.measureInWindow((x, y, w, h) => setMenuAt({ x: x + w, y: y + h + 4, from: "button" }))
                }
              />
            </View>
          </View>
          <MenuPopover
            label="Mehr zu Der Pate"
            at={menuAt}
            onClose={() => setMenuAt(null)}
            sections={[{ items: cardMenu("Der Pate").items }]}
          />
        </Item>

        <Item
          name="Chip, LangChips, Badge"
          rule="Selected chip is cream fill, never amber, never an added icon. Max three languages, then +N."
        >
          <Chips label="Angezeigte Sprachen">
            {["de", "it", "en"].map((l) => (
              <Chip
                key={l}
                label={l === "de" ? "Deutsch" : l === "it" ? "Italiano" : "English"}
                on={chips.includes(l)}
                onPress={() => toggle(l)}
              />
            ))}
          </Chips>
          <View style={styles.wrap}>
            <LangChips codes={["de", "it", "en", "fr"]} mine={["de"]} more={1} />
            <Badge label="Neu" kind="new" />
            <Badge label="Gewünscht" kind="requested" />
            <Badge label="2" kind="count" />
            <Badge label="4K" />
          </View>
        </Item>

        <Item
          name="CopySwitcher (Choice)"
          rule="Selected is cream fill; a missing language is the dashed blue request option. Wraps, never scrolls."
        >
          <Choice
            label="Sprache"
            value={copy}
            onChange={setCopy}
            options={[
              { value: "de", label: "Deutsch" },
              { value: "it", label: "Italiano · Original" },
              { value: "en", label: "Auf Englisch wünschen", missing: true },
            ]}
          />
        </Item>

        <Item
          name="Switch and box"
          rule="A switch sits at the end of a row and applies at once; on is the amber track."
        >
          <Row
            title="Untertitel automatisch einschalten"
            detail="Wenn die Sprache nicht deine ist"
            end={<Switch label="Untertitel automatisch einschalten" value={on} onChange={setOn} />}
          />
          <Check label="Auch für Kinderprofile" checked={check} onChange={setCheck} />
        </Item>

        <Item
          name="Input"
          rule="Always a visible label; placeholders are examples. Error: danger border plus what to do."
        >
          <Field
            label="Name"
            value={text}
            onChangeText={setText}
            placeholder="z. B. Wohnzimmer"
            hint="So heißt das Gerät in deiner Liste."
          />
          <Field
            label="Code"
            value="12"
            onChangeText={noop}
            error="Der Code hat acht Ziffern. Schau noch einmal auf den Fernseher."
          />
        </Item>

        <Item
          name="PosterCard"
          rule="One link per card (Cmd/Ctrl-click opens a new tab). Hover: 2px sand outline around the art, the name underlined, the ⋯ menu fades in (also right-click, Shift + F10, long press on touch). Progress inside the poster; pending is a hairline frame with a blue badge. Titles clamp at two lines."
        >
          <View style={styles.wrap}>
            <PosterCard
              title="Il treno di notte"
              image={posters[1] as string}
              meta="2019"
              progress={0.4}
              width={posterWidth(width)}
              href="/gallery"
              onPress={noop}
              menu={cardMenu("Il treno di notte")}
            />
            <PosterCard
              title="Die unglaublich lange Geschichte vom Leuchtturmwärter und seiner Katze"
              image={null}
              meta="Serie · 3 Staffeln"
              width={posterWidth(width)}
              onPress={noop}
            />
            <PosterCard title="Der Fuchs" image={null} pending="Gewünscht" width={posterWidth(width)} />
            <PosterCard
              title="Folge 4 · Der Leuchtturm"
              image={busy}
              meta="38 Min. übrig"
              menu={{
                label: "Mehr zu Folge 4",
                items: [
                  { label: "Zur Titelseite", icon: "info", onPress: noop },
                  { label: "Aus Weiterschauen entfernen", icon: "close", onPress: noop },
                  ...cardMenu("Folge 4").items,
                ],
              }}
              wide
              progress={0.7}
              width={wideWidth(width)}
              onPress={noop}
            />
          </View>
        </Item>

        <Item
          name="Episode band"
          rule="Series posters only (README Films and series apart): not started, started, new (green, own line), all watched (seen, 55%), one episode, and 1.293 / 1.504 on the narrowest desktop card (150px), in all five languages. Wraps only between groups."
        >
          {languages.map((l) => (
            <View key={l} style={styles.wrap} aria-label={l}>
              {BAND_STATES.map((e, i) => {
                const tr = translator(l);
                const band = episodeBand(e, l, tr);
                return (
                  <PosterCard
                    // biome-ignore lint/suspicious/noArrayIndexKey: fixed samples
                    key={i}
                    title={`${l.toUpperCase()} · ${band?.label ?? ""}`}
                    image={posters[i % posters.length] as string}
                    kind={tr("requestKindSeries")}
                    meta={tr("titleSeasonCount", { n: i + 1 })}
                    eps={band}
                    width={150}
                    href="/gallery"
                    onPress={noop}
                  />
                );
              })}
            </View>
          ))}
        </Item>

        <Item
          name="ContentRow"
          rule="A titled row that scrolls sideways and snaps to cards. On desktop the arrows sit over the edges while the row is hovered or has focus, page by the visible width and hide at the start and end. One Tab stop per row; ← / → move inside. Hidden when empty."
        >
          <ContentRow
            title="Weiterschauen"
            caption="auf jedem Gerät, in jeder Sprache"
            arrows={{ back: "Zurückblättern", next: "Weiterblättern" }}
          >
            {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
              <PosterCard
                key={n}
                title={`Titel ${n}`}
                image={posters[n % posters.length] as string}
                meta="2021"
                width={posterWidth(width)}
                href="/gallery"
                onPress={noop}
                menu={cardMenu(`Titel ${n}`)}
              />
            ))}
          </ContentRow>
        </Item>

        <Item
          name="Home rhythm"
          rule="Every kind of row has its own shape, grouped under section heads: the arrivals panel, posters split by day marks, genre tiles in their fixed colours (cream text only), the top 10 with outlined ranks, one genre in depth with its panel, and the collections as box sets."
        >
          <SectionHead title="Für dich" />
          <ArrivalsPanel
            posters={posters.slice(0, 3)}
            title="Deine Wünsche sind da"
            body="Die Glut, L’orto di Nonna und Rocket Summer sind jetzt in der Mediathek."
            action={{ label: "Alle 3 ansehen", onPress: noop }}
          />
          <SectionHead title="Neu in der Mediathek" />
          <ContentRow title="Neu hinzugefügt" arrows={{ back: "Zurückblättern", next: "Weiterblättern" }}>
            <DayMark label="Heute" />
            {posters.slice(0, 2).map((p, i) => (
              <PosterCard
                key={p}
                title={`Heute ${i + 1}`}
                image={p}
                meta="2021"
                width={posterWidth(width)}
                onPress={noop}
              />
            ))}
            <DayMark label="Diese Woche" />
            {posters.slice(2, 5).map((p, i) => (
              <PosterCard
                key={p}
                title={`Woche ${i + 1}`}
                image={p}
                meta="Serie · 2 Staffeln"
                width={posterWidth(width)}
                onPress={noop}
              />
            ))}
            <DayMark label="Früher" />
            <PosterCard
              title="Salt Flats"
              image={posters[5] as string}
              meta="2022"
              width={posterWidth(width)}
              onPress={noop}
            />
          </ContentRow>
          <SectionHead title="Entdecken" />
          <ContentRow title="Genres" arrows={{ back: "Zurückblättern", next: "Weiterblättern" }}>
            {[
              ["18", "Drama", "214 Titel"],
              ["28", "Action", "120 Titel"],
              ["35", "Komödie", "96 Titel"],
              ["53", "Thriller", "88 Titel"],
              ["12", "Abenteuer", "75 Titel"],
              ["80", "Krimi", "63 Titel"],
              ["16", "Animation", "41 Titel"],
              ["99", "Doku", "37 Titel"],
              ["10770", "TV-Film", "12 Titel"],
            ].map(([id, name, count], i) => (
              <GenreTile
                key={id}
                id={id as string}
                name={name as string}
                count={count as string}
                peek={posters[i % posters.length]}
                href="/gallery"
                onPress={noop}
              />
            ))}
          </ContentRow>
          <ContentRow
            title="Am besten bewertet"
            caption="in deinen Sprachen, nach IMDb"
            arrows={{ back: "Zurückblättern", next: "Weiterblättern" }}
          >
            {posters.slice(0, 5).map((p, i) => (
              <RankCard
                key={p}
                rank={i + 1}
                title={`Platz ${i + 1}`}
                image={p}
                meta={`2021 · IMDb ${(8.1 - i * 0.2).toFixed(1).replace(".", ",")}`}
                width={width < 768 ? 112 : 150}
                href="/gallery"
                onPress={noop}
              />
            ))}
          </ContentRow>
          <View style={[styles.wrap, { alignItems: "stretch" }]}>
            <GenrePanel
              id="18"
              overline="Genre"
              name="Drama"
              detail="214 Titel, 38 davon ungesehen"
              more="Alle zeigen"
              href="/gallery"
              onPress={noop}
            />
            <View style={{ flex: 1, minWidth: 0 }}>
              <ContentRow title="Drama" arrows={{ back: "Zurückblättern", next: "Weiterblättern" }}>
                {posters.map((p, i) => (
                  <PosterCard
                    key={p}
                    title={`Drama ${i + 1}`}
                    image={p}
                    meta="2023"
                    width={posterWidth(width)}
                    onPress={noop}
                  />
                ))}
              </ContentRow>
            </View>
          </View>
          <SectionHead title="Sammlungen" />
          <ContentRow title="Sammlungen" arrows={{ back: "Zurückblättern", next: "Weiterblättern" }}>
            <BoxSet
              title="Nachtzüge"
              meta="3 Filme · 2017–2021"
              watched="1 von 3 gesehen"
              posters={posters.slice(0, 3)}
              href="/gallery"
              onPress={noop}
            />
            <BoxSet
              title="Raketensommer"
              meta="4 Filme · 2016–2024"
              watched="noch nicht angefangen"
              posters={posters.slice(3, 6)}
              href="/gallery"
              onPress={noop}
            />
            <BoxSet
              title="Nonna Ada"
              meta="2 Filme · 2014–2022"
              watched="alle gesehen"
              posters={[posters[4] as string, null]}
              href="/gallery"
              onPress={noop}
            />
          </ContentRow>
          <View style={styles.wrap}>
            {Object.entries({ Drama: "18", Krimi: "80", Andere: "37" }).map(([n, id]) => (
              <View key={id} style={[styles.swatch, { backgroundColor: genreColor(id) }]}>
                <Text style={type.label}>{n}</Text>
              </View>
            ))}
          </View>
        </Item>

        <Item
          name="CastCard"
          rule="Round photo, or the initials on ink-200; name and role. A link to the person once that page exists; hover outlines the photo."
        >
          <ContentRow title="Besetzung" arrows={{ back: "Zurückblättern", next: "Weiterblättern" }}>
            <CastCard name="Alba Ferri" character="Marta" photo={face} href="/gallery" onPress={noop} />
            <CastCard name="Jonas Leitner" character="Der Schaffner" photo={null} href="/gallery" onPress={noop} />
            <CastCard name="Giulia" character="Die Fremde" photo={null} />
            {[1, 2, 3, 4, 5].map((n) => (
              <View key={n} style={{ width: castWidth(width) }}>
                <CastCard name={`Person ${n}`} character="Nebenrolle" photo={n % 2 ? face : null} />
              </View>
            ))}
          </ContentRow>
        </Item>

        <Item
          name="Hero"
          rule="Text always on the veil, strong enough for bright and busy art; the bottom fades into ink-000 and the picture stops 1px short (no hairline). Never rotates by itself; dots show the position (D20)."
        >
          <Hero
            image={bright}
            overline="Neu hinzugefügt"
            title="Il treno di notte"
            facts={["2019", "FSK 12", "112 Min.", "Drama, Thriller", "IMDb 7,4"]}
            overview="Ein Nachtzug quert die Alpen. Drei Fremde teilen ein Abteil, und bis Bologna weiß jeder etwas, das er nicht wissen sollte."
            actions={
              <>
                <Button label="Abspielen" icon="play" primary large glow onPress={noop} />
                <Button label="Details zeigen" variant="glass" large onPress={noop} />
              </>
            }
            dots={{ count: 5, index: 0, label: "Titel 1 von 5" }}
            level={2}
          />
          <Hero
            image={busy}
            overline="Über unruhigem Bild"
            title="The Matrix"
            facts={["1999", "136 Min.", "Action"]}
            actions={<Button label="Details zeigen" variant="glass" large onPress={noop} />}
            level={2}
          />
        </Item>

        <Item
          name="EpisodeRow"
          rule="Next up gets the glow-fill ground and the amber kicker, once per list. Missing: faded, no play."
        >
          <EpisodeRow
            still={null}
            kicker="Als Nächstes · Folge 4"
            title="4. Der Leuchtturm"
            meta="48 Min. · DE IT"
            overview="Marta findet den Brief im Leuchtturm und fährt allein zurück."
            next
            progress={0.2}
            onPress={noop}
          />
          <EpisodeRow still={null} kicker="Folge 5" title="5. Die Überfahrt" meta="51 Min. · DE" onPress={noop} />
          <EpisodeRow still={null} kicker="Folge 6 · Nicht in der Mediathek" title="6. Heimkehr" missing />
        </Item>

        <Item
          name="LanguageTable"
          rule="One radio row per copy and edition; dashed blue rows to request; one line on shared progress."
        >
          <LanguageTable
            label="Sprache und Fassung"
            value={copy}
            onSelect={setCopy}
            onRequest={noop}
            rows={[
              { key: "de", title: "Deutsch", detail: "4K · HDR10 · AC3 5.1 · Untertitel: DE, EN" },
              { key: "it", title: "Italiano · Director's Cut", detail: "1080p · AAC 2.0" },
              { key: "en", title: "Auf Englisch wünschen", request: true },
            ]}
            note="Der Fortschritt gilt für alle Sprachen."
          />
        </Item>

        <Item
          name="Menu"
          rule="Selected: glow-fill row plus an amber check. Section heads in overline; extra info right in sand."
        >
          <View style={{ maxWidth: 360 }}>
            <Menu
              label="Ton"
              sections={[
                {
                  title: "Ton",
                  items: [
                    { label: "Deutsch", detail: "5.1", selected: true, onPress: noop },
                    { label: "Italiano", detail: "Stereo", selected: false, onPress: noop },
                  ],
                },
                { title: "Mehr", items: [{ label: "Problem melden", icon: "flag", onPress: noop }] },
              ]}
            />
          </View>
        </Item>

        <Item
          name="Glass"
          rule="glass-bar (scrolled header, sticky title bar: ink-000 at 80%) and glass-layer (menus, popovers, dialogs: ink-200 at 88%), both with a 20px blur and saturate 1.2. Solid on TV, in Contrast, with reduced transparency and without backdrop-filter; text contrast is checked against the solid colour. Left: as this browser draws it; right: the solid fallback."
        >
          <View style={styles.glassStage}>
            <Image source={{ uri: busy }} style={StyleSheet.absoluteFill} {...decorative} />
            <View style={styles.wrap}>
              {(["bar", "layer"] as const).map((k) =>
                [true, false].map((blur) => (
                  <View key={`${k}${blur}`} style={[styles.glassChip, glass(k, blur ? undefined : false)]}>
                    <Text style={type.label}>{`glass-${k}${blur ? "" : " · solid"}`}</Text>
                    <Text style={type.meta}>Schilder auf Deutsch werden immer gezeigt.</Text>
                  </View>
                )),
              )}
            </View>
          </View>
        </Item>

        <Item
          name="Header after scrolling"
          rule="Over the hero the bar is transparent. Once the hero's bottom passes under it (or after 24px without a hero) it turns glass-bar with a 1px line, in 180 ms, background only: height, content and positions stay, so nothing shifts. Screens spread useBarScroll(heroBottom) on their ScrollView; Page reports on its own. Top: over the hero; bottom: scrolled."
        >
          {[false, true].map((g) => (
            <View key={String(g)} style={[styles.box, styles.barStage]}>
              <Backdrop uri={g ? busy : bright} phone={false} />
              <Banner glassy={g}>
                <TopBar
                  width={Math.max(width, 1024)}
                  home={{ label: "Catodi, Start", onPress: noop }}
                  label={g ? "Mediathek (gescrollt)" : "Mediathek (über dem Hero)"}
                  tabs={[tab("Start", "home", true), tab("Filme", "film"), tab("Serien", "tv"), tab("Listen", "list")]}
                  end={<Avatar name="Max" />}
                />
              </Banner>
            </View>
          ))}
        </Item>

        <Item
          name="Back placement"
          rule="One place everywhere: the button's outer edge on the page gutter. Desktop 48px and tablet 24px from the left, centred in the 72px top row; phone 16px in and 16px under the safe area (icon only); TV the safe area. The top bar with Back, every page and the player take it from backPlace, so Back never jumps."
        >
          <View style={[styles.box, styles.backStage]}>
            <BackButton label="Zurück (Beispiel Desktop)" width={1440} safeTop={0} onPress={noop} />
            <Text style={[type.meta, styles.backNote]}>Desktop: 48 / 14</Text>
          </View>
          <View style={[styles.box, styles.backStage, { width: 390 }]}>
            <BackButton label="Zurück (Beispiel Telefon)" width={390} safeTop={0} onPress={noop} />
            <Text style={[type.meta, styles.backNote]}>Phone: 16 / 16</Text>
          </View>
          <View style={[styles.box, { width: Math.min(width - 32, 1024) }]}>
            <TopBar
              width={1024}
              home={{ label: "Catodi, Start", onPress: noop }}
              label="Titelseite"
              tabs={[]}
              back={{ label: "Zurück (Beispiel Titelseite)", onPress: noop }}
              end={<Avatar name="Max" />}
            />
          </View>
        </Item>

        <Item
          name="Track menu"
          rule="glass-layer, as tall as its place lets it be (here 480px), scrolls inside with sticky group heads and fades out where more rows follow. Aus first, your languages, then Weitere Sprachen A–Z; forced and SDH are the second line of a row, never groups of their own. From 12 rows a filter field sits on top, focused on open with a keyboard. TV: seven rows, no filter."
        >
          <View style={{ maxWidth: 360, maxHeight: 480 }}>
            <Menu
              label="Untertitel"
              filter="Sprache suchen"
              sections={trackSections(track, setTrack)}
              note="Gemerkt für Il treno di notte auf diesem Gerät."
            />
          </View>
        </Item>

        <Item
          name="Stepper"
          rule="Audio offset: − and + with the value between in mono, not a slider. Steps of 50 ms, a long press repeats, ±2000 ms; 0 says synchron. Zurücksetzen shows only when it is not 0 and keeps its place, so nothing moves."
        >
          <Stepper
            label="Tonversatz"
            value={offset}
            onChange={setOffset}
            format={signedMs}
            hint="synchron"
            less="50 ms früher"
            more="50 ms später"
            reset="Zurücksetzen"
          />
          <Stepper
            label="Tonversatz (null)"
            value={0}
            onChange={noop}
            format={signedMs}
            hint="synchron"
            less="50 ms früher"
            more="50 ms später"
            reset="Zurücksetzen"
          />
        </Item>

        <Item
          name="Scrubber"
          rule="Hit area always 24px; the bar 4px at rest and 8px on hover (a scale, nothing moves), a 16px glow thumb, the buffered part in cream 25%, 2px gaps at chapters. Above the pointer the time on a glass-layer pill and the 160×90 trickplay slot, which collapses without sprites. Rows: rest; hover with trickplay; hover without sprites."
        >
          <View style={styles.scrubStage}>
            <Scrubber
              label="Position"
              pos={pos}
              duration={2 * HOUR}
              buffered={pos + 0.1 * HOUR}
              onSeek={setPos}
              clock={clock}
              tile={tile}
              chapters={[
                { startMs: 0, title: "Opening" },
                { startMs: 0.5 * HOUR, title: "The heist" },
                { startMs: 1.2 * HOUR, title: "Ending" },
              ]}
            />
          </View>
          <View style={[styles.scrubStage, { paddingTop: 150 }]}>
            <Scrubber
              label="Position, mit Vorschau"
              pos={pos}
              duration={2 * HOUR}
              buffered={pos + 0.1 * HOUR}
              onSeek={setPos}
              clock={clock}
              tile={tile}
              forceHover={1.5 * HOUR}
            />
          </View>
          <View style={[styles.scrubStage, { paddingTop: 50 }]}>
            <Scrubber
              label="Position, ohne Vorschau"
              pos={pos}
              duration={2 * HOUR}
              onSeek={setPos}
              clock={clock}
              forceHover={0.3 * HOUR}
            />
          </View>
        </Item>

        <Item
          name="Hero dots and arrows"
          rule="Never turns by itself. Desktop: ← / → over the edges on hover and focus (hidden at the start and end), dots clickable with 44px targets, ← / → keys inside the hero. Phone: swipe, the dots are not tappable but announced (Titel 1 von 3)."
        >
          <Hero
            image={[busy, bright, posters[2] as string][hero] as string}
            overline={hero === 0 ? "Gut bewertet · noch nicht gesehen" : "Neu"}
            title={["Il treno di notte", "The Matrix", "Salt Flats"][hero] as string}
            facts={["2019", "112 Min."]}
            actions={
              <>
                <Button label="Abspielen" icon="play" primary large glow onPress={noop} />
                <Button label="Details zeigen" variant="glass" large onPress={noop} />
              </>
            }
            dots={{
              count: 3,
              index: hero,
              label: `Titel ${hero + 1} von 3`,
              onChange: setHero,
              item: (i) => `Titel ${i + 1}`,
              prev: "Vorheriger Titel",
              next: "Nächster Titel",
            }}
            level={2}
          />
        </Item>

        <Item
          name="Wide card without a backdrop"
          rule="Continue watching when a title has no backdrop: the poster stands inside the 16:9 frame on ink-200 (nobd + inposter), progress as usual; the title is printed once, below, never inside an empty frame. Without even a poster the frame stays empty."
        >
          <View style={styles.wrap}>
            <PosterCard
              title="Der Krieg der Rohirrim"
              image={posters[0] as string}
              nobd
              meta="noch 1 Std. 12 Min."
              wide
              progress={0.35}
              width={wideWidth(width)}
              onPress={noop}
            />
            <PosterCard
              title="Der Hobbit: Smaugs Einöde"
              image={null}
              meta="noch 48 Min."
              wide
              progress={0.6}
              width={wideWidth(width)}
              onPress={noop}
            />
          </View>
        </Item>

        <Item
          name="Dialog"
          rule="glass-layer, 480px, centred over the page with the veil behind; a bottom sheet below 768. Esc or a click outside closes, Enter is the primary."
        >
          <View style={styles.wrap}>
            <Button label="Dialog öffnen" onPress={() => setDialog(true)} />
          </View>
          {dialog ? (
            <Dialog label="Fortsetzen?" onClose={() => setDialog(false)} onEnter={() => setDialog(false)}>
              <Image source={{ uri: busy }} style={styles.dialogArt} {...decorative} />
              <View style={styles.dialogBody}>
                <Text style={type.t2}>Il treno di notte</Text>
                <Text style={type.meta}>noch 38 Min.</Text>
                <Button label="Fortsetzen ab 1:14:02" primary autoFocus onPress={() => setDialog(false)} />
                <Button label="Von vorne" onPress={() => setDialog(false)} />
                <Button label="Zurück" variant="ghost" onPress={() => setDialog(false)} />
              </View>
            </Dialog>
          ) : null}
        </Item>

        <Item
          name="Playback error"
          rule="Inside the player over the last frame dimmed with the veil: the message and what still works, Erneut versuchen (primary), one button per other copy, Problem melden, Zurück; the note that the admin already sees it; a closed Details fold-out with the code and the technical lines in mono, plus Details kopieren."
        >
          <View style={[styles.box, styles.errorStage]}>
            <Image source={{ uri: busy }} style={StyleSheet.absoluteFill} {...decorative} />
            <PlaybackError
              title="Das klappt gerade nicht."
              body="Der Fernseher kann diese Datei nicht abspielen. Die italienische Fassung geht."
              actions={
                <>
                  <Button label="Erneut versuchen" primary onPress={noop} />
                  <Button label="Italiano · Extended" onPress={noop} />
                  <Button label="Problem melden" variant="outline" onPress={noop} />
                  <Button label="Zurück zum Titel" variant="ghost" onPress={noop} />
                </>
              }
              note="Dein Admin sieht den Fehler bereits."
              details={{
                label: "Details",
                lines: ["playback.failed · decode", "hevc main10 → h264 · worker gpu-1", "ffmpeg exit 1 at 00:41:12"],
                copy: { label: "Details kopieren", onPress: noop },
              }}
            />
          </View>
        </Item>

        <Item
          name="EmptyState"
          rule="The cat, a short title, one plain sentence, optionally one button. Never in the player."
        >
          <Empty
            title="Alles geschaut"
            body="Neue Folgen erscheinen hier, sobald sie da sind."
            action={<Button label="Filme ansehen" onPress={noop} />}
          />
          <Empty title="Der Server zu Hause antwortet nicht" body="Deine Downloads spielen trotzdem." dim />
        </Item>

        <Item
          name="Skeleton"
          rule="Still blocks in the exact size of what loads (a card: art, name and meta lines; a row: its head and track), only after 300 ms, breathing in opacity; still with reduced motion."
        >
          <View style={styles.wrap}>
            <CardSkeleton width={posterWidth(width)} />
            <CardSkeleton width={wideWidth(width)} wide />
            <Skeleton delay={0} style={{ width: 200, height: 16 }} />
          </View>
          <SkeletonRow count={6} />
        </Item>

        <Item
          name="RequestStatus"
          rule="Blue while on its way, green when it arrived, danger with the reason when it failed."
        >
          <RequestStatus done={3} text="Lädt herunter · 42 %" />
          <RequestStatus done={5} text="Ist da" state="available" />
          <RequestStatus done={0} text="Abgelehnt: Gibt es nur auf Englisch." state="failed" />
        </Item>

        <Item
          name="Toast and Avatar"
          rule="One short sentence, announced. Avatars: the initial on one of four grounds."
        >
          <Toast text="Auf deine Liste gesetzt" icon="check" />
          <View style={styles.wrap}>
            {["Max", "Giulia", "Luca", "Nonna Ada"].map((n, i) => (
              <Avatar key={n} name={n} index={i} />
            ))}
            <Avatar name="Paolo" small index={4} />
          </View>
        </Item>

        <Item
          name="Navigation"
          rule="Top bar from 768, header and tab bar on phone, grouped sidebar in Admin; current has aria-current. The bar always floats; each page keeps clear of it in its own frame, unless it calls useBarOverHero() for a hero under the bar (the state belongs to the page, so a transition moves nothing)."
        >
          <View style={styles.box}>
            <TopBar
              width={Math.max(width, 1024)}
              home={{ label: "Catodi, Start", onPress: noop }}
              label="Mediathek"
              tabs={[tab("Start", "home", true), tab("Filme", "film"), tab("Serien", "tv"), tab("Listen", "list")]}
              end={<Avatar name="Max" onPress={noop} label="Max: Profil und Einstellungen" />}
            />
          </View>
          <View style={styles.box}>
            <PhoneHeader home={{ label: "Catodi, Start", onPress: noop }} end={<Avatar name="Max" />} />
            <TabBar
              label="Mediathek unten"
              items={[
                tab("Start", "home", true),
                tab("Filme", "film"),
                tab("Serien", "tv"),
                tab("Listen", "list"),
                tab("Suchen", "search"),
              ]}
            />
          </View>
          <View style={[styles.box, { height: 420, flexDirection: "row" }]}>
            <SideNav
              title="Verwaltung"
              back={{ label: "Zurück zur App", onPress: noop }}
              sections={[
                { title: "Haushalt", items: [tab("Personen", "user", true), tab("Geräte", "device")] },
                { title: "Mediathek", items: [{ ...tab("Zuordnen", "search"), badge: "3" }, tab("Zustand", "pulse")] },
              ]}
            />
          </View>
        </Item>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: color.ink0 },
  content: { padding: space[4], paddingVertical: space[8] },
  column: { width: "100%", maxWidth: 1400, alignSelf: "center", gap: space[12] },
  item: { gap: space[4] },
  rule: { gap: space[1], maxWidth: 720 },
  sample: { gap: space[4] },
  wrap: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space[4] },
  icon: { width: 72, alignItems: "center", gap: space[1] },
  stateRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space[4] },
  stateName: { width: 80 },
  stateCell: { minWidth: 140 },
  swatch: { width: 120, height: 56, borderRadius: 14, alignItems: "center", justifyContent: "center" },
  box: { borderRadius: 14, overflow: "hidden", borderWidth: 1, borderColor: color.line },
  glassStage: { padding: space[6], borderRadius: 14, overflow: "hidden" },
  glassChip: { padding: space[4], borderRadius: 24, gap: space[1], maxWidth: 260 },
  barStage: { height: 120 },
  backStage: { height: 96, backgroundColor: color.ink1 },
  backNote: { position: "absolute", right: space[4], bottom: space[3] },
  scrubStage: { maxWidth: 720, paddingHorizontal: space[4] },
  dialogArt: { width: "100%", aspectRatio: 16 / 9 },
  dialogBody: { padding: space[6], gap: space[3] },
  errorStage: { height: 520 },
});
