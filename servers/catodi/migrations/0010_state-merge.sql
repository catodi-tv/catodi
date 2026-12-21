CREATE TABLE "state_merge" (
	"source" text NOT NULL,
	"person" text NOT NULL,
	"kind" text NOT NULL,
	"key" text NOT NULL,
	"hash" text NOT NULL,
	"target" text,
	"fact" jsonb NOT NULL,
	"at" timestamp with time zone NOT NULL,
	CONSTRAINT "state_merge_source_person_kind_key_pk" PRIMARY KEY("source","person","kind","key")
);
--> statement-breakpoint
CREATE INDEX "state_merge_waiting" ON "state_merge" USING btree ("source","person") WHERE target is null;