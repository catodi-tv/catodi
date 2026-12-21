// The kernel's own declarations. Every server lists `kernelModule` first.
import { kernelErrors } from "./errors.ts";
import { defineEnv, defineModule } from "./module.ts";

export const DATABASE_URL = defineEnv({
  name: "DATABASE_URL",
  default: "postgres://postgres@postgres/catodi",
  reason: "Only for a Postgres outside the bundled compose file; the default reaches the bundled one.",
  effect: "The Postgres database the server uses. Read once at start.",
  secret: true,
});

export const CATODI_DATA = defineEnv({
  name: "CATODI_DATA",
  default: "/data",
  reason: "Only when the data volume is mounted somewhere else; the bundled compose file mounts it at /data.",
  effect: "Folder for the server's own files (the tokenbox key). Read once at start.",
});

export const CATODI_RESET_ON_SCHEMA_CHANGE = defineEnv({
  name: "CATODI_RESET_ON_SCHEMA_CHANGE",
  default: "",
  reason:
    "Only for a staging or test server that follows every build, as the emergency option when a migration cannot " +
    "express a change (D25). Never on a household server: its data stays and migrations carry it forward.",
  effect:
    "When set to 1, a Catodi database whose migrations do not fit this version's (a changed or unknown migration, or " +
    "tables that differ from the baseline) is wiped and created anew at start, with a warning in the log. A " +
    "database without Catodi's mark is still refused. Normal schema changes never need it. Read once at start.",
});

export const CATODI_MIGRATIONS = defineEnv({
  name: "CATODI_MIGRATIONS",
  default: "",
  reason: "Only for a custom image layout; the server finds the migrations folder shipped next to it by itself.",
  effect:
    "Folder of SQL migrations the server applies at start. Empty: the tables are created from the Drizzle schema, " +
    "which only tests do. Read once at start.",
});

export const kernelModule = defineModule({
  id: "core.kernel",
  env: [DATABASE_URL, CATODI_DATA, CATODI_RESET_ON_SCHEMA_CHANGE, CATODI_MIGRATIONS],
  errors: Object.values(kernelErrors),
});
