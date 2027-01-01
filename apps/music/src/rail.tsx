// The letters beside a long list on a phone (the desktop's rail is in library.tsx): slim, at the screen's edge, under
// one finger. A tap or a drag goes to the letter at once, its bubble shows which one the finger covers. It comes once
// the list's start has reached the top, so the page's own head stays free. For a screen reader and the keyboard it is
// one slider: up and down go letter by letter.
import { color, type } from "@catodi/ui-core";
import { useState } from "react";
import { type GestureResponderEvent, StyleSheet, Text, View } from "react-native";
import { isWeb } from "./api.ts";
import { LETTERS, letterAt } from "./az.ts";
import { t } from "./i18n.ts";

const WIDTH = 24;
const BUBBLE = 56;
/** The smallest a letter gets; with less room every second one (or third) is drawn, the finger still finds all. */
const LINE = 12;

export function LetterRail({
  letters,
  shown,
  onLetter,
}: {
  /** The letters that have entries. */
  letters: Record<string, number>;
  shown: boolean;
  onLetter: (letter: string) => void;
}) {
  const [height, setHeight] = useState(0);
  const [at, setAt] = useState<string>(LETTERS[0]);
  const [finger, setFinger] = useState<number | null>(null);
  const to = (letter: string) => {
    if (letter === at && finger !== null) return;
    setAt(letter);
    onLetter(letter);
  };
  const drag = (e: GestureResponderEvent) => {
    const y = Math.max(0, Math.min(height, e.nativeEvent.locationY));
    setFinger(y);
    to(letterAt(y, height));
  };
  const by = (n: number) => {
    const next = LETTERS[LETTERS.indexOf(at as (typeof LETTERS)[number]) + n];
    if (next) to(next);
  };
  const every = Math.max(1, Math.ceil((LINE * LETTERS.length) / Math.max(height, 1)));
  return (
    <View
      pointerEvents={shown ? "box-none" : "none"}
      aria-hidden={!shown}
      style={[styles.rail, { opacity: shown ? 1 : 0 }]}
    >
      <View
        role="slider"
        accessible
        aria-label={t("musicAZ")}
        aria-valuetext={at}
        aria-valuemin={0}
        aria-valuemax={LETTERS.length - 1}
        aria-valuenow={LETTERS.indexOf(at as (typeof LETTERS)[number])}
        accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
        onAccessibilityAction={(e) => by(e.nativeEvent.actionName === "increment" ? 1 : -1)}
        onLayout={(e) => setHeight(e.nativeEvent.layout.height)}
        onStartShouldSetResponder={() => true}
        onMoveShouldSetResponder={() => true}
        onResponderTerminationRequest={() => false}
        onResponderGrant={drag}
        onResponderMove={drag}
        onResponderRelease={() => setFinger(null)}
        onResponderTerminate={() => setFinger(null)}
        style={[styles.letters, isWeb && WEB_DRAG]}
        {...((isWeb
          ? {
              tabIndex: shown ? 0 : -1,
              onKeyDown: (e: { key: string; preventDefault(): void }) => {
                const n = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
                if (!n) return;
                e.preventDefault();
                by(n);
              },
            }
          : {}) as object)}
      >
        {LETTERS.map((l, i) => (
          <View key={l} pointerEvents="none" style={styles.letter}>
            {i % every === 0 ? (
              <Text
                allowFontScaling={false}
                style={[type.caption, styles.text, { color: l in letters ? color.sand : color.dust }]}
              >
                {l}
              </Text>
            ) : null}
          </View>
        ))}
      </View>
      {finger === null ? null : (
        <View
          pointerEvents="none"
          style={[
            styles.bubble,
            { transform: [{ translateY: Math.max(0, Math.min(height - BUBBLE, finger - BUBBLE / 2)) }] },
          ]}
        >
          <Text allowFontScaling={false} style={[type.t2, { color: color.onAmber }]}>
            {at}
          </Text>
        </View>
      )}
    </View>
  );
}

/** The browser neither scrolls the page nor marks text under the finger. */
const WEB_DRAG = { touchAction: "none", userSelect: "none", cursor: "pointer" } as object;

const styles = StyleSheet.create({
  rail: { position: "absolute", top: 8, bottom: 8, right: 0, width: WIDTH },
  letters: { flex: 1 },
  letter: { flex: 1, alignItems: "center", justifyContent: "center", minHeight: 0 },
  text: { fontSize: 11, lineHeight: LINE, fontWeight: "700" },
  bubble: {
    position: "absolute",
    top: 0,
    right: WIDTH + 12,
    width: BUBBLE,
    height: BUBBLE,
    borderRadius: BUBBLE / 2,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: color.amber,
  },
});
