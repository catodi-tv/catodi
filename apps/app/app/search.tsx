// Search (boards SearchDesk, SearchPhone): one pill box over every title in every language and the overviews
// (video.search), within the chips; hits in other languages are offered as one button. Before typing it says what
// works; under the library's hits come the titles it lacks, to request; nothing found is the cat's empty state. Cards carry the card menu; Back from a title finds the hits, the
// scroll position and the card again (src/place-ui.ts).
import {
  Button,
  CastCard,
  Chip,
  Chips,
  color,
  Empty,
  font,
  Icon,
  isTV,
  isWeb,
  maxContent,
  Page,
  radius,
  size,
  space,
  type,
  useMountFocus,
} from "@catodi/ui-core";
import { type Href, router, useIsFocused, useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";
import { StyleSheet, Text, TextInput, TVFocusGuideView, useWindowDimensions, View } from "react-native";
import { serverBase } from "../src/api";
import { useTitleMenu } from "../src/cardmenu";
import { CardGrid, ChipBar } from "../src/cards";
import { searchNothing } from "../src/discover";
import { RequestableRow, useRequestable } from "../src/discover-ui";
import { t } from "../src/i18n";
import { artUrl, chipStore, langName, useChipParam } from "../src/library";
import { usePlace } from "../src/place-ui";
import { SEARCH_MAX, useSearch, useSuggestions } from "../src/screens";
import { Failed } from "../src/ui";

export default function Search() {
  // The search is in the URL (?q=), so a reload or Back to these hits on the web keeps it, as in Catodi Music.
  const params = useLocalSearchParams<{ q?: string }>();
  const [text, setText] = useState(params.q ?? "");
  const [q, setQ] = useState(text.trim());
  const [everywhere, setEverywhere] = useState(false);
  // TV: the D-pad's focus on the field shows as a ring (the web draws its own, public/index.html).
  const [ring, setRing] = useState(false);
  const phone = useWindowDimensions().width < 768;
  // Not on a TV: the field would open the TV keyboard over the page at once; selecting the field opens it.
  const field = useMountFocus(!isTV);
  // A field still focused under the next page made its ScrollView spend the first tap on blurring it: Play on a
  // title opened from here (or from a link while Search stayed open) did nothing the first time (AND-4).
  const focused = useIsFocused();
  useEffect(() => {
    if (!focused) field.current?.blur();
  }, [focused, field]);
  // Typing settles for a moment before a search goes out.
  useEffect(() => {
    const id = setTimeout(() => {
      setQ(text.trim());
      setEverywhere(false);
    }, 250);
    return () => clearTimeout(id);
  }, [text]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new search writes the URL
  useEffect(() => {
    if ((params.q ?? "") !== q) router.setParams({ q: q || undefined });
  }, [q]);
  // The chips come with the empty screen's own answer (suggestions); search sends them explicitly, since no lang
  // there means all.
  const picked = useChipParam();
  const suggestions = useSuggestions(picked);
  const chips = suggestions.data?.chips;
  const chipLang =
    picked ?? (chips && chips.selected.length < chips.langs.length ? chips.selected.join(",") : undefined);
  const search = useSearch(q, everywhere, chipLang);
  // The empty screen paints once, with its suggestions: the hint never moves down when they arrive.
  const empty = !q && (!!suggestions.data || !!suggestions.error);
  const r = q ? search.data : undefined;
  const other = r?.otherLanguages;
  const requestable = useRequestable(q);
  const toRequest = !!requestable && (requestable.loading || requestable.items.length > 0);
  // Two rows of hits first while titles to request follow them, so those are never far down; the text it was opened for.
  const [unfolded, setUnfolded] = useState("");
  const { menu, sheet } = useTitleMenu();
  const place = usePlace(!!r);
  // Enter opens the first hit once the hits for this very text are in; before that it searches right away.
  const submit = () => {
    const now = text.trim();
    const first = now === q ? r?.items[0] : undefined;
    if (first) router.push({ pathname: "/title/[ti]", params: { ti: first.id } });
    else setQ(now);
  };

  return (
    <Page title={t("navSearch")} maxWidth={maxContent}>
      {/* The field is the pill, so the keyboard focus ring (public/index.html) follows its shape; icon and clear sit on it. */}
      {/* TV: a focus guide, so Down from the bar's search lands on the field, not on a chip under it (ATV-19). */}
      <SearchBox autoFocus={isTV} style={styles.box}>
        <TextInput
          value={text}
          onChangeText={setText}
          aria-label={t("searchLabel")}
          accessibilityLabel={t("searchLabel")}
          placeholder={t("searchLabel")}
          placeholderTextColor={color.sand}
          inputMode="search"
          ref={field}
          autoCorrect={false}
          onSubmitEditing={submit}
          {...(isTV && !isWeb ? { onFocus: () => setRing(true), onBlur: () => setRing(false) } : {})}
          style={[styles.input, !phone && styles.inputDesk]}
        />
        {/* Over the field, not on it: a style change on a focused input made Android TV drop its padding (ATV-2). */}
        {ring ? <View style={styles.ring} pointerEvents="none" /> : null}
        <View style={[styles.icon, !phone && { left: space[6] }]} pointerEvents="none">
          <Icon name="search" size={phone ? 20 : 24} tint={color.sand} />
        </View>
        {text ? (
          <View style={styles.clear}>
            <Button label={t("searchClear")} icon="close" iconOnly variant="ghost" onPress={() => setText("")} />
          </View>
        ) : null}
      </SearchBox>
      <View style={styles.bar}>
        {chips ? <ChipBar chips={chips} onChange={chipStore.set} /> : null}
        {r && r.items.length > 0 ? (
          <Text style={type.meta}>
            {t("searchCount", { n: r.items.length < SEARCH_MAX ? r.items.length : `${SEARCH_MAX}+` })}
          </Text>
        ) : null}
      </View>
      <View ref={place} style={styles.results}>
        <Failed of={search} />
        {empty && suggestions.data?.popular.length ? (
          <View style={styles.suggest}>
            <Text role="heading" aria-level={2} style={[type.overline, { color: color.sand }]}>
              {t("searchSuggest")}
            </Text>
            <Chips label={t("searchSuggest")}>
              {suggestions.data.popular.map((name) => (
                <Chip key={name} label={name} onPress={() => setText(name)} />
              ))}
            </Chips>
          </View>
        ) : null}
        {empty ? (
          <View style={styles.hint}>
            <Icon name="search" size={48} tint={color.dust} />
            <Text role="heading" aria-level={2} style={[type.t2, styles.center]}>
              {t("searchHint")}
            </Text>
            <Text style={[type.body, styles.center, { color: color.sand }]}>{t("searchHintBody")}</Text>
          </View>
        ) : null}
        {r && searchNothing(r) && !toRequest ? (
          <Empty title={t("searchNone", { q })} body={t("searchNoneBody")} />
        ) : null}
        {q && r?.people.length ? (
          <View style={styles.people} role="group" aria-label={t("searchPeople")}>
            {r.people.map((p) => (
              <CastCard
                key={p.id}
                name={p.name}
                character={t("searchPersonTitles", { n: p.titles })}
                photo={p.photo ? artUrl(p.photo.url, serverBase()) : null}
                href={`/person/${p.id}`}
                onPress={() => router.push(`/person/${p.id}` as Href)}
              />
            ))}
          </View>
        ) : null}
        {q && (r ? r.items.length > 0 : !search.error) ? (
          <CardGrid
            cards={r?.items ?? []}
            menu={menu}
            skeletons={r ? 0 : 7}
            unfold={toRequest && unfolded !== q ? () => setUnfolded(q) : undefined}
          />
        ) : null}
        {other && other.count > 0 && !everywhere ? (
          <View style={styles.start}>
            <Button
              label={t("searchOther", { n: other.count, langs: other.langs.map(langName).join(", ") })}
              icon="search"
              variant="outline"
              onPress={() => setEverywhere(true)}
            />
          </View>
        ) : null}
        {r && requestable ? <RequestableRow found={requestable} /> : null}
      </View>
      {sheet}
    </Page>
  );
}

const SearchBox = (isTV && !isWeb ? TVFocusGuideView : View) as typeof TVFocusGuideView;

const styles = StyleSheet.create({
  box: { justifyContent: "center" },
  results: { gap: space[6] },
  suggest: { gap: space[3] },
  people: { flexDirection: "row", flexWrap: "wrap", gap: space[5] },
  input: {
    minHeight: isTV ? 72 : 48,
    paddingLeft: 44,
    paddingRight: 52,
    borderRadius: radius.pill,
    backgroundColor: color.ink3,
    boxShadow: `inset 0 0 0 1.5px ${color.line}`,
    color: color.cream,
    fontFamily: font(400),
    fontSize: isTV ? 26 : 15,
  },
  inputDesk: { minHeight: isTV ? size.tvButton : 60, paddingLeft: isTV ? 72 : 62, fontSize: isTV ? 26 : 20 },
  ring: {
    position: "absolute",
    inset: 0,
    borderRadius: radius.pill,
    boxShadow: `inset 0 0 0 ${isTV ? 4 : 2}px ${color.amber}`,
  },
  icon: { position: "absolute", left: space[4] },
  clear: { position: "absolute", right: space[1] },
  bar: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: space[4] },
  hint: { alignItems: "center", gap: space[3], paddingTop: space[16], paddingHorizontal: space[8] },
  center: { textAlign: "center", maxWidth: 480 },
  start: { alignSelf: "flex-start", maxWidth: "100%" },
});
