CREATE TABLE "version_pick" (
	"profile_id" text NOT NULL,
	"title_id" text NOT NULL,
	"version_id" text NOT NULL,
	CONSTRAINT "version_pick_profile_id_title_id_pk" PRIMARY KEY("profile_id","title_id")
);
--> statement-breakpoint
ALTER TABLE "version_pick" ADD CONSTRAINT "version_pick_profile_id_profile_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."profile"("id") ON DELETE cascade ON UPDATE no action;