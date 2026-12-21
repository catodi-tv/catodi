// The guest player's calls (products/video/guest, core/share/spec.md "Guest page"): no sign-in, the share token in the
// path is the capability. Wave 4 contract (W4.1); W4.5 mounts the routes.
import { DeviceProfile } from "@catodi/playback-decision";
import { createRoute, z } from "@hono/zod-openapi";
import { body, id, json, lang, noContent, time } from "../core/common.ts";
import { Image } from "./common.ts";
import { Heartbeat, HeartbeatAnswer, PlaybackSession, SubtitleChoice, TrackSwitch } from "./playback.ts";

const tags = ["share"];
// --- The guest's side (no sign-in: the token in the path is the capability) ----------------------------------------

const token = z.object({
  token: z
    .string()
    .regex(/^sh_[0-9a-hjkmnp-tv-z]{26}\.[A-Za-z0-9_-]{22}$/)
    .openapi({ description: "The last part of the link." }),
});

export const GuestView = z
  .object({
    name: z.string(),
    year: z.int().nullable(),
    overview: z.string().nullable(),
    poster: Image.nullable(),
    backdrop: Image.nullable(),
    lang: lang().nullable(),
    durationMs: z.int().nullable(),
    expiresAt: time(),
    sharedBy: z.string().openapi({ description: "The sharer's name." }),
  })
  .openapi("GuestView");

export const getGuestShare = createRoute({
  method: "get",
  path: "/api/v1/guest/{token}",
  operationId: "getGuestShare",
  tags,
  summary: "What a share link plays (public path)",
  description:
    "404 share.not-found for a wrong, revoked or deleted link; 410 share.expired; 410 share.used for a single-use link already played.",
  request: { params: token },
  responses: { 200: json(GuestView, "The shared copy.") },
});

export const startGuestPlayback = createRoute({
  method: "post",
  path: "/api/v1/guest/{token}/playback-sessions",
  operationId: "startGuestPlayback",
  tags,
  summary: "Start playing a shared copy (public path); a single-use link is used up by this call",
  request: {
    params: token,
    body: body(
      z.object({
        deviceProfile: DeviceProfile,
        subtitle: SubtitleChoice.nullable().optional(),
        startMs: z.int().min(0).optional(),
      }),
    ),
  },
  responses: { 201: json(PlaybackSession, "Capability URLs only; no Catodi session exists for a guest.") },
});

const guestSession = token.extend({ ps: id("ps") });

export const guestHeartbeat = createRoute({
  method: "patch",
  path: "/api/v1/guest/{token}/playback-sessions/{ps}",
  operationId: "guestHeartbeat",
  tags,
  summary: "A guest player's heartbeat (public path); answers stop when the link was revoked or ran out",
  request: { params: guestSession, body: body(Heartbeat) },
  responses: {
    200: json(HeartbeatAnswer.extend({ stop: z.enum(["admin", "revoked", "expired"]).nullable() }), "Go on, or stop."),
  },
});

export const guestSwitchTracks = createRoute({
  method: "post",
  path: "/api/v1/guest/{token}/playback-sessions/{ps}/tracks",
  operationId: "guestSwitchTracks",
  tags,
  summary: "Switch audio or subtitles in a guest session (public path)",
  request: { params: guestSession, body: body(TrackSwitch) },
  responses: { 200: json(PlaybackSession, "The session, maybe with a new URL.") },
});

export const endGuestPlayback = createRoute({
  method: "delete",
  path: "/api/v1/guest/{token}/playback-sessions/{ps}",
  operationId: "endGuestPlayback",
  tags,
  summary: "End a guest session (public path)",
  request: { params: guestSession },
  responses: noContent("Ended."),
});
