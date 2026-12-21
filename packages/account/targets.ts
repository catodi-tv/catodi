// The request target form's logic (core/requests spec §3), the same in both apps: which libraries a target may fill
// and which it fills by default, and the form turned into the create or change body. A target is a request service's
// address for one kind and language; its backends' settings live in that service's config file.
import type { Schemas } from "@catodi/client";
import { kindOfName } from "@catodi/lang";

export type Target = Schemas["RequestTarget"];
export type TargetKind = Target["kind"];
type Lib = { id: string; name: string; language: string | null; paths: string[] };

export type TargetForm = {
  name: string;
  kind: TargetKind;
  language: string | null;
  url: string;
  enabled: boolean;
  libraries: string[];
  /** The address the backend calls instead of the public URL; empty: the public URL. */
  hookBase: string;
};

/** The kinds a target can be, by app: films and series in Catodi, albums, tracks and artists in Catodi Music. */
export const TARGET_KINDS = {
  catodi: ["movie", "series"],
  "catodi-music": ["album", "track", "artist"],
} as const satisfies Record<string, TargetKind[]>;

const VIDEO_KIND: Partial<Record<TargetKind, "movies" | "tv">> = { movie: "movies", series: "tv" };

/** The libraries a target of this kind may fill: those named for its kind or for none (Music: every library). */
export function kindLibraries<L extends Lib>(libs: L[], kind: TargetKind): L[] {
  const want = VIDEO_KIND[kind];
  if (!want) return libs;
  return libs.filter((l) => {
    const k = kindOfName(l.name) ?? l.paths.map(kindOfName).find((x) => x !== null) ?? null;
    return k === null || k === want;
  });
}

/** The libraries ticked for a new target: those in its language; none (every library of the kind) for any language. */
export const defaultLibraries = (libs: Lib[], language: string | null): string[] =>
  language ? libs.filter((l) => l.language === language).map((l) => l.id) : [];

/** The form for a new target of this kind, or for an existing one. */
export const formOf = (kind: TargetKind, t?: Target): TargetForm => ({
  name: t?.name ?? "",
  kind: t?.kind ?? kind,
  language: t?.language ?? null,
  url: t?.config?.url ?? "",
  enabled: t?.enabled ?? false,
  libraries: t?.config?.libraries ?? [],
  hookBase: t?.config?.hookBase ?? "",
});

/** The change body, trimmed. */
export const targetPatch = (f: TargetForm) => ({
  name: f.name.trim(),
  language: f.language,
  url: f.url.trim(),
  enabled: f.enabled,
  libraries: f.libraries,
  hookBase: f.hookBase.trim() || null,
});

/** The create body: the change body plus the kind; a new target stays off until its token is set. */
export const targetInput = (f: TargetForm) => ({ ...targetPatch(f), kind: f.kind, enabled: false });
