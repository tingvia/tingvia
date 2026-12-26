CREATE TABLE `book_contents` (
	`document_asset_id` text PRIMARY KEY NOT NULL,
	`key` text NOT NULL,
	`chapters` text
);
--> statement-breakpoint
CREATE TABLE `generated_audio` (
	`asset_id` text PRIMARY KEY NOT NULL,
	`document_asset_id` text NOT NULL,
	`job_id` text NOT NULL,
	`chapter` integer DEFAULT 0 NOT NULL,
	`source_name` text NOT NULL,
	`model` text,
	`voice` text NOT NULL,
	`dir` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`asset_id`) REFERENCES `assets`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`document_asset_id`) REFERENCES `assets`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `generated_audio_document` ON `generated_audio` (`document_asset_id`);--> statement-breakpoint
CREATE TABLE `tts_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`document_asset_id` text NOT NULL,
	`source_id` text NOT NULL,
	`source_name` text NOT NULL,
	`model` text,
	`voice` text NOT NULL,
	`voice_name` text,
	`language` text,
	`status` text DEFAULT 'queued' NOT NULL,
	`phase` text,
	`done_chars` integer DEFAULT 0 NOT NULL,
	`total_chars` integer DEFAULT 0 NOT NULL,
	`done_chapters` integer DEFAULT 0 NOT NULL,
	`total_chapters` integer DEFAULT 0 NOT NULL,
	`chapters` text,
	`audio_seconds` real DEFAULT 0 NOT NULL,
	`run_chars` integer DEFAULT 0 NOT NULL,
	`run_ms` integer DEFAULT 0 NOT NULL,
	`error` text,
	`created_at` integer NOT NULL,
	`started_at` integer,
	`finished_at` integer,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`document_asset_id`) REFERENCES `assets`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `tts_jobs_status` ON `tts_jobs` (`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `tts_jobs_document` ON `tts_jobs` (`document_asset_id`);--> statement-breakpoint
ALTER TABLE `assets` ADD `origin` text DEFAULT 'library' NOT NULL;--> statement-breakpoint
ALTER TABLE `assets` ADD `scope` text DEFAULT 'episode' NOT NULL;--> statement-breakpoint
ALTER TABLE `assets` ADD `is_book` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `episodes` ADD `role` text DEFAULT 'item' NOT NULL;--> statement-breakpoint
ALTER TABLE `episodes` ADD `origin` text DEFAULT 'library' NOT NULL;--> statement-breakpoint
ALTER TABLE `episodes` ADD `text_document_id` text;--> statement-breakpoint
ALTER TABLE `episodes` ADD `text_href` text;--> statement-breakpoint
ALTER TABLE `episodes` ADD `text_chapter` integer;