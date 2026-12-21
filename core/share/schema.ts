// Guest links (spec.md "Guest links"): one row per active link; revoking deletes it. Nothing secret is stored: the
// link's MAC is derived from the share key and the ID again on every read.
import { person } from "@catodi/identity";
import { boolean, index, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const shareLink = pgTable(
  "share_link",
  {
    /** `sh_…` */
    id: text().primaryKey(),
    /** What a copy link shares (Catodi); null on a queue link (Catodi Music), which shares the sharer's queue. */
    copyId: text("copy_id"),
    itemId: text("item_id"),
    titleId: text("title_id"),
    /** The title (and episode) name and the copy's audio language when it was shared, for the lists. */
    name: text().notNull(),
    lang: text(),
    personId: text("person_id")
      .notNull()
      .references(() => person.id, { onDelete: "cascade" }),
    /**
     * The sharer's profile (a `pr_` ID) when it was made; null: the person's first. A queue link shares this profile's
     * queue. No foreign key (core.share does not need core.profiles): a deleted profile has no queue, so its link
     * shows nothing and the away sweep ends it.
     */
    profileId: text("profile_id"),
    singleUse: boolean("single_use").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("share_link_person").on(t.personId, t.expiresAt)],
);
