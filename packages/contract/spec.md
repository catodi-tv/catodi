# Contract

Catodi's HTTP API as zod schemas and `@hono/zod-openapi` route definitions, one folder per area (`core/`, `video/`,
`music/`; Catodi Music imports its own as `@catodi/contract/music`). No handlers and no I/O here: servers mount the routes, apps import only types.

- Conventions: architecture §8 (`/api/v1/…`, kebab-case paths, camelCase JSON, problem+json errors). Every route
  has an `operationId` (camelCase verb + noun) and a tag.
- Admin routes carry `"x-catodi-admin": true`; `tools/mcp-coverage` then needs an MCP tool that lists the
  `operationId` in `covers`, or an `"x-catodi-mcp-exempt": "<reason>"` on the route.
- After a change, `bun run contract` regenerates the server's `openapi.json` and the client types.
