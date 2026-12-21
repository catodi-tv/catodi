ALTER TABLE "job" ADD COLUMN "priority" integer;--> statement-breakpoint
CREATE INDEX "play_state_item" ON "play_state" USING btree ("item_id");