CREATE TABLE `agent_conversions` (
	`job_id` text PRIMARY KEY NOT NULL,
	`token_id` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`token_id`) REFERENCES `agent_tokens`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `agent_tokens` (
	`id` text PRIMARY KEY NOT NULL,
	`client` text DEFAULT 'other' NOT NULL,
	`name` text,
	`token_hash` text NOT NULL,
	`permissions` text DEFAULT '[]' NOT NULL,
	`created_at` integer NOT NULL,
	`last_used_at` integer,
	`revoked_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_tokens_hash` ON `agent_tokens` (`token_hash`);--> statement-breakpoint
CREATE TABLE `change_batches` (
	`id` text PRIMARY KEY NOT NULL,
	`token_id` text NOT NULL,
	`title` text NOT NULL,
	`note` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`token_id`) REFERENCES `agent_tokens`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `change_batches_updated` ON `change_batches` (`updated_at`);--> statement-breakpoint
CREATE TABLE `change_entries` (
	`seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`batch_id` text,
	`work_id` text NOT NULL,
	`work_title` text NOT NULL,
	`field` text NOT NULL,
	`before` text,
	`after` text,
	`had_override` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL,
	`undone_at` integer,
	FOREIGN KEY (`batch_id`) REFERENCES `change_batches`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `change_entries_batch` ON `change_entries` (`batch_id`,`seq`);--> statement-breakpoint
CREATE INDEX `change_entries_work` ON `change_entries` (`work_id`,`field`);--> statement-breakpoint
CREATE TABLE `document_links` (
	`document_asset_id` text PRIMARY KEY NOT NULL,
	`target_work_id` text NOT NULL,
	`source_work_id` text NOT NULL,
	`active` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `document_links_target` ON `document_links` (`target_work_id`);--> statement-breakpoint
CREATE INDEX `document_links_source` ON `document_links` (`source_work_id`);