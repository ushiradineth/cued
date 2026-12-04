ALTER TABLE `clips` ADD `shared_title` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `caption_templates` ADD `title` text;--> statement-breakpoint
ALTER TABLE `posts` ADD `title_override` integer DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE `posts` SET `title_override` = true WHERE `title` <> '';
