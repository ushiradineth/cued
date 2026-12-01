CREATE TABLE `video_formats` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`layout` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `video_formats_name_unique` ON `video_formats` (`name`);--> statement-breakpoint
ALTER TABLE `caption_templates` ADD `youtube_title` text;--> statement-breakpoint
ALTER TABLE `clips` ADD `layout` text;--> statement-breakpoint
ALTER TABLE `renders` ADD `layout` text;