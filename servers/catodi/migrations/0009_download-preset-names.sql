-- Downloads: the presets were renamed (APP-68): high is now lower, medium hd, low sd.
UPDATE "download" SET "preset" = CASE "preset" WHEN 'high' THEN 'lower' WHEN 'medium' THEN 'hd' ELSE 'sd' END WHERE "preset" IN ('high', 'medium', 'low');--> statement-breakpoint
UPDATE "download_file" SET "preset" = CASE "preset" WHEN 'high' THEN 'lower' WHEN 'medium' THEN 'hd' ELSE 'sd' END WHERE "preset" IN ('high', 'medium', 'low');
