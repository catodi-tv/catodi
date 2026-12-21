-- Artists looked up before artist photos (0022) wait up to 30 days for their next refresh: ask them again now, so
-- their Commons photo comes with the next enrichment runs (MUS-3).
UPDATE "enrich_item" SET "next_at" = to_timestamp(0) WHERE "kind" = 'artist' AND "status" = 'done' AND "ref_id" IN (SELECT "artist_id" FROM "artist_info" WHERE "photo_path" IS NULL);
