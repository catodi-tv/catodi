// Who a personal route or tool acts for: the session's active profile, or an agent token owner's first profile.
import type { Identity } from "@catodi/identity";
import { kernelErrors, Problem } from "@catodi/kernel";
import type { Profiles } from "@catodi/profiles";
import type { Viewer } from "./sources.ts";

export function viewers(identity: Pick<Identity, "requireMe">, profiles: Pick<Profiles, "active" | "list">) {
  return {
    async of(req: Request): Promise<Viewer> {
      const me = await identity.requireMe(req);
      const p = await profiles.active(me);
      return { personId: me.person.id, profileId: p.id, kids: p.kidsMaxAge !== null };
    },
    async agent(personId: string): Promise<Viewer> {
      const p = (await profiles.list(personId))[0];
      if (!p) throw new Problem(kernelErrors.notFound);
      return { personId, profileId: p.id, kids: p.kidsMaxAge !== null };
    },
  };
}
