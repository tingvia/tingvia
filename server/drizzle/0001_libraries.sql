CREATE TABLE `libraries` (
	`id` text PRIMARY KEY NOT NULL,
	`path` text NOT NULL,
	`name` text NOT NULL,
	`depth` integer DEFAULT 1 NOT NULL,
	`from_env` integer DEFAULT false NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`status` text DEFAULT 'idle' NOT NULL,
	`status_message` text,
	`last_scan_at` integer,
	`last_scan` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `libraries_path` ON `libraries` (`path`);--> statement-breakpoint
CREATE TABLE `library_files` (
	`id` text PRIMARY KEY NOT NULL,
	`library_id` text NOT NULL,
	`rel_path` text NOT NULL,
	`size` integer NOT NULL,
	`mtime_ms` integer NOT NULL,
	`dev_ino` text,
	`work_id` text,
	`episode_id` text,
	`missing_since` integer,
	`probed_at` integer,
	`duration` real,
	`chapters` text,
	`meta_title` text,
	`meta_author` text,
	`meta_album` text,
	`has_artwork` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `library_files_path` ON `library_files` (`library_id`,`rel_path`);--> statement-breakpoint
ALTER TABLE `episodes` ADD `library_key` text;--> statement-breakpoint
ALTER TABLE `works` ADD `origin` text DEFAULT 'upload' NOT NULL;--> statement-breakpoint
ALTER TABLE `works` ADD `library_id` text;--> statement-breakpoint
ALTER TABLE `works` ADD `library_path` text;--> statement-breakpoint
ALTER TABLE `works` ADD `overrides` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `works` ADD `hidden_at` integer;--> statement-breakpoint
CREATE INDEX `works_library` ON `works` (`library_id`);