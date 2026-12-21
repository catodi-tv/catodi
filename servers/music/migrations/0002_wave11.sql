CREATE TABLE "music_follow" (
	"profile_id" text NOT NULL,
	"artist_id" text NOT NULL,
	"followed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "music_follow_profile_id_artist_id_pk" PRIMARY KEY("profile_id","artist_id")
);
--> statement-breakpoint
ALTER TABLE "request" ADD COLUMN "retried_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "music_follow" ADD CONSTRAINT "music_follow_profile_id_profile_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."profile"("id") ON DELETE cascade ON UPDATE no action;