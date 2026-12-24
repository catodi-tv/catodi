// The person page's words (boards DeskPerson, PhonePerson), pure so bun test covers them: what they are known for,
// the life line, how many titles, and each card's meta and role line.
import type { Schemas } from "@catodi/client";
import type { Key } from "@catodi/i18n";

type Tr = (key: Key, vars?: Record<string, string | number>) => string;
export type Person = Schemas["PersonPage"];
type Role = Pick<Schemas["PersonCredit"], "character" | "jobs">;

const DEPARTMENT: Record<string, Key> = {
  acting: "personActing",
  directing: "personDirecting",
  writing: "personWriting",
};
const JOB: Record<Schemas["CrewJob"], Key> = {
  director: "personJobDirector",
  writer: "personJobWriter",
  creator: "personJobCreator",
};

/** The overline: what they are known for ("Schauspiel"); null for other or unknown. */
export const departmentLine = (p: Pick<Person, "department">, t: Tr) => {
  const key = p.department ? DEPARTMENT[p.department] : undefined;
  return key ? t(key) : null;
};

/** "Geboren 1988 in Turin", "1931–2016" when they died; null without a birthday. */
export function lifeLine(p: Pick<Person, "birthday" | "deathday" | "birthplace">, t: Tr): string | null {
  const born = p.birthday?.slice(0, 4);
  if (!born) return null;
  if (p.deathday) return t("personLived", { from: born, to: p.deathday.slice(0, 4) });
  return p.birthplace ? t("personBornIn", { year: born, place: p.birthplace }) : t("personBorn", { year: born });
}

/** The desktop facts line: the life line, then "23 Filme und Serien, 4 davon in deiner Mediathek". */
export function factsLine(p: Person, t: Tr): string {
  const here = p.inLibrary.length;
  // TMDB's count is missing until the details are fetched; the library's own titles are the floor.
  const n = Math.max(p.credits, here + p.notInLibrary.length);
  return [lifeLine(p, t), n > here ? t(here ? "personCredits" : "personCreditsOnly", { n, here }) : null]
    .filter(Boolean)
    .join(" · ");
}

const SELF = /^(self|himself|herself|themselves)\b/i;

/** The role under a card: "als Giulia", else the jobs ("Regie · Drehbuch"); null when neither is known. */
export function roleLine(r: Role, t: Tr): string | null {
  // TMDB marks talk-show and documentary guests "Self" (also "Himself", "Self - Host"): ours, translated.
  if (r.character && SELF.test(r.character)) return t("personSelf");
  if (r.character) return t("personAs", { name: r.character });
  return r.jobs.length ? r.jobs.map((j) => t(JOB[j])).join(" · ") : null;
}

/**
 * A card's meta in two parts: a series leads with its kind ("**Serie**" bold on the card) then "2 Folgen" when TMDB
 * knows the episodes, else the year; a film is "2019 · Film".
 */
export function creditParts(
  c: { kind: Schemas["TitleKind"]; year: number | null; episodes: number | null },
  t: Tr,
): { kind?: string; meta: string } {
  if (c.kind === "series")
    return {
      kind: t("requestKindSeries"),
      meta: c.episodes ? t("personEpisodes", { n: c.episodes }) : `${c.year ?? ""}`,
    };
  return { meta: [c.year, t("requestKindMovie")].filter(Boolean).join(" · ") };
}

/** The same as one line: "2019 · Film", "Serie · 2 Folgen", "Serie · 2014". */
export function creditMeta(c: Parameters<typeof creditParts>[0], t: Tr): string {
  const p = creditParts(c, t);
  return [p.kind, p.meta].filter(Boolean).join(" · ");
}

export type KindFilter = "all" | Schemas["TitleKind"];

/** The in-library credits of one kind; the chips show only when both kinds are there. */
export const ofKind = <C extends { title: { kind: Schemas["TitleKind"] } }>(cs: readonly C[], k: KindFilter) =>
  k === "all" ? cs : cs.filter((c) => c.title.kind === k);

export const bothKinds = (cs: readonly { title: { kind: Schemas["TitleKind"] } }[]) =>
  cs.some((c) => c.title.kind === "movie") && cs.some((c) => c.title.kind === "series");

/** A long bio folds after this many characters (a heuristic: React Native cannot tell whether text was clamped). */
export const BIO_FOLD = 320;
