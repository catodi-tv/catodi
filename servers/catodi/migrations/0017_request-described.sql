-- Request targets now point at a request service (D-row 7 Dec 2026): the old ones named the backend itself, so they
-- go (pre-v1). Their approved and processing requests fail with request.target-removed and stay.
UPDATE "request" SET "status" = 'failed', "detail_code" = 'request.target-removed', "detail_message" = NULL, "updated_at" = now() WHERE "status" IN ('approved', 'processing') AND "target_id" IS NOT NULL;--> statement-breakpoint
DELETE FROM "request_target";--> statement-breakpoint
ALTER TABLE "request_target" ADD COLUMN "described" jsonb;
