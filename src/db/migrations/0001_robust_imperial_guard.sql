CREATE TABLE `caption_templates` (
	`name` text PRIMARY KEY NOT NULL,
	`caption` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `clips` ADD `normalize_audio` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `clips` ADD `shared_caption` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `posts` ADD `caption_override` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `renders` ADD `normalize_audio` integer DEFAULT false NOT NULL;
--> statement-breakpoint
-- Keep legacy posts byte-for-byte. Prefer the most common nonempty caption;
-- ties follow the editor's platform order. Mark the other captions as overrides.
UPDATE `clips` SET `shared_caption` = coalesce((
	SELECT `caption` FROM `posts`
	WHERE `posts`.`clip_id` = `clips`.`id` AND `caption` <> ''
	GROUP BY `caption`
	ORDER BY count(*) DESC, min(CASE `platform` WHEN 'youtube' THEN 0 WHEN 'tiktok' THEN 1 ELSE 2 END)
	LIMIT 1
), '');
--> statement-breakpoint
UPDATE `posts` SET `caption_override` = 1
WHERE `caption` <> (SELECT `shared_caption` FROM `clips` WHERE `clips`.`id` = `posts`.`clip_id`);
