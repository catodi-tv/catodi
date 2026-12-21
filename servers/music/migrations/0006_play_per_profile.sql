ALTER TABLE "music_play" ADD COLUMN "profile_id" text;--> statement-breakpoint
ALTER TABLE "music_play" ADD COLUMN "seq" bigint NOT NULL GENERATED ALWAYS AS IDENTITY (sequence name "music_play_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1);--> statement-breakpoint
-- The cursor held the last play's start time in ms (~1.7e12) before; seq starts at 1. Without this the scrobbler
-- would wait for ~1.7e12 plays. With it, every listen stored so far counts as already taken into the outbox.
UPDATE "music_scrobble_cursor" SET "seq" = (SELECT coalesce(max("seq"), 0) FROM "music_play");--> statement-breakpoint
ALTER TABLE "music_play" ADD CONSTRAINT "music_play_profile_id_profile_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."profile"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "music_play_seq" ON "music_play" USING btree ("seq");