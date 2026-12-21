// Catodi's HTTP contract: zod schemas and route definitions, one folder per area (core/, video/, music/). Each
// server mounts the routes it serves; tools/contract turns them into its openapi.json and the client's types.
export * as access from "./core/access.ts";
export * as audit from "./core/audit.ts";
export * as backup from "./core/backup.ts";
export { ADMIN, admin, MCP_EXEMPT } from "./core/common.ts";
export * as files from "./core/files.ts";
export * as identity from "./core/identity.ts";
export * as jobs from "./core/jobs.ts";
export * as mail from "./core/mail.ts";
export * as mcp from "./core/mcp.ts";
export * as oauth from "./core/oauth.ts";
export * as profiles from "./core/profiles.ts";
export * as requests from "./core/requests.ts";
export * as settings from "./core/settings.ts";
export * as share from "./core/share.ts";
export * as system from "./core/system.ts";
export * as catalog from "./video/catalog.ts";
export * as videoCommon from "./video/common.ts";
export * as downloads from "./video/downloads.ts";
export * as guest from "./video/guest.ts";
export * as health from "./video/health.ts";
export * as lists from "./video/lists.ts";
export * as people from "./video/people.ts";
export * as playback from "./video/playback.ts";
export * as playbackReports from "./video/playback-reports.ts";
export * as remote from "./video/remote.ts";
export * as screens from "./video/screens.ts";
export * as search from "./video/search.ts";
