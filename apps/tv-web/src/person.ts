// The TV person view's words (person.tsx), pure so bun test covers them. The same rules as the app's src/person.ts,
// written in ES2019 for Chromium 79 (no `?.`, no `??`).
import type { Key } from "@catodi/i18n";
import type { S } from "./api.ts";

type T = (key: Key, vars?: Record<string, string | number>) => string;

const JOB: Record<S["CrewJob"], Key> = {
  director: "personJobDirector",
  writer: "personJobWriter",
  creator: "personJobCreator",
};
const DEPARTMENT: Record<string, Key> = {
  acting: "personActing",
  directing: "personDirecting",
  writing: "personWriting",
};

export const personPath = (pe: string) => `/api/v1/people/${pe}`;

/** What they are known for ("Schauspiel"), the overline above the name (board TvPerson). */
export const personOver = (p: S["PersonPage"], t: T): string => {
  const dep = p.department ? DEPARTMENT[p.department] : undefined;
  return dep ? t(dep) : "";
};

/** "Geboren 1988 in Turin", "1988–2016", or nothing. */
export function lifeLine(p: S["PersonPage"], t: T): string {
  const born = p.birthday ? p.birthday.slice(0, 4) : "";
  if (!born) return "";
  if (p.deathday) return t("personLived", { from: born, to: p.deathday.slice(0, 4) });
  return p.birthplace ? t("personBornIn", { year: born, place: p.birthplace }) : t("personBorn", { year: born });
}

/**
 * The line under a credit's poster: "2019 · als Giulia", crew "2019 · Regie"; a series card prints its bold
 * "Serie" itself, so its line is the role alone.
 */
export function roleLine(
  c: { kind: S["TitleKind"]; year: number | null; character: string | null; jobs: S["CrewJob"][] },
  t: T,
): string {
  const role = c.character ? t("personAs", { name: c.character }) : c.jobs.map((j) => t(JOB[j])).join(" · ");
  return [c.kind === "series" || c.year === null ? "" : String(c.year), role].filter(Boolean).join(" · ");
}
