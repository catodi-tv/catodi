CREATE INDEX "album_search_trgm" ON "album" USING gin ((' ' || "search" || ' ') gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "artist_mbid" ON "artist" USING btree ("mbid");--> statement-breakpoint
CREATE INDEX "artist_search_trgm" ON "artist" USING gin ((' ' || "search" || ' ') gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "track_mbid" ON "track" USING btree ("mbid");--> statement-breakpoint
CREATE INDEX "track_search_trgm" ON "track" USING gin ((' ' || "search" || ' ') gin_trgm_ops);