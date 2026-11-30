CREATE TABLE `accounts` (
	`platform` text PRIMARY KEY NOT NULL,
	`sealed` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `attempts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`post_id` text NOT NULL,
	`at` integer NOT NULL,
	`message` text NOT NULL,
	FOREIGN KEY (`post_id`) REFERENCES `posts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `post_attempt` ON `attempts` (`post_id`,`at`);--> statement-breakpoint
CREATE TABLE `clips` (
	`id` text PRIMARY KEY NOT NULL,
	`sha256` text NOT NULL,
	`original_name` text NOT NULL,
	`duration` real NOT NULL,
	`width` integer NOT NULL,
	`height` integer NOT NULL,
	`fps` real NOT NULL,
	`preset` text DEFAULT 'blur_fit' NOT NULL,
	`crop_x` real DEFAULT 0.5 NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`approved_version` integer,
	`rejected_at` integer,
	`original_purged_at` integer,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `clips_sha256_unique` ON `clips` (`sha256`);--> statement-breakpoint
CREATE TABLE `jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`ref_id` text NOT NULL,
	`not_before` integer NOT NULL,
	`lease_owner` text,
	`lease_token` text,
	`lease_until` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `job_target` ON `jobs` (`kind`,`ref_id`);--> statement-breakpoint
CREATE INDEX `job_due` ON `jobs` (`kind`,`not_before`);--> statement-breakpoint
CREATE TABLE `oauth_states` (
	`token` text PRIMARY KEY NOT NULL,
	`platform` text NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `posts` (
	`id` text PRIMARY KEY NOT NULL,
	`clip_id` text NOT NULL,
	`platform` text NOT NULL,
	`title` text DEFAULT '' NOT NULL,
	`caption` text DEFAULT '' NOT NULL,
	`options` text DEFAULT '{}' NOT NULL,
	`render_id` text,
	`scheduled_at` integer,
	`status` text DEFAULT 'draft' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`remote_ref` text,
	`url` text,
	`error` text,
	`note` text,
	`processing_since` integer,
	`published_at` integer,
	`account_id` text,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`clip_id`) REFERENCES `clips`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`render_id`) REFERENCES `renders`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `post_platform` ON `posts` (`clip_id`,`platform`);--> statement-breakpoint
CREATE INDEX `post_schedule` ON `posts` (`scheduled_at`);--> statement-breakpoint
CREATE TABLE `renders` (
	`id` text PRIMARY KEY NOT NULL,
	`clip_id` text NOT NULL,
	`version` integer NOT NULL,
	`preset` text NOT NULL,
	`crop_x` real NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`encoder` text,
	`size` integer,
	`sha256` text,
	`failure` text,
	`purged_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`clip_id`) REFERENCES `clips`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `render_version` ON `renders` (`clip_id`,`version`);--> statement-breakpoint
CREATE TABLE `settings` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `uploads` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`size` integer NOT NULL,
	`fingerprint` text,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uploads_fingerprint_unique` ON `uploads` (`fingerprint`);--> statement-breakpoint
CREATE TABLE `workers` (
	`name` text PRIMARY KEY NOT NULL,
	`seen_at` integer DEFAULT 0 NOT NULL
);
