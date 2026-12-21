CREATE TABLE "playback_setting" (
	"person_id" text PRIMARY KEY NOT NULL,
	"intro" text DEFAULT 'button' NOT NULL,
	"recap" text DEFAULT 'button' NOT NULL,
	"credits" text DEFAULT 'button' NOT NULL,
	"autoplay_next_seconds" integer DEFAULT 10 NOT NULL,
	"still_watching_after" integer DEFAULT 3 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "home_rows" (
	"profile_id" text PRIMARY KEY NOT NULL,
	"rows" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "collection" ADD COLUMN "parts" jsonb;--> statement-breakpoint
ALTER TABLE "home_rows" ADD CONSTRAINT "home_rows_profile_id_profile_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."profile"("id") ON DELETE cascade ON UPDATE no action;