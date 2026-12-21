// The Quality choice before the picture (owner, 6 Dec; 7 Dec): beside Play on the title page and as the loading bar's
// badge. It shows the TV's kept Quality (`tvQuality`) until a pick, and a pick is for that one playback only, never
// kept (the player's `playbackQuality`). ES2019 only.
import type { Key } from "@catodi/i18n";
import { capBadge, decodeCeiling, qualityChoices } from "@catodi/lang/streams";
import { useState } from "preact/hooks";
import { Panel, PanelRow } from "./panel.tsx";
import { tvOffsets, tvQuality } from "./play.ts";
import { browserProbe, deviceProfile } from "./profile.ts";

// localStorage can throw (private mode, quota): the choice is then simply not kept.
const kv = {
  get: (k: string) => {
    try {
      return localStorage.getItem(k) || undefined;
    } catch {
      return undefined;
    }
  },
  set: (k: string, v: string) => {
    try {
      localStorage.setItem(k, v);
    } catch {}
  },
};
export const offsets = tvOffsets(kv);
export const quality = tvQuality(kv);
// What this TV decodes does not change while the app runs: probed once, at the first Quality menu.
let ceilingMemo: number | null | undefined;
const ceiling = () => {
  if (ceilingMemo === undefined) ceilingMemo = decodeCeiling(deviceProfile(browserProbe()).video);
  return ceilingMemo;
};

type T = (key: Key, vars?: Record<string, string | number>) => string;

export function QualityButton(props: {
  t: T;
  /** The file's picture, when known: its own class (Original only when it plays untouched) and the lower ones. */
  width?: number | null;
  height?: number | null;
  /** The session plays the file untouched (`quality.original`); unknown before a session. */
  original?: boolean;
  /** The pick; undefined shows the kept choice. */
  cap: number | null | undefined;
  onPick: (cap: number | null) => void;
  /** The player's loading bar: the badge ("FHD", "Auto") where the playing bar has it, focused first. */
  bar?: boolean;
}) {
  const { t } = props;
  const [open, setOpen] = useState(false);
  const cap = props.cap === undefined ? quality.get() : props.cap;
  const choices = qualityChoices(props.width || null, props.height || null, {
    original: props.original,
    ceiling: ceiling(),
  });
  const name = (c: number | null) => {
    if (c === null) return t("playerQualityAuto");
    const x = choices.filter((y) => y.cap === c)[0];
    const badge = x ? x.badge : capBadge(c);
    return x && x.original ? t("playerQualityOriginal", { quality: t(`playerRes${badge}`) }) : t(`playerRes${badge}`);
  };
  const short = cap === null ? t("playerQualityAuto") : t(`playerRes${capBadge(cap)}`);
  const pick = (c: number | null) => {
    setOpen(false);
    if (c !== cap) props.onPick(c);
  };
  return (
    <>
      {props.bar ? (
        <button
          type="button"
          data-focusable
          data-primary
          data-key="quality"
          aria-label={t("playerQualityIs", { quality: short })}
          onClick={() => setOpen(true)}
        >
          <span class="res">{short}</span>
        </button>
      ) : (
        <button type="button" data-focusable data-key="prequality" onClick={() => setOpen(true)}>
          {t("playerQualityIs", { quality: name(cap) })}
        </button>
      )}
      {open && (
        <Panel label={t("playerQuality")} close={() => setOpen(false)}>
          {[null as number | null].concat(choices.map((c) => c.cap)).map((c) => (
            <PanelRow
              key={`q${c}`}
              dataKey={`prequality/${c === null ? "auto" : c}`}
              name={name(c)}
              on={c === cap}
              primary={c === cap}
              onClick={() => pick(c)}
            />
          ))}
        </Panel>
      )}
    </>
  );
}
