// The typed client for Catodi's HTTP API: openapi-fetch over the types generated from servers/catodi/openapi.json.
// The sign-in flow joins it in M1.
import createClient, { type ClientOptions } from "openapi-fetch";
import type { components, paths } from "./catodi.gen.ts";

export type { components, paths };
export type Schemas = components["schemas"];

/** `createCatodiClient({ baseUrl: "http://catodi.local:7787" })`; pass `fetch` to route requests elsewhere. */
export const createCatodiClient = (opts: ClientOptions) => createClient<paths>(opts);
