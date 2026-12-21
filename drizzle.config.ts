// drizzle-kit reads the Drizzle schema of one server (SERVER=catodi|music) and writes its SQL migrations next to it
// (architecture §14, D25). Run through `bun run migration`, never by hand. tools/migration's test fails when these
// globs and the server's modules disagree.
import { defineConfig } from "drizzle-kit";

const music = process.env.SERVER === "music";
const server = music ? "music" : "catodi";
// The music server has no worker module, so no worker tables.
const core = music ? ["core/*/schema.ts", "core/kernel/*/schema.ts"] : ["core/*/schema.ts", "core/*/*/schema.ts"];

export default defineConfig({
  dialect: "postgresql",
  schema: [...core, music ? "products/music/*/schema.ts" : "products/video/*/schema.ts"],
  out: process.env.MIGRATIONS_OUT ?? `servers/${server}/migrations`,
});
