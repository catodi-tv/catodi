// QR code drawn with plain Views (no SVG, no native module, no config plugin): one row of runs per module row.
import qrcode from "qrcode-generator";
import { useMemo } from "react";
import { View } from "react-native";
import { color } from "./palette.ts";

const QUIET = 4; // modules of light border scanners need

/** Dark modules on cream paper: scanners read an inverted code badly. `size` is the outer width in px. */
export function Qr({ value, size, label }: { value: string; size: number; label: string }) {
  const rows = useMemo(() => {
    const qr = qrcode(0, "M");
    qr.addData(value);
    qr.make();
    const n = qr.getModuleCount();
    return Array.from({ length: n }, (_, r) => {
      const runs: { dark: boolean; len: number }[] = [];
      for (let c = 0; c < n; c++) {
        const dark = qr.isDark(r, c);
        const last = runs.at(-1);
        if (last?.dark === dark) last.len++;
        else runs.push({ dark, len: 1 });
      }
      return runs;
    });
  }, [value]);
  const cell = Math.max(2, Math.floor(size / (rows.length + 2 * QUIET)));

  return (
    <View
      role="img"
      aria-label={label}
      style={{ padding: cell * QUIET, backgroundColor: color.cream, alignSelf: "center" }}
    >
      {rows.map((runs, r) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: rows are fixed for one value
        <View key={r} style={{ flexDirection: "row", height: cell }}>
          {runs.map((run, i) => (
            <View
              // biome-ignore lint/suspicious/noArrayIndexKey: runs are fixed for one value
              key={i}
              style={{ width: run.len * cell, backgroundColor: run.dark ? color.ink0 : color.cream }}
            />
          ))}
        </View>
      ))}
    </View>
  );
}
