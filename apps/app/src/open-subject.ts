// Opening a film or series the library may lack: its title page when the library has it, else its details page.
import { router } from "expo-router";
import { subjectPath } from "./requests.ts";

/** A title's page: `/title/…` in the library, else `/discover/…`; the card's real link and its tap. */
export const discoverHref = (card: { titleId: string | null; subject: string | null }) =>
  card.titleId ? `/title/${card.titleId}` : `/discover/${subjectPath(card.subject ?? "")}`;

export function openDiscover(card: { titleId: string | null; subject: string | null }) {
  if (card.titleId) router.push({ pathname: "/title/[ti]", params: { ti: card.titleId } });
  else if (card.subject)
    router.push({ pathname: "/discover/[subject]", params: { subject: subjectPath(card.subject) } });
}
