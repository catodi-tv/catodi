// Profiles (spec.md): several per person, kids mode, PIN, language priorities; the active one is a session
// attribute kept by core/identity. Own profiles only, so no admin routes; the `profiles` MCP tool covers the device
// defaults (D20).
import { requireGrownUp } from "@catodi/access";
import { auditModule } from "@catodi/audit";
import { profiles as contract } from "@catodi/contract";
import { identityModule, type Me } from "@catodi/identity";
import { idPattern } from "@catodi/ids";
import { defineModule, kernelErrors, Problem } from "@catodi/kernel";
import { dbModule } from "@catodi/kernel/db";
import type { OpenAPIHono } from "@hono/zod-openapi";
import type { Context } from "hono";
import { z } from "zod";
import { profilesErrors } from "./errors.ts";
import { createProfiles, type Profile, type ProfilesCore } from "./profiles.ts";
import * as schema from "./schema.ts";

export { profilesErrors } from "./errors.ts";
export { activities, createProfiles, type Profile, type ProfilesCore } from "./profiles.ts";
export * from "./schema.ts";

export type Profiles = {
  /** Makes the person's first profile when there is none. */
  list(personId: string): Promise<Profile[]>;
  /** The session's active profile, or the person's first. */
  active(me: Me): Promise<Profile>;
  /** What the playback decision reads (M3). */
  languages(profileId: string): Promise<Pick<Profile, "audioLanguages" | "subtitleLanguages" | "subtitleMode">>;
  /** Every person's language and every profile's audio languages: what titles are shown in (packages/lang `textLanguages`). */
  textLanguages(): Promise<string[]>;
};

/** Mounts the profile routes; `me` is identity's requireMe. */
export function mountProfileRoutes(app: OpenAPIHono, p: ProfilesCore, requireMe: (req: Request) => Promise<Me>) {
  const me = (c: Context) => requireMe(c.req.raw);
  app.openapi(contract.listProfiles, async (c) => c.json({ items: await p.list((await me(c)).person.id) }, 200));
  app.openapi(contract.createProfile, async (c) => c.json(await p.create(await me(c), c.req.valid("json")), 201));
  app.openapi(contract.updateProfile, async (c) =>
    c.json(await p.update(await me(c), c.req.valid("param").pr, c.req.valid("json")), 200),
  );
  app.openapi(contract.deleteProfile, async (c) => {
    await p.remove(await me(c), c.req.valid("param").pr);
    return c.body(null, 204);
  });
  app.openapi(contract.selectProfile, async (c) =>
    c.json(await p.select(await me(c), c.req.valid("param").pr, c.req.valid("json").pin), 200),
  );
  app.openapi(contract.listDeviceDefaults, async (c) =>
    c.json({ items: await p.deviceDefaults((await me(c)).person.id) }, 200),
  );
  // Like every profile change, only from a grown-up profile: a kids tablet cannot switch itself to a grown-up.
  app.openapi(contract.putDeviceDefault, async (c) => {
    const m = await me(c);
    requireGrownUp(m);
    const { profileId, deviceName } = c.req.valid("json");
    return c.json(await p.setDeviceDefault(m.person.id, c.req.valid("param").device, profileId, deviceName), 200);
  });
  app.openapi(contract.deleteDeviceDefault, async (c) => {
    const m = await me(c);
    requireGrownUp(m);
    await p.clearDeviceDefault(m.person.id, c.req.valid("param").device);
    return c.body(null, 204);
  });
}

let started: ProfilesCore | undefined;

const ProfilesInput = z.object({
  action: z
    .enum(["list", "set_device_default", "clear_device_default"])
    .describe(
      "list: profiles and device defaults; set_device_default: a listed device opens `profileId`; clear_device_default: it asks again.",
    ),
  device: contract.DeviceKey.optional().describe("A device key from `list` (set and clear)."),
  profileId: z.string().regex(idPattern("pr")).optional().describe("A `pr_` ID from `list` (set)."),
});
type ProfilesInput = z.infer<typeof ProfilesInput>;

/** The `profiles` MCP tool: the token owner's profiles and which device opens which one. */
export async function profilesTool(p: ProfilesCore, input: ProfilesInput, personId: string) {
  const device = () => {
    if (!input.device) throw new Problem(kernelErrors.invalidInput, { field: "device" });
    return input.device;
  };
  if (input.action === "list")
    return { profiles: await p.list(personId), deviceDefaults: await p.deviceDefaults(personId) };
  if (input.action === "clear_device_default") {
    await p.clearDeviceDefault(personId, device());
    return { cleared: true };
  }
  // A device's key lives on the device: an agent can change a listed device, a new one is set there once.
  const known = (await p.deviceDefaults(personId)).find((d) => d.device === device());
  if (!known) throw new Problem(kernelErrors.invalidInput, { field: "device" });
  if (!input.profileId) throw new Problem(kernelErrors.invalidInput, { field: "profileId" });
  return p.setDeviceDefault(personId, known.device, input.profileId, known.deviceName);
}

export const profilesModule = defineModule<OpenAPIHono, Profiles>({
  id: "core.profiles",
  needs: ["core.db", "core.identity", "core.audit"],
  schema,
  errors: Object.values(profilesErrors),
  start: (ctx) => {
    started = createProfiles({
      db: ctx.need(dbModule),
      identity: ctx.need(identityModule),
      audit: ctx.need(auditModule),
    });
    return started;
  },
  mcpTools: [
    {
      name: "profiles",
      description:
        "The token owner's profiles (name, kids age, PIN or not, languages) and which of their devices open which profile without asking who is watching (a PIN still asks). list shows both; set_device_default sets a listed device's profile; clear_device_default makes it ask again. A device not listed yet is set on the device itself.",
      scope: "watch",
      input: ProfilesInput,
      run: async (input: ProfilesInput, tctx) => {
        if (!started) throw new Error("core.profiles has not started");
        return profilesTool(started, input, tctx.person);
      },
    },
  ],
  routes: (app, ctx) => {
    const id = ctx.need(identityModule);
    if (!started) throw new Error("core.profiles has not started");
    mountProfileRoutes(app, started, (req) => id.requireMe(req));
  },
});
