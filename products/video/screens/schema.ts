// video.screens' table (spec.md "Home rows"): the rows each profile switched on or off and their order.
import { profile } from "@catodi/profiles";
import { jsonb, pgTable, text } from "drizzle-orm/pg-core";

export const homeRows = pgTable("home_rows", {
  profileId: text("profile_id")
    .primaryKey()
    .references(() => profile.id, { onDelete: "cascade" }),
  rows: jsonb().$type<{ key: string; on: boolean }[]>().notNull(),
});
