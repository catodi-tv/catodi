// The web build of outbox-store.ts: the browser's localStorage (absent in a test run: the box stays in memory).
import type { Store } from "./outbox-core.ts";

export const outboxStore: Store | undefined = globalThis.localStorage;
