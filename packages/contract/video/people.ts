// video.catalog people and "Mehr wie das" (products/video/catalog/spec.md "People", "Related"): a person page over the
// library's credits and TMDB's, people search, and titles like one from the library, each with its reason.
import { createRoute, z } from "@hono/zod-openapi";
import { cid, json } from "../core/common.ts";
import { Subject } from "../core/requests.ts";
import { Card, Image, TitleKind } from "./common.ts";

const tags = ["people"];

export const CrewJob = z.enum(["director", "writer", "creator"]).openapi("CrewJob");

export const CrewMember = z
  .object({ id: cid("pe"), name: z.string(), job: CrewJob, photo: Image.nullable() })
  .openapi("CrewMember", { description: "Directors and writers (movies), creators (series), in TMDB's order." });

const Role = z.object({
  character: z.string().nullable().openapi({ description: "The part played; null: crew only or unknown." }),
  jobs: z.array(CrewJob),
  episodes: z.int().min(1).nullable().openapi({ description: "Series: episodes they are in, when TMDB knows." }),
});

export const PersonCredit = Role.extend({ title: Card }).openapi("PersonCredit");

export const PersonOtherCredit = Role.extend({
  subject: Subject.clone().openapi({ description: "Request it by this (core/requests)." }),
  kind: TitleKind,
  name: z.string().openapi({ description: "TMDB's English title." }),
  year: z.int().nullable(),
  poster: Image.nullable(),
}).openapi("PersonOtherCredit");

export const PersonSummary = z
  .object({
    id: cid("pe"),
    name: z.string(),
    photo: Image.nullable(),
    titles: z.int().min(1).openapi({ description: "Titles in the caller's library they are credited in." }),
  })
  .openapi("PersonSummary");

export const Person = z
  .object({
    id: z.string().openapi({ description: "pe_… or tmdb-<number>, as asked for." }),
    name: z.string(),
    photo: Image.nullable(),
    department: z
      .enum(["acting", "directing", "writing", "other"])
      .nullable()
      .openapi({ description: "What they are known for (TMDB); null: not fetched." }),
    birthday: z.iso.date().nullable(),
    deathday: z.iso.date().nullable(),
    birthplace: z.string().nullable(),
    bio: z.string().nullable(),
    bioLanguage: z.string().nullable().openapi({ description: "The language the bio is in." }),
    tmdb: z.int().nullable(),
    credits: z.int().min(0).openapi({ description: "Every title TMDB credits them in, in the library or not." }),
    inLibrary: z
      .array(PersonCredit)
      .openapi({ description: "Titles the caller may see, newest first: play them all in this order." }),
    notInLibrary: z.array(PersonOtherCredit).max(50).openapi({
      description:
        "TMDB's credits the household has no title for, best known first. Empty on a kids profile (no ratings to check).",
    }),
  })
  .openapi("PersonPage", { description: "A person in the library (the account person is `Person`)." });

export const RelatedReason = z
  .object({
    kind: z.enum(["collection", "cast", "director", "creator", "genre"]),
    name: z.string().openapi({ description: "The collection, the person or the genre the reason names." }),
  })
  .openapi("RelatedReason", {
    description: 'One line per card: collection "Teil von …", cast "Auch mit …", director "Gleiche Regie", genre.',
  });

export const RelatedCard = z.object({ title: Card, why: RelatedReason }).openapi("RelatedCard");

export const getPerson = createRoute({
  method: "get",
  path: "/api/v1/people/{pe}",
  operationId: "getPerson",
  tags,
  summary: "A person: photo, bio, their titles in the library and the ones it does not have (to request)",
  request: {
    params: z.object({
      pe: z
        .string()
        .regex(/^(pe_[0-9a-z]+|tmdb-\d{1,9})$/)
        .openapi({ description: "pe_… or, for someone without a title in the library, tmdb-<TMDB's person number>." }),
    }),
  },
  responses: { 200: json(Person, "The person; TMDB details are cached and fetched again after 14 days.") },
});

export const searchPeople = createRoute({
  method: "get",
  path: "/api/v1/people",
  operationId: "searchPeople",
  tags,
  summary: "People credited in titles the caller may see, by name",
  request: {
    query: z.object({
      q: z.string().trim().min(1).max(200),
      limit: z.coerce.number().int().min(1).max(20).default(10),
    }),
  },
  responses: { 200: json(z.object({ items: z.array(PersonSummary).max(20) }), "Best match first.") },
});

export const listRelated = createRoute({
  method: "get",
  path: "/api/v1/titles/{ti}/related",
  operationId: "listRelatedTitles",
  tags: ["titles"],
  summary: '"Mehr wie das": titles from the library like this one (collection, cast, director, then genre)',
  request: { params: z.object({ ti: cid("ti") }) },
  responses: { 200: json(z.object({ items: z.array(RelatedCard).max(20) }), "Strongest reason first.") },
});
