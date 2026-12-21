// "Catodi verlassen?" (board TvLeave): a whole screen with the cat, "Bleiben" focused first; Back stays too.
import type { Key } from "@catodi/i18n";
import { focus } from "@catodi/ui-tv";
import { useEffect, useRef } from "preact/hooks";
import { Logo } from "./icons.tsx";

type T = (key: Key, vars?: Record<string, string | number>) => string;

/** Leaves the app: Tizen's own call, else window.close (webOS closes the app with disableBackHistoryAPI). */
export function leaveApp() {
  const tizen = (window as unknown as { tizen?: { application: { getCurrentApplication(): { exit(): void } } } }).tizen;
  if (tizen) tizen.application.getCurrentApplication().exit();
  else window.close();
}

export function Leave({ t, stay }: { t: T; stay: () => void }) {
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (first.current) focus(first.current);
  }, []);
  return (
    <div role="dialog" aria-labelledby="exit-ask" class="exit">
      <Logo width={120} height={150} />
      <h1 id="exit-ask">{t("tvExitAsk")}</h1>
      <div class="actions">
        <button type="button" ref={first} data-focusable data-primary onClick={stay}>
          {t("tvStay")}
        </button>
        <button type="button" data-focusable onClick={leaveApp}>
          {t("tvExit")}
        </button>
      </div>
      <p>{t("tvBackStays")}</p>
    </div>
  );
}
