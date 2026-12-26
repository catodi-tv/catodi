// The Quality choice before the picture (owner, 6 Dec; 7 Dec): beside Play on the title page. It shows the device's
// kept Quality (`qualityPref`, W12.0) until a pick, and a pick is for the playback Play starts only (`quality` route
// parameter), never kept. The player's loading badge offers the same rows (`qualityName`).
import { capBadge, qualityChoices } from "@catodi/lang/streams";
import {
  Button,
  color,
  Focusable,
  Icon,
  type MenuAt,
  MenuPopover,
  type PressState,
  radius,
  size,
  space,
  stateFill,
  type,
} from "@catodi/ui-core";
import { useFocusEffect } from "expo-router";
import { type ComponentRef, useCallback, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { device } from "./device";
import { t } from "./i18n";
import { qualityPref } from "./player";

/** A row's name: "Auto", "Original (FHD)" for a file that plays untouched, else its badge ("4K", "HD"). */
export function qualityName(choices: ReturnType<typeof qualityChoices>, c: number | null) {
  if (c === null) return t("playerQualityAuto");
  const x = choices.find((y) => y.cap === c);
  const badge = x ? x.badge : capBadge(c);
  return x?.original ? t("playerQualityOriginal", { quality: t(`playerRes${badge}`) }) : t(`playerRes${badge}`);
}

/** The player's `quality` route parameter: a height or "auto"; none without a pick. */
export const qualityParam = (cap: number | null | undefined): { quality?: string } =>
  cap === undefined ? {} : { quality: cap === null ? "auto" : String(cap) };

/** The route parameter back: undefined (no pick: the kept choice), null (Auto) or a height. */
export function parseQuality(param: string | undefined): number | null | undefined {
  if (param === "auto") return null;
  const n = Number(param);
  return param && n > 0 ? n : undefined;
}

export function QualityPick({
  width = null,
  height = null,
  ceiling = null,
  large = false,
  quiet = false,
  cap: picked,
  onPick,
}: {
  /** The file's picture, when known: the menu offers its own class (named plainly: not played yet) and the lower ones. */
  width?: number | null;
  height?: number | null;
  /** The device's decode ceiling (`decodeCeiling`): no class above it. */
  ceiling?: number | null;
  large?: boolean;
  /** Phone: words and a chevron, no button of its own beside Play. */
  quiet?: boolean;
  /** This page's pick; undefined shows the kept choice. */
  cap: number | null | undefined;
  onPick: (cap: number | null) => void;
}) {
  const [kept, setKept] = useState<number | null>(null);
  const [at, setAt] = useState<MenuAt | null>(null);
  const box = useRef<ComponentRef<typeof View>>(null);
  // Read again whenever the page shows: a Quality picked in the player since is the kept choice now (ATV-13).
  useFocusEffect(
    useCallback(() => {
      void qualityPref(device.kv).get().then(setKept);
    }, []),
  );
  const cap = picked === undefined ? kept : picked;
  const choices = qualityChoices(width, height, { ceiling });
  const label = t("playerQualityIs", { quality: qualityName(choices, cap) });
  const open = () =>
    box.current?.measureInWindow((x, y, w, h) => setAt({ x: x + w, y: y + h + space[1], up: y, from: "button" }));
  return (
    <View ref={box}>
      {quiet ? (
        <Focusable
          accessibilityRole="button"
          aria-label={label}
          onPress={open}
          style={(s: PressState) => [styles.quiet, { backgroundColor: stateFill("transparent", color.cream, s) }]}
        >
          <Text style={[type.caption, { color: color.sand }]}>{label}</Text>
          <Icon name="down" size={14} tint={color.sand} />
        </Focusable>
      ) : (
        <Button label={label} variant="glass" large={large} onPress={open} />
      )}
      <MenuPopover
        label={t("playerQuality")}
        at={at}
        onClose={() => setAt(null)}
        sections={[
          {
            items: [null, ...choices.map((c) => c.cap)].map((c) => ({
              label: qualityName(choices, c),
              selected: c === cap,
              onPress: () => onPick(c),
            })),
          },
        ]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  // The words line up with the page's edges; the press ground reaches past them.
  quiet: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[1],
    minHeight: size.touch,
    paddingHorizontal: space[2],
    marginHorizontal: -space[2],
    borderRadius: radius.md,
  },
});
