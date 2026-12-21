// video.remote (products/video/remote/spec.md): "Play on TV". A phone starts a title on one of the account's TV apps
// and then works as its remote. The TV keeps a long poll open (no SSE on TVs) and reports its state back.
import { createRoute, z } from "@hono/zod-openapi";
import { body, cid, id, json, noContent, Platform } from "../core/common.ts";

const tags = ["remote"];

export const TvCommand = z
  .discriminatedUnion("action", [
    z.object({
      action: z.literal("play"),
      itemId: cid("it"),
      copyId: cid("cp")
        .optional()
        .openapi({ description: "The phone's picked copy (its language); else the TV's default." }),
    }),
    z.object({ action: z.literal("pause") }),
    z.object({ action: z.literal("resume") }),
    z.object({ action: z.literal("seek"), byMs: z.int().min(-3_600_000).max(3_600_000) }),
    z.object({ action: z.literal("stop") }),
  ])
  .openapi("TvCommand", {
    description: "play starts the item on the TV like its own Play (the TV profile's resume point, no question).",
  });

export const SendTvCommand = z
  .object({ deviceId: id("dv").openapi({ description: "The TV, from listRemoteTvs." }), command: TvCommand })
  .openapi("SendTvCommand");

export const DeliveredTvCommand = z
  .object({
    seq: z.int().min(1),
    from: z.string().openapi({ description: "The sending device's name, for the TV's toast." }),
    command: TvCommand,
  })
  .openapi("DeliveredTvCommand");

export const TvWait = z
  .object({
    since: z.int().min(0).openapi({ description: "Send this as `since` on the next wait." }),
    commands: z.array(DeliveredTvCommand),
    stale: z.literal(true).optional().openapi({
      description:
        "The person's play progress changed on another device (at most every 30 s per item while it plays): revalidate the screens that show it.",
    }),
  })
  .openapi("TvWait");

export const TvState = z
  .object({
    itemId: cid("it").nullable().openapi({ description: "null: nothing plays." }),
    positionMs: z.int().min(0),
    durationMs: z.int().min(0).nullable(),
    paused: z.boolean(),
  })
  .openapi("TvState");

export const RemoteTv = z
  .object({
    id: id("dv"),
    name: z.string(),
    platform: Platform,
    state: TvState.nullable().openapi({ description: "The TV's last report; null until it sent one." }),
  })
  .openapi("RemoteTv");

export const listRemoteTvs = createRoute({
  method: "get",
  path: "/api/v1/remote/tvs",
  operationId: "listRemoteTvs",
  tags,
  summary: "The caller's account's TV apps that are on now (any profile), with what they play",
  responses: { 200: json(z.object({ items: z.array(RemoteTv) }), "The TVs; the caller's own device is left out.") },
});

export const sendTvCommand = createRoute({
  method: "post",
  path: "/api/v1/remote/commands",
  operationId: "sendTvCommand",
  tags,
  summary: "Play a title on a TV of the same account, or pause, resume, seek or stop it",
  description:
    "remote.tv-not-found when the TV is not the caller's account's or not on; remote.not-allowed when the TV's profile may not watch the item; remote.throttled after 60 commands a minute.",
  request: { body: body(SendTvCommand) },
  responses: noContent("Queued for the TV (dropped when it does not collect it within 30 s)."),
});

export const waitTvCommands = createRoute({
  method: "get",
  path: "/api/v1/remote/wait",
  operationId: "waitTvCommands",
  tags,
  summary: "TV apps: the commands after `since`, held open up to 25 s while there are none",
  description: "Calling it is what makes the device a TV the account's phones can play on, for 40 s.",
  request: {
    query: z.object({
      since: z.coerce.number().int().min(0).optional().openapi({
        description: "The last answer's `since`. Left out (a listener starting): answers at once with no commands.",
      }),
    }),
  },
  responses: { 200: json(TvWait, "The commands, possibly none.") },
});

export const putTvState = createRoute({
  method: "put",
  path: "/api/v1/remote/state",
  operationId: "putTvState",
  tags,
  summary: "TV apps: what plays now, for the remotes",
  request: { body: body(TvState) },
  responses: noContent("Stored until the next report."),
});
