// Play on TV (products/video/remote/spec.md): tv-web's calls for the shared long poll (@catodi/client/remote) and its
// state reports. ES2019 only.
import { call, type S } from "./api.ts";

export { type Delivered, listen, steered, type TvCommand } from "@catodi/client/remote";

/** The player's commands (pause, resume, seek, stop) reach it as this event on `document`. */
export const REMOTE_EVENT = "catodi-remote";
/** Dispatched on `document` when the person's play progress changed on another device: open screens revalidate. */
export const STALE_EVENT = "catodi-stale";

export const waitCall = (base: string, token: string) => (since: number | undefined, signal: AbortSignal) =>
  call<S["TvWait"]>(base, `/api/v1/remote/wait${since === undefined ? "" : `?since=${since}`}`, { token, signal });

/** What plays now, for the phone's remote screen; errors are dropped (the next report comes soon). */
export const report = (base: string, token: string, state: S["TvState"]) =>
  call(base, "/api/v1/remote/state", { token, body: state, method: "PUT" }).catch(() => undefined);
