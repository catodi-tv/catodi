// Catodi Music contract, the shared queue's guest calls (MU-6; products/music/guest/spec.md): no sign-in, the share
// token in the path is the capability. The links themselves are core's (`@catodi/contract` share).
import { createRoute, z } from "@hono/zod-openapi";
import { body, json, time } from "../core/common.ts";
import { Art, Lyrics } from "./library.ts";
import { Stream, StreamInput } from "./playback.ts";

const tags = ["music-guest"];

const params = z.object({
  token: z
    .string()
    .regex(/^sh_[0-9a-hjkmnp-tv-z]{26}\.[A-Za-z0-9_-]{22}$/)
    .openapi({ description: "The last part of the link." }),
});
/** A random ID the guest page makes once per tab: counts the listeners of a link. */
export const Listener = z
  .string()
  .regex(/^[A-Za-z0-9_-]{16,40}$/)
  .openapi({ description: "A random ID the guest page makes once per tab; counts the listeners of a link." });

export const GuestTrack = z
  .object({
    id: z.string(),
    item: z.string().openapi({ description: "The queue item: the same track may be queued twice." }),
    title: z.string(),
    artist: z.string().nullable().openapi({ description: "The main artists, joined." }),
    album: z.string(),
    durationMs: z.int(),
    art: Art.nullable(),
  })
  .openapi("MusicGuestTrack");

export const GuestQueue = z
  .object({
    sharedBy: z.string().openapi({ description: "The sharer's first name." }),
    expiresAt: time(),
    now: time().openapi({ description: "The server's clock when the answer was made: the position is at this time." }),
    playing: z.boolean().openapi({ description: "false: paused by the sharer (or nothing to play)." }),
    positionMs: z.int().nonnegative(),
    track: GuestTrack.nullable().openapi({ description: "What plays now; null when nothing a guest may hear does." }),
    next: z.array(GuestTrack).max(3).openapi({ description: "Up next, at most 3." }),
  })
  .openapi("MusicGuestQueue");

export const getGuestQueue = createRoute({
  method: "get",
  path: "/api/v1/music/guest/{token}",
  operationId: "getMusicGuestQueue",
  tags,
  summary: "What a shared queue plays now, and where (public path); the guest page asks every few seconds",
  description:
    "404 share.not-found for a wrong, revoked or ended link; 410 share.expired; 409 share.full past 10 listeners; 429 share.slow-down.",
  request: { params, query: z.object({ listener: Listener }) },
  responses: { 200: json(GuestQueue, "The shared queue now.") },
});

export const createGuestStream = createRoute({
  method: "post",
  path: "/api/v1/music/guest/{token}/streams",
  operationId: "createMusicGuestStream",
  tags,
  summary: "A stream of the track playing now or up next (public path), as the sharer's own player gets it",
  description: "Any other track is share.not-found. The URL ends with the link.",
  request: { params, query: z.object({ listener: Listener }), body: body(StreamInput) },
  responses: { 200: json(Stream, "The stream.") },
});

export const getGuestLyrics = createRoute({
  method: "get",
  path: "/api/v1/music/guest/{token}/lyrics",
  operationId: "getMusicGuestLyrics",
  tags,
  summary: "The lyrics of the track playing now (public path); lyrics.not-found when it has none",
  request: { params, query: z.object({ listener: Listener }) },
  responses: { 200: json(Lyrics, "The lyrics.") },
});
