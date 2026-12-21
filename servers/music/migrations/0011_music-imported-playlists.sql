ALTER TYPE "public"."music_playlist_kind" ADD VALUE 'imported';--> statement-breakpoint
ALTER TABLE "music_playlist" ALTER COLUMN "owner_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "music_playlist" ADD COLUMN "library_id" text;--> statement-breakpoint
ALTER TABLE "music_playlist" ADD COLUMN "source_path" text;--> statement-breakpoint
ALTER TABLE "music_playlist" ADD COLUMN "skipped" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "music_playlist" ADD CONSTRAINT "music_playlist_library_id_library_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."library"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "music_playlist_library" ON "music_playlist" USING btree ("library_id");--> statement-breakpoint
ALTER TABLE "music_playlist" ADD CONSTRAINT "music_playlist_source_path_unique" UNIQUE("source_path");