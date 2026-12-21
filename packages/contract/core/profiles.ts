// core/profiles (core/profiles/spec.md). Own profiles only; no admin routes.
import { createRoute, z } from "@hono/zod-openapi";
import { body, id, json, lang, noContent, time } from "./common.ts";
import { KidsMaxAge } from "./identity.ts";

const tags = ["profiles"];

export const SubtitleMode = z
  .enum(["off", "forced", "always", "foreign"])
  .openapi("SubtitleMode", { description: "foreign: only when the audio is not in one of the profile's languages." });

export const SubtitleSize = z.enum(["s", "m", "l"]).openapi("SubtitleSize", {
  description:
    "How big the subtitle line is drawn (small, medium, large); the TV draws each step bigger for the couch.",
});

export const Profile = z
  .object({
    id: id("pr"),
    name: z.string(),
    kidsMaxAge: KidsMaxAge,
    hasPin: z.boolean(),
    audioLanguages: z.array(lang()).openapi({ description: "In order of preference." }),
    subtitleLanguages: z.array(lang()),
    subtitleMode: SubtitleMode,
    subtitleSize: SubtitleSize,
    subtitleBox: z.boolean().openapi({ description: "A dark box behind the subtitle text; false: an outline only." }),
    chips: z.array(lang()).openapi({ description: "Languages shown as chips on cards; empty: the audio languages." }),
    createdAt: time(),
  })
  .openapi("Profile");

export const ProfileInput = z
  .object({
    name: z.string().trim().min(1).max(30),
    kidsMaxAge: KidsMaxAge,
    pin: z
      .string()
      .regex(/^\d{4,6}$/)
      .nullable()
      .openapi({ description: "null removes it. Needs a grown-up profile active on the session." }),
    audioLanguages: z.array(lang()).max(10),
    subtitleLanguages: z.array(lang()).max(10),
    subtitleMode: SubtitleMode,
    subtitleSize: SubtitleSize.openapi({ description: "A kids profile may change this (and subtitleBox) on itself." }),
    subtitleBox: z.boolean(),
    chips: z.array(lang()).max(10),
  })
  .partial()
  .openapi("ProfileInput");

const pr = z.object({ pr: id("pr") });

export const listProfiles = createRoute({
  method: "get",
  path: "/api/v1/profiles",
  operationId: "listProfiles",
  tags,
  summary: "Your profiles",
  responses: { 200: json(z.object({ items: z.array(Profile) }), "Your profiles, oldest first.") },
});

export const createProfile = createRoute({
  method: "post",
  path: "/api/v1/profiles",
  operationId: "createProfile",
  tags,
  summary: "Add a profile",
  request: { body: body(ProfileInput.required({ name: true })) },
  responses: { 201: json(Profile, "The new profile.") },
});

export const updateProfile = createRoute({
  method: "patch",
  path: "/api/v1/profiles/{pr}",
  operationId: "updateProfile",
  tags,
  summary: "Change a profile",
  request: { params: pr, body: body(ProfileInput) },
  responses: { 200: json(Profile, "The profile after the change.") },
});

export const deleteProfile = createRoute({
  method: "delete",
  path: "/api/v1/profiles/{pr}",
  operationId: "deleteProfile",
  tags,
  summary: "Delete a profile and its watch state (never the last one)",
  request: { params: pr },
  responses: noContent("Deleted."),
});

export const selectProfile = createRoute({
  method: "post",
  path: "/api/v1/profiles/{pr}/select",
  operationId: "selectProfile",
  tags,
  summary: "Make a profile active on this session",
  request: { params: pr, body: body(z.object({ pin: z.string().max(6).optional() })) },
  responses: { 200: json(Profile, "The active profile.") },
});

export const DeviceKey = z
  .string()
  .regex(/^[A-Za-z0-9_-]{16,64}$/)
  .openapi({ description: "A random key the app makes once and keeps on the device; it outlives sign-outs." });

export const DeviceDefault = z
  .object({
    device: DeviceKey,
    deviceName: z.string(),
    profileId: id("pr"),
    updatedAt: time(),
  })
  .openapi("DeviceDefault", { description: "The profile a device opens at sign-in, skipping the picker (D20)." });

const device = z.object({ device: DeviceKey });

export const listDeviceDefaults = createRoute({
  method: "get",
  path: "/api/v1/profiles/device-defaults",
  operationId: "listDeviceDefaults",
  tags,
  summary: "Which of your devices open which profile",
  responses: { 200: json(z.object({ items: z.array(DeviceDefault) }), "Your devices with a default profile.") },
});

export const putDeviceDefault = createRoute({
  method: "put",
  path: "/api/v1/profiles/device-defaults/{device}",
  operationId: "putDeviceDefault",
  tags,
  summary: "Open this profile on this device (a profile with a PIN still asks for it)",
  request: {
    params: device,
    body: body(z.object({ profileId: id("pr"), deviceName: z.string().trim().min(1).max(60) })),
  },
  responses: { 200: json(DeviceDefault, "The device's default profile.") },
});

export const deleteDeviceDefault = createRoute({
  method: "delete",
  path: "/api/v1/profiles/device-defaults/{device}",
  operationId: "deleteDeviceDefault",
  tags,
  summary: "Ask who is watching again on this device",
  request: { params: device },
  responses: noContent("Cleared, or there was none."),
});
