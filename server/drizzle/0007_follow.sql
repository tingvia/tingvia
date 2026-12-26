CREATE TABLE `follow_files` (
	`asset_id` text PRIMARY KEY NOT NULL,
	`work_id` text NOT NULL,
	`audio_key` text NOT NULL,
	`text_key` text,
	`state` text DEFAULT 'waiting' NOT NULL,
	`heard_seconds` real DEFAULT 0 NOT NULL,
	`read_sentences` integer DEFAULT 0 NOT NULL,
	`matched_sentences` integer DEFAULT 0 NOT NULL,
	`spans` text DEFAULT '[]' NOT NULL,
	`version` text,
	`message` text,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`asset_id`) REFERENCES `assets`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `follow_files_work` ON `follow_files` (`work_id`);--> statement-breakpoint
CREATE TABLE `follow_jobs` (
	`work_id` text PRIMARY KEY NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`downloading` integer DEFAULT false NOT NULL,
	`run_seconds` real DEFAULT 0 NOT NULL,
	`run_ms` integer DEFAULT 0 NOT NULL,
	`error` text,
	`queued_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`work_id`) REFERENCES `works`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
ALTER TABLE `book_contents` ADD `language` text;