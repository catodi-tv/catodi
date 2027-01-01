// The letters beside a long list sorted by name: a column of links next to it (desktop), or a slim rail at the screen's
// edge under one finger (phones), where a tap or a drag goes to the letter at once and a bubble shows which one the
// finger covers. To a screen reader and the keyboard the rail is one slider: up and down go letter by letter.
import { useState } from "react";
import { type GestureResponderEvent, StyleSheet, Text, View, type ViewStyle } from "react-native";
import { color, stateFill } from "./palette.ts";
import { Focusable, type PressState } from "./parts.tsx";
import { LETTERS, letterAt, letterStart } from "./rules.ts";
import { isWeb, radius, space, type } from "./tokens.ts";

type Letters = {
  label: string;
  /** Where each letter that has entries starts. */
  letters: Record<string, number>;
  onJump: (index: number) => void;
};

/** What the column takes of the list's width, its gap included. */
export const LETTER_COLUMN = 24 + space[3];

export const LetterColumn = ({ label, letters, onJump }: Letters) => (
  <View role="navigation" aria-label={label} style={[styles.column, isWeb && STICKY]}>
    {LETTERS.map((l) => {
      const to = letterStart(l, letters);
      return (
        <Focusable
          key={l}
          accessibilityRole="link"
          aria-label={l}
          onPress={() => (to === null ? undefined : onJump(to))}
          style={(s: PressState) => [styles.link, { backgroundColor: stateFill("transparent", color.cream, s) }]}
        >
          <Text style={[type.caption, { color: l in letters ? color.sand : color.dust, fontWeight: "700" }]}>{l}</Text>
        </Focusable>
      );
    })}
  </View>
);

/** The smallest a letter gets on the rail; with less room every second one (or third) is drawn, the finger finds all. */
const LINE = 12;
const RAIL = 24;
const BUBBLE = 56;

/** `shown`: once the list's start has reached the top, so the page's own head stays free. */
export function LetterRail({ label, letters, onJump, shown }: Letters & { shown: boolean }) {
  const [height, setHeight] = useState(0);
  const [at, setAt] = useState<string>(LETTERS[0]);
  const [finger, setFinger] = useState<number | null>(null);
  const to = (letter: string) => {
    if (letter === at && finger !== null) return;
    setAt(letter);
    const index = letterStart(letter, letters);
    if (index !== null) onJump(index);
  };
  const drag = (e: GestureResponderEvent) => {
    const y = Math.max(0, Math.min(height, e.nativeEvent.locationY));
    setFinger(y);
    to(letterAt(y, height));
  };
  const index = (LETTERS as readonly string[]).indexOf(at);
  const by = (n: number) => {
    const next = LETTERS[index + n];
    if (next) to(next);
  };
  const every = Math.max(1, Math.ceil((LINE * LETTERS.length) / Math.max(height, 1)));
  return (
    <View pointerEvents={shown ? "box-none" : "none"} aria-hidden={!shown} style={[styles.rail, !shown && styles.gone]}>
      <View
        role="slider"
        accessible
        aria-label={label}
        aria-valuetext={at}
        aria-valuemin={0}
        aria-valuemax={LETTERS.length - 1}
        aria-valuenow={index}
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
        style={[styles.letters, isWeb && DRAG]}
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
              <Text allowFontScaling={false} style={[styles.text, { color: l in letters ? color.cream : color.dust }]}>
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

const STICKY = { position: "sticky", top: space[4] } as unknown as ViewStyle;
/** The browser neither scrolls the page nor marks text under the finger. */
const DRAG = { touchAction: "none", userSelect: "none", cursor: "pointer" } as unknown as ViewStyle;

const styles = StyleSheet.create({
  column: { width: 24, alignItems: "center", alignSelf: "flex-start" },
  link: { width: 24, minHeight: 20, alignItems: "center", justifyContent: "center", borderRadius: radius.xs },
  rail: { position: "absolute", top: space[2], bottom: space[2], right: 0, width: RAIL },
  gone: { opacity: 0 },
  letters: { flex: 1 },
  letter: { flex: 1, alignItems: "center", justifyContent: "center", minHeight: 0 },
  text: { fontSize: 11, lineHeight: LINE, fontWeight: "700" },
  bubble: {
    position: "absolute",
    top: 0,
    right: RAIL + space[3],
    width: BUBBLE,
    height: BUBBLE,
    borderRadius: BUBBLE / 2,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: color.amber,
  },
});
