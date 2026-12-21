ALTER TABLE "share_link" ADD COLUMN "profile_id" text;--> statement-breakpoint
ALTER TABLE "music_queue" ADD COLUMN "profile_id" text;--> statement-breakpoint
UPDATE "music_queue" q SET "profile_id" = (SELECT p."id" FROM "profile" p WHERE p."person_id" = q."person_id" ORDER BY p."created_at", p."id" LIMIT 1);--> statement-breakpoint
DELETE FROM "music_queue" WHERE "profile_id" IS NULL;--> statement-breakpoint
ALTER TABLE "music_queue" DROP CONSTRAINT "music_queue_pkey";--> statement-breakpoint
ALTER TABLE "music_queue" ALTER COLUMN "profile_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "music_queue" ADD PRIMARY KEY ("profile_id");--> statement-breakpoint
ALTER TABLE "music_queue" ADD CONSTRAINT "music_queue_profile_id_profile_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."profile"("id") ON DELETE cascade ON UPDATE no action;
