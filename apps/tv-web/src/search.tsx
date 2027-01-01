// The TV search view (board TvSearch): the keyboard on the left, the hits on the right, both walked by the D-pad
// (ui-tv spatial focus). Hits come after typing settles; a hardware keyboard types too. Hits outside the chips are
// one button away, as in the app. People who match come in the same answer, one row above the titles; OK opens the
// person page, and Back lands on that person again. ES2019 only.
import type { Key } from "@catodi/i18n";
import { focus } from "@catodi/ui-tv";
import type { ComponentChildren } from "preact";
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { type ApiError, call, errorKey, type S } from "./api.ts";
import { putBack, SavedPlace } from "./place.ts";
import { art } from "./screens.ts";
import { KEYS, keyOf, searchPath, searchView, typed } from "./search.ts";
import { initials } from "./title.ts";
import "./search.css";

type T = (key: Key, vars?: Record<string, string | number>) => string;

/** How long typing settles before a search goes out (each key press would otherwise send one). */
const SETTLE_MS = 200;

export function Search(props: {
  t: T;
  base: string;
  token: string;
  /** The selected chips ("de,it"); absent: every language. */
  lang?: string;
  card: (c: S["Card"], i: number) => ComponentChildren;
  /** Opens a person's page (TvPerson). */
  person: (pe: string) => void;
  /** The text typed before a title was opened, and where it goes when it changes. */
  initial?: string;
  remember: (q: string) => void;
  /** The card focused before a title was opened: focus goes back to it once the hits are there. */
  landKey?: string;
}) {
  const { t } = props;
  const [text, setText] = useState(props.initial || "");
  const [everywhere, setEverywhere] = useState(false);
  const [got, setGot] = useState<{ q: string; body?: S["SearchResult"]; failed?: ApiError }>({ q: "" });
  const [tries, setTries] = useState(0);
  const first = useRef<HTMLButtonElement>(null);
  const press = (key: string) => {
    setText((x) => typed(x, key));
    setEverywhere(false);
  };

  // Back from a title: focus waits for the hits (below) and lands on the card again.
  const landed = useRef(!(props.landKey && props.initial));
  const saved = useContext(SavedPlace);
  // A layout effect: Preact runs a passive effect's cleanup only after the next paint, and a key in that frame would
  // still reach the old handler (panel.tsx).
  useLayoutEffect(() => {
    if (landed.current && first.current) focus(first.current);
    const onKey = (e: KeyboardEvent) => {
      const k = keyOf(e);
      if (!k) return;
      e.preventDefault();
      press(k);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const q = text.trim();
  useEffect(() => props.remember(text), [text]);
  useEffect(() => {
    if (!q) return;
    let live = true;
    const id = setTimeout(() => {
      call<S["SearchResult"]>(props.base, searchPath(q, everywhere ? undefined : props.lang), {
        token: props.token,
      }).then(
        (body) => live && setGot({ q, body }),
        (failed: ApiError) => live && setGot({ q, failed }),
      );
    }, SETTLE_MS);
    return () => {
      live = false;
      clearTimeout(id);
    };
  }, [q, everywhere, tries]);

  // Suggestions as you type: the hits of the last answer stay while the next letter's are on their way (no blank flash).
  const r = q && got.q ? got : undefined;
  const body = r ? r.body : undefined;
  const view = body ? searchView(body) : undefined;
  const hits = view ? view.titles : [];
  const people = view ? view.people : [];
  const other = body ? body.otherLanguages : undefined;
  useEffect(() => {
    if (landed.current || !r) return;
    landed.current = true;
    const el = document.querySelector(`[data-key="${props.landKey}"]`) as HTMLElement | null;
    if (el) putBack(saved);
    const to = el || first.current;
    if (to) focus(to);
  });
  return (
    <div class="tvsearch" data-typing>
      <section class="kbside" data-focus-side>
        <h2>{t("navSearch")}</h2>
        <div class="typed" role="status" aria-live="polite">
          <span>{text}</span>
          <i class="caret" />
        </div>
        {/* biome-ignore lint/a11y/useSemanticElements: a fieldset cannot be a grid before Chromium 86 (the C1 runs 79) */}
        <div class="kb" role="group" aria-label={t("tvKeyboard")} data-focus-group>
          {KEYS.map((k, i) => (
            <button
              type="button"
              key={k}
              data-focusable
              data-key={`key/${k}`}
              ref={i === 0 ? first : undefined}
              onClick={() => press(k)}
            >
              {k}
            </button>
          ))}
        </div>
        <div class="kbrow" data-focus-group>
          <button type="button" data-focusable class="grow" onClick={() => press("space")}>
            {t("tvSpace")}
          </button>
          <button type="button" data-focusable data-repeat onClick={() => press("delete")}>
            {t("tvDelete")}
          </button>
        </div>
      </section>
      <section class="hits" data-focus-side>
        {!q && (
          <div class="empty">
            <h2>{t("searchHint")}</h2>
            <p class="meta">{t("searchHintBody")}</p>
          </div>
        )}
        {r && !body && r.failed && (
          <div class="tvstate" role="alert">
            <p>{t(errorKey(r.failed))}</p>
            <button type="button" data-focusable onClick={() => setTries(tries + 1)}>
              {t("retry")}
            </button>
          </div>
        )}
        {body && (
          <div class="hitshead">
            <h2>{t("tvSearchFor", { q: r ? r.q : q })}</h2>
            {hits.length > 0 && <span class="meta">{t("searchCount", { n: hits.length })}</span>}
          </div>
        )}
        {view && view.none && <p>{t("searchNone", { q: r ? r.q : q })}</p>}
        {people.length > 0 && (
          <section class="people">
            <h3>{t("searchPeople")}</h3>
            <div class="cards" data-focus-group>
              <div class="track">
                {people.map((p) => (
                  <button
                    type="button"
                    key={p.id}
                    class="cast"
                    data-focusable
                    data-key={`searchperson/${p.id}`}
                    onClick={() => props.person(p.id)}
                    aria-label={p.name}
                  >
                    <span class="ph">
                      {p.photo ? (
                        <img src={art(props.base, p.photo)} alt="" width={128} height={128} decoding="async" />
                      ) : (
                        initials(p.name)
                      )}
                    </span>
                    <span class="nm">{p.name}</span>
                    <span class="rl">{t("collectionTitles", { n: p.titles })}</span>
                  </button>
                ))}
              </div>
            </div>
          </section>
        )}
        <div class="grid" data-focus-group>
          {hits.map((c, i) => props.card(c, i))}
        </div>
        {other && other.count > 0 && !everywhere && (
          <button type="button" data-focusable onClick={() => setEverywhere(true)}>
            {t("searchOther", { n: other.count, langs: other.langs.map((l) => l.toUpperCase()).join(", ") })}
          </button>
        )}
      </section>
    </div>
  );
}
