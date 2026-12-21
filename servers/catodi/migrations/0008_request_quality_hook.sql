ALTER TABLE "request" ADD COLUMN "quality" text DEFAULT 'hd' NOT NULL;--> statement-breakpoint
ALTER TABLE "request_target" ADD COLUMN "hook_base" text;--> statement-breakpoint
ALTER TABLE "request_target" ADD COLUMN "hook_connected_at" timestamp with time zone;