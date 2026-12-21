ALTER TABLE "music_renderer" ADD COLUMN "used_at" timestamp with time zone;--> statement-breakpoint
-- Renderers the household named, put in a room, gave a MAC or someone favoured count as used; the rest (say a light
-- bridge an old search took for a speaker) are pruned once unseen for a day.
UPDATE "music_renderer" SET "used_at" = "updated_at" WHERE "name" IS NOT NULL OR "room" IS NOT NULL OR "wake_mac" IS NOT NULL OR EXISTS (SELECT 1 FROM "music_renderer_pref" p WHERE p."renderer_id" = "music_renderer"."id");
