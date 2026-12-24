CREATE TABLE "discover_ref" (
	"subject" text PRIMARY KEY NOT NULL,
	"imdb_id" text,
	"name" text,
	"released" text,
	"cinema" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"home" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"checked_at" timestamp with time zone NOT NULL
);
