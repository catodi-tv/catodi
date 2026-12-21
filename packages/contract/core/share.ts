// core/share guest links (core/share/spec.md). Wave 4 contract (W4.1); W4.5 mounts the routes. The guest's own calls
// are in video/guest.ts.
import { createRoute, z } from "@hono/zod-openapi";
import { body, cid, id, json, lang, noContent, page, pageQuery, time } from "./common.ts";

const tags = ["share"];

export const ShareLink = z
  .object({
    id: id("sh"),
    url: z.string().openapi({
      example: "https://media.example.org/g/sh_01jdx3k7m9q2r4s6t8v0w2y4z6.Qm9vbXNoYWthbGFrYWxha2E",
      description: "The guest page. Built again on every read (it is derived, not stored).",
    }),
    copyId: cid("cp").nullable().openapi({ description: "The shared copy; null on a Catodi Music queue link." }),
    itemId: cid("it").nullable(),
    titleId: cid("ti").nullable(),
    name: z
      .string()
      .openapi({ description: "Title name, with season and episode for an episode; `Queue` on a queue link." }),
    lang: lang().nullable().openapi({ description: "The copy's audio language." }),
    singleUse: z.boolean(),
    expiresAt: time(),
    usedAt: time().nullable().openapi({ description: "When a guest first started playing." }),
    createdAt: time(),
    createdBy: z.object({ id: id("us"), name: z.string() }),
    profileId: id("pr").nullable().openapi({
      description:
        "The sharer's profile when it was made; null: the person's first (an agent, or a session with none selected). A Catodi Music link shares this profile's queue.",
    }),
  })
  .openapi("ShareLink");

export const ShareLinkInput = z
  .object({
    itemId: cid("it").optional().openapi({
      description:
        "Catodi: the copy's item (a copy ID is a hash and cannot be looked up alone). Catodi Music shares the caller's queue and takes neither.",
    }),
    copyId: cid("cp").optional(),
    days: z.int().min(1).max(30).default(7),
    singleUse: z.boolean().default(false),
  })
  .openapi("ShareLinkInput");

export const createShareLink = createRoute({
  method: "post",
  path: "/api/v1/share-links",
  operationId: "createShareLink",
  tags,
  summary: "Share with a guest: a link that plays one copy (Catodi) or your queue (Catodi Music) without an account",
  description:
    "For some days. Refused on a kids profile (share.not-allowed) and past 20 active links per person (share.too-many).",
  request: { body: body(ShareLinkInput) },
  responses: { 201: json(ShareLink, "The link.") },
});

export const listShareLinks = createRoute({
  method: "get",
  path: "/api/v1/share-links",
  operationId: "listShareLinks",
  tags,
  summary: "Active share links, newest first: your own, or everyone's for admins with all=true",
  request: { query: pageQuery.extend({ all: z.enum(["true", "false"]).optional() }) },
  responses: { 200: json(page(ShareLink), "A page.") },
});

export const revokeShareLink = createRoute({
  method: "delete",
  path: "/api/v1/share-links/{sh}",
  operationId: "revokeShareLink",
  tags,
  summary: "Revoke a link (yours, or anyone's as an admin); a guest playing it is stopped at the next heartbeat",
  request: { params: z.object({ sh: id("sh") }) },
  responses: noContent("Revoked."),
});
