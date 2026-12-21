// The errors of core/profiles (spec.md), apart from index.ts so profiles.ts can throw them without a cycle.
import { defineError } from "@catodi/kernel";

export const profilesErrors = {
  notFound: defineError({ code: "profiles.not-found", status: 404, title: "There is no such profile." }),
  pinRequired: defineError({ code: "profiles.pin-required", status: 403, title: "This profile needs its PIN." }),
  pinWrong: defineError({ code: "profiles.pin-wrong", status: 403, title: "The PIN is wrong." }),
  pinThrottled: defineError({
    code: "profiles.pin-throttled",
    status: 429,
    title: "Too many wrong PINs. Wait a moment.",
  }),
  last: defineError({ code: "profiles.last", status: 409, title: "Every person keeps at least one profile." }),
  tooMany: defineError({ code: "profiles.too-many", status: 409, title: "A person has at most 8 profiles." }),
  nameTaken: defineError({
    code: "profiles.name-taken",
    status: 409,
    title: "You already have a profile with this name.",
  }),
  firstGrownUp: defineError({
    code: "profiles.first-grown-up",
    status: 409,
    title: "Your first profile stays a grown-up profile.",
  }),
};
