// The routes every Catodi server answers without sign-in: health, version, hello and the contract itself.
import { createRoute, z } from "@hono/zod-openapi";
import { id } from "./common.ts";

const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { "application/json": { schema } },
});

export const Health = z.object({ status: z.literal("ok") }).openapi("Health");

export const Version = z
  .object({
    version: z.string().openapi({ example: "0.1.0" }),
    minAppVersion: z
      .string()
      .openapi({ description: 'Older apps show "Update needed". Raised by hand when a change breaks them.' }),
    workerProtocol: z.int().openapi({ description: "Transcode workers must speak exactly this protocol number." }),
    commit: z.string().openapi({ description: 'The commit this build was made from; "dev" outside an image build.' }),
    source: z.url().optional().openapi({
      description:
        "The source code of this build, offered to everyone who uses the server (AGPL-3.0 section 13). Absent until the repository is public.",
    }),
    notices: z.string().openapi({
      description: "Path on this server of its licences: LICENSE, LICENSE-EXCEPTION.md and THIRD-PARTY-NOTICES.md.",
    }),
  })
  .openapi("Version");

/** Where Catodi's source lives. A changed Catodi run for others points this at its own source (AGPL section 13). */
export const SOURCE_URL = "https://github.com/catodi-tv/catodi";

/** The GitHub repos are public; while they were not, no app showed a link that could not open. */
export const SOURCE_PUBLIC = true;

/** The servers serve their own licence texts here (always reachable, unlike a repository link). */
export const NOTICES_PATH = "/api/v1/licences";

/**
 * The source and licence links of one build: its commit when the image build stamped one (CATODI_BUILD). The public
 * tree is a fresh export that tags each exported commit `src-<internal 12-character sha>` (tools/export).
 */
export function sourceLinks(build: string | undefined, isPublic = SOURCE_PUBLIC) {
  const commit = build && build !== "dev" ? build : "dev";
  const source = commit === "dev" ? SOURCE_URL : `${SOURCE_URL}/tree/src-${commit.slice(0, 12)}`;
  return { commit, ...(isPublic ? { source } : {}), notices: NOTICES_PATH };
}

export const Hello = z
  .object({
    name: z.string().openapi({ description: "The server name the apps show." }),
    id: id("sv").openapi({ description: "Stable for this server; tells two servers with the same name apart." }),
    product: z
      .enum(["catodi", "catodi-music"])
      .openapi({ description: "Which app this server is for: the apps offer only their own product's servers." }),
  })
  .openapi("Hello");

export const health = createRoute({
  method: "get",
  path: "/api/v1/health",
  operationId: "getHealth",
  tags: ["system"],
  summary: "Liveness check",
  responses: { 200: json(Health, "The server is up.") },
});

export const version = createRoute({
  method: "get",
  path: "/api/v1/version",
  operationId: "getVersion",
  tags: ["system"],
  summary: "Server version, the oldest app it accepts, and the worker protocol",
  responses: { 200: json(Version, "Version information.") },
});

export const hello = createRoute({
  method: "get",
  path: "/api/v1/hello",
  operationId: "getHello",
  tags: ["system"],
  summary: "Name, server ID and product only, no auth, for the apps to find and check a server",
  responses: { 200: json(Hello, "Who this server is.") },
});

export const licences = createRoute({
  method: "get",
  path: NOTICES_PATH,
  operationId: "getLicences",
  tags: ["system"],
  summary: "The licences of this server: Catodi's own (AGPL-3.0 and its store permission) and every third party's",
  responses: { 200: { description: "Plain text.", content: { "text/plain": { schema: z.string() } } } },
});

export const openapi = createRoute({
  method: "get",
  path: "/api/v1/openapi.json",
  operationId: "getOpenapi",
  tags: ["system"],
  summary: "This contract as OpenAPI 3.1",
  responses: { 200: json(z.looseObject({}), "The OpenAPI document.") },
});
