CREATE TABLE "media_chapter" (
	"file_id" text NOT NULL,
	"idx" smallint NOT NULL,
	"start_ms" integer NOT NULL,
	"end_ms" integer NOT NULL,
	"title" text NOT NULL,
	CONSTRAINT "media_chapter_file_id_idx_pk" PRIMARY KEY("file_id","idx")
);
--> statement-breakpoint
ALTER TABLE "media_chapter" ADD CONSTRAINT "media_chapter_file_id_media_file_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."media_file"("id") ON DELETE cascade ON UPDATE no action;