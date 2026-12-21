// Shapes the video areas share: art, the fixed card, the language list in a query.
import { z } from "@hono/zod-openapi";
import { cid, lang } from "../core/common.ts";

/** A sized picture behind a capability URL (`/s/{token}/…`, architecture §8); never a session token. */
export const Image = z
  .object({ url: z.string(), w: z.int().min(1), h: z.int().min(1) })
  .openapi("Image", { description: "Sized for the calling device class; the URL expires (core/share)." });

export const TitleKind = z.enum(["movie", "series"]).openapi("TitleKind");

/** A series' episode band (design README "Films and series apart"), for the viewing profile. */
export const Episodes = z
  .object({
    total: z.int().min(0).openapi({ description: "Episodes in the library (a file, specials left out)." }),
    watched: z.int().min(0).openapi({ description: "Of those, watched in full by the profile." }),
    new: z.int().min(0).openapi({
      description: 'Unwatched, added since the profile last played an episode of the series ("Neue Folgen").',
    }),
  })
  .openapi("Episodes", { description: "No watch data (a new profile): watched and new are 0." });

/** The fixed, small card every list and row uses (architecture §8). No stream lists on cards. */
export const Card = z
  .object({
    id: cid("ti"),
    kind: TitleKind,
    name: z.string().openapi({ description: "In the caller's text language (packages/lang, text rule)." }),
    year: z.int().nullable(),
    poster: Image.nullable(),
    langs: z.array(lang()).max(3).openapi({ description: "Audio languages, the caller's first, at most 3." }),
    moreLangs: z.int().min(0).openapi({ description: "How many more languages the title has (`+N`)." }),
    availability: z
      .enum(["available", "missing"])
      .openapi({ description: "missing: every file is gone from disk, within the 30-day grace." }),
    imdbRating: z
      .number()
      .min(0)
      .max(10)
      .nullable()
      .openapi({ description: "IMDb average, one decimal (video.ratings); null: none or under 10 votes." }),
    eps: Episodes.optional().openapi({ description: "Series only: the episode band. Absent on films." }),
    badges: z
      .array(z.enum(["4k", "hdr", "dv"]))
      .max(2)
      .optional()
      .openapi({
        description:
          "Quality worth a badge (DeskFilters): 4k, then dv (Dolby Vision) or hdr; at most two, absent for plain HD.",
      }),
  })
  .openapi("Card");

/** IMDb's rating of a title, from its non-commercial dataset (products/video/ratings/spec.md). */
export const Rating = z
  .object({ value: z.number().min(0).max(10), votes: z.int().min(0) })
  .openapi("Rating", { description: "Information courtesy of IMDb (https://www.imdb.com). Used with permission." });

/** `?lang=de,it`: the selected chips. Absent or empty: no language filter. */
export const langList = () =>
  z
    .string()
    .regex(/^([a-z]{2,3}(-[A-Z]{2})?)(,[a-z]{2,3}(-[A-Z]{2})?)*$/)
    .optional()
    .openapi({ example: "de,it" });

export const sortTitles = z.enum(["added", "name", "year", "rating"]).default("added");
