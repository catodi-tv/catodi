// The Music app's outbox (outbox-core.ts) on its server: PUTs through `music()`, kept on the device (outbox-store.ts).
import { music, serverBase } from "./api.ts";
import { createOutbox } from "./outbox-core.ts";
import { outboxStore } from "./outbox-store";

const box = createOutbox(
  (path, body, method) => music(method ?? "PUT", path, body),
  (batch) => music("POST", "/api/v1/music/sync/outbox", batch),
  outboxStore,
);
export const { putLater, waiting } = box;
const tries = new Set<() => void>();
/** Sends what waits (`online`, every minute: app/_layout.tsx); the player's failed stream requests try again with it. */
export const flushOutbox = (scope: string) => {
  for (const f of tries) f();
  return box.flush(scope);
};
/** Runs `f` with each `flushOutbox`: the moments the network may be back. Returns the unsubscribe. */
export const onOutboxTry = (f: () => void) => {
  tries.add(f);
  return () => void tries.delete(f);
};
/**
 * Whose entries these are: this server, this person and the session's profile (listens and taste are per profile),
 * so what a kids profile did offline goes out only from a kids session, never into the grown-up's, and back.
 * ponytail: "first" is a session with no profile selected; a session that later selects the first profile by its ID
 * sends those only once it is back to none. Resolve both to the ID if that ever strands entries.
 */
export const scopeOf = (me: { person: { id: string }; profile: { id: string } | null } | null | undefined) =>
  me ? `${serverBase()}|${me.person.id}|${me.profile?.id ?? "first"}` : "";
