// The picture's touch catcher (phone, tablet, web on touch): a PanResponder that turns each touch into one gesture
// (src/gestures.ts `touchKind`) and hands it to the player screen. TV and the mouse keep their own presses.
import { useRef } from "react";
import { PanResponder, Platform, StyleSheet, useWindowDimensions, View } from "react-native";
import { CLOSE_SHARE, HOLD_MS, type Kind, spread, touchKind } from "./gestures.ts";

export type Level = "brightness" | "volume";
type Props = {
  /** A tap at x (px from the left). */
  onTap: (x: number) => void;
  /** A finger held still: true when the hold begins, false when it lifts. */
  onHold: (on: boolean) => void;
  /** A vertical drag on a side: its start, each move (dy px, h the screen's height) and its end. */
  onLevel: (kind: Level, dy: number, h: number, phase: "start" | "move" | "end") => void;
  /** A swipe down far enough in the middle. */
  onClose: () => void;
  /** Two fingers lifted: how far they spread (>1 out, <1 in). */
  onPinch: (scale: number) => void;
};

export function TouchPicture(p: Props) {
  const cb = useRef(p);
  cb.current = p;
  const dims = useWindowDimensions();
  const size = useRef(dims);
  size.current = dims;
  const g = useRef({ x0: 0, y0: 0, t0: 0, fingers: 1, s0: 0, scale: 1, kind: "pending" as Kind, timer: 0 as unknown });

  const responder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (e, s) => {
        const x = g.current;
        x.x0 = e.nativeEvent.pageX;
        x.y0 = e.nativeEvent.pageY;
        x.t0 = Date.now();
        x.fingers = s.numberActiveTouches;
        x.s0 = spread(e.nativeEvent.touches);
        x.scale = 1;
        x.kind = "pending";
        x.timer = setTimeout(() => {
          if (x.kind === "pending" && x.fingers === 1) {
            x.kind = "hold";
            cb.current.onHold(true);
          }
        }, HOLD_MS);
      },
      onPanResponderMove: (e, s) => {
        const x = g.current;
        const { width: w, height: h } = size.current;
        x.fingers = Math.max(x.fingers, s.numberActiveTouches);
        const now = spread(e.nativeEvent.touches);
        if (now) {
          if (!x.s0) x.s0 = now;
          x.scale = now / x.s0;
        }
        if (x.kind === "pending") {
          x.kind = touchKind({ dx: s.dx, dy: s.dy, ms: 0, fingers: x.fingers, x0: x.x0, y0: x.y0, w, h, up: false });
          if (x.kind === "brightness" || x.kind === "volume") cb.current.onLevel(x.kind, 0, h, "start");
        }
        if (x.kind === "brightness" || x.kind === "volume") cb.current.onLevel(x.kind, s.dy, h, "move");
      },
      onPanResponderRelease: (_e, s) => end(s.dy, true),
      onPanResponderTerminate: (_e, s) => end(s.dy, false),
    }),
  ).current;

  /** The finger lifted (`done`) or the system took the touch: the gesture ends once. */
  function end(dy: number, done: boolean) {
    const x = g.current;
    const { width: w, height: h } = size.current;
    clearTimeout(x.timer as number);
    const kind =
      x.kind === "pending"
        ? touchKind({ dx: 0, dy: 0, ms: Date.now() - x.t0, fingers: x.fingers, x0: x.x0, y0: x.y0, w, h, up: true })
        : x.kind;
    x.kind = "none";
    if (kind === "hold") cb.current.onHold(false);
    else if (kind === "brightness" || kind === "volume") cb.current.onLevel(kind, dy, h, "end");
    else if (!done) return;
    else if (kind === "tap") cb.current.onTap(x.x0);
    else if (kind === "close" && dy > h * CLOSE_SHARE) cb.current.onClose();
    else if (kind === "pinch") cb.current.onPinch(x.scale);
  }

  return <View {...responder.panHandlers} style={[StyleSheet.absoluteFill, Platform.OS === "web" && web]} />;
}

// The page must neither scroll, zoom nor select text under the fingers: the gestures are the player's.
const web = { touchAction: "none", userSelect: "none" } as object;
