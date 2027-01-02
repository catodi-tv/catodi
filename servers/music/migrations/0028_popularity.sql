CREATE TABLE "music_popularity" (
	"id" text PRIMARY KEY NOT NULL,
	"mbid" text,
	"listeners" integer,
	"checked_at" timestamp with time zone NOT NULL
);
