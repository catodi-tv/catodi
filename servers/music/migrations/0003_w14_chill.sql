CREATE TABLE "music_playback_pref" (
	"person_id" text PRIMARY KEY NOT NULL,
	"levelling" text DEFAULT 'album' NOT NULL,
	"gapless" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
ALTER TABLE "music_playback_pref" ADD CONSTRAINT "music_playback_pref_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;