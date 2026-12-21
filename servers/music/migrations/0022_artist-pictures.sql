CREATE TABLE "artist_art" (
	"artist_id" text PRIMARY KEY NOT NULL,
	"version" text NOT NULL,
	"seed_color" text
);
--> statement-breakpoint
ALTER TABLE "artist_info" ADD COLUMN "photo_path" text;--> statement-breakpoint
ALTER TABLE "artist_info" ADD COLUMN "photo_author" text;--> statement-breakpoint
ALTER TABLE "artist_info" ADD COLUMN "photo_license" text;--> statement-breakpoint
ALTER TABLE "artist_info" ADD COLUMN "photo_url" text;--> statement-breakpoint
ALTER TABLE "artist" ADD COLUMN "image_path" text;