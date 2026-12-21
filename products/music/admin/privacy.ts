// GET /privacy: the public privacy policy the store listings link to. Static text, no data: it never reads a cookie,
// a token or an identity header, so it answers the same to everyone.
import { type Lang, languages, pickLanguage } from "@catodi/i18n";
import { esc, htmlPage } from "@catodi/kernel";
import { texts } from "./privacy-texts.ts";

const NAMES: Record<Lang, string> = { en: "English", de: "Deutsch", it: "Italiano", fr: "Français", es: "Español" };

// In the shared server-page shell (core/kernel page.ts): the apps' tokens, Cinema or Paper with the system.
export function renderPrivacy(lang: Lang): string {
  const t = texts[lang];
  const nav = languages
    .map(
      (l) =>
        `<a href="/privacy?lang=${l}" hreflang="${l}" lang="${l}"${l === lang ? ' aria-current="page"' : ""}>${NAMES[l]}</a>`,
    )
    .join("");
  const body = t.sections.map(([h, p]) => `<h2>${esc(h)}</h2><p>${esc(p)}</p>`).join("");
  return htmlPage({
    lang,
    title: t.title,
    product: "Catodi Music",
    card: false,
    body: `<nav aria-label="${esc(t.languages)}">${nav}</nav><h1>${esc(t.title)}</h1><p>${esc(t.intro)}</p>${body}`,
  });
}

/** `?lang=` first, then Accept-Language (best first, q-weights ignored), then English. */
export function privacyResponse(req: Request): Response {
  const q = new URL(req.url).searchParams.get("lang") ?? "";
  const accept = (req.headers.get("accept-language") ?? "").split(",").map((p) => p.split(";")[0]?.trim() ?? "");
  const lang = pickLanguage((languages as string[]).includes(q) ? [q] : accept);
  return new Response(renderPrivacy(lang), {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-language": lang,
      vary: "Accept-Language",
      "cache-control": "public, max-age=3600",
      "content-security-policy":
        "default-src 'none'; style-src 'unsafe-inline'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    },
  });
}
