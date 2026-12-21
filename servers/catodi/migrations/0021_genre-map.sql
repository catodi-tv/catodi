-- VAPP-1: TMDB's merged series genres as the film genres they merge, in place and in order, duplicates dropped
-- (products/video/catalog/tmdb.ts `filmGenres`): titles and smart-list filters.
UPDATE "title" t SET "genre_ids" = (
  SELECT coalesce(jsonb_agg(x.g ORDER BY x.o), '[]'::jsonb) FROM (
    SELECT m.g, min(e.o * 10 + m.o) AS o
    FROM jsonb_array_elements_text(t."genre_ids") WITH ORDINALITY e(v, o)
    CROSS JOIN LATERAL unnest(CASE e.v WHEN '10759' THEN ARRAY[28, 12] WHEN '10765' THEN ARRAY[878, 14]
      WHEN '10768' THEN ARRAY[10752] WHEN '10762' THEN ARRAY[10751] ELSE ARRAY[e.v::int] END) WITH ORDINALITY m(g, o)
    GROUP BY m.g) x)
WHERE t."genre_ids" @> '[10759]' OR t."genre_ids" @> '[10765]' OR t."genre_ids" @> '[10768]' OR t."genre_ids" @> '[10762]';
--> statement-breakpoint
UPDATE "list" l SET "filter" = jsonb_set(l."filter", '{genres}', (
  SELECT coalesce(jsonb_agg(x.g::text ORDER BY x.o), '[]'::jsonb) FROM (
    SELECT m.g, min(e.o * 10 + m.o) AS o
    FROM jsonb_array_elements_text(l."filter" -> 'genres') WITH ORDINALITY e(v, o)
    CROSS JOIN LATERAL unnest(CASE e.v WHEN '10759' THEN ARRAY[28, 12] WHEN '10765' THEN ARRAY[878, 14]
      WHEN '10768' THEN ARRAY[10752] WHEN '10762' THEN ARRAY[10751] ELSE ARRAY[e.v::int] END) WITH ORDINALITY m(g, o)
    GROUP BY m.g) x))
WHERE jsonb_typeof(l."filter" -> 'genres') = 'array' AND l."filter" -> 'genres' ?| ARRAY['10759', '10765', '10768', '10762'];
