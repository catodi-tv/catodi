ALTER TABLE "album_info" ADD COLUMN "genres" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "artist_info" ADD COLUMN "genres" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "track_genre" ADD COLUMN "filled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- What was looked up before this version has no genres yet, and albums that were not found have a better search now:
-- asked again soon, after everything new (albums 100, artists 110). First the artists and albums of songs without a
-- genre, then artists that were not found (an album found meanwhile may say who they are).
UPDATE "enrich_item" SET "status" = 'queued', "next_at" = to_timestamp(0), "priority" = 111 WHERE "kind" = 'artist' AND "status" = 'done' AND "ref_id" IN (
  SELECT ta."artist_id" FROM "track_artist" ta WHERE ta."role" = 'main' AND NOT EXISTS (SELECT 1 FROM "track_genre" tg WHERE tg."track_id" = ta."track_id")
  UNION SELECT aa."artist_id" FROM "album_artist" aa JOIN "track" t ON t."album_id" = aa."album_id" WHERE NOT EXISTS (SELECT 1 FROM "track_genre" tg WHERE tg."track_id" = t."id"));--> statement-breakpoint
UPDATE "enrich_item" SET "status" = 'queued', "next_at" = to_timestamp(0), "priority" = 112 WHERE "kind" = 'album' AND ("status" = 'none' OR ("status" = 'done' AND "ref_id" IN (
  SELECT t."album_id" FROM "track" t WHERE NOT EXISTS (SELECT 1 FROM "track_genre" tg WHERE tg."track_id" = t."id"))));--> statement-breakpoint
UPDATE "enrich_item" SET "status" = 'queued', "next_at" = to_timestamp(0), "priority" = 113 WHERE "kind" = 'artist' AND "status" = 'none';
