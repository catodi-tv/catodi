// "Share with a guest" as the SharePhone sheet: the language (copy), how long the link works, play once only, then
// the link and its QR (core/share). The title page opens it (never on a kids profile).
import type { Schemas } from "@catodi/client";
import { Button, Check, Choice, color, Notice, Qr, type } from "@catodi/ui-core";
import { useState } from "react";
import { Text } from "react-native";
import { api, call } from "./api.ts";
import { useAction } from "./hooks.ts";
import { SHARE_DAYS } from "./household.ts";
import { t, when } from "./i18n.ts";
import { langName } from "./library.ts";
import { Sheet } from "./listparts.tsx";

type Copy = Schemas["Copy"];

export function ShareSheet({ copies, onClose }: { copies: Copy[]; onClose: () => void }) {
  const [copyId, setCopyId] = useState(copies[0]?.id ?? "");
  const [days, setDays] = useState<number>(7);
  const [single, setSingle] = useState(false);
  const [link, setLink] = useState<Schemas["ShareLink"] | null>(null);
  const act = useAction();
  const copy = copies.find((c) => c.id === copyId) ?? (copies[0] as Copy);
  const make = () =>
    act.run(async () => {
      setLink(
        await call(
          api().POST("/api/v1/share-links", {
            body: { itemId: copy.itemId, copyId: copy.id, days, singleUse: single },
          }),
        ),
      );
    });
  return (
    <Sheet title={t("shareTitle")} onClose={onClose}>
      <Text style={[type.body, { color: color.sand }]}>{t("shareIntro")}</Text>
      {copies.length > 1 ? (
        <Choice<string>
          label={t("shareCopy")}
          value={copy.id}
          onChange={setCopyId}
          options={copies.map((c) => ({
            value: c.id,
            label: [langName(c.audioLanguage ?? "und"), c.edition].filter(Boolean).join(" · "),
          }))}
        />
      ) : null}
      <Choice<number>
        label={t("shareDays")}
        value={days}
        onChange={setDays}
        options={SHARE_DAYS.map((d) => ({ value: d, label: d === 1 ? t("shareDayOne") : t("shareDaysN", { n: d }) }))}
      />
      <Check label={t("shareSingle")} detail={t("shareSingleHint")} checked={single} onChange={setSingle} />
      {link ? (
        <>
          <Notice text={t("shareMade", { date: when(link.expiresAt) })} />
          <Text selectable style={type.body} testID="share-link">
            {link.url}
          </Text>
          <Qr value={link.url} size={200} label={t("qrLabel")} />
        </>
      ) : (
        <Button label={t("shareMake")} icon="link" onPress={make} primary large disabled={act.busy} />
      )}
      <Notice text={act.error} danger />
    </Sheet>
  );
}
