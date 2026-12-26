CREATE TABLE `tts_computers` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`name` text NOT NULL,
	`token_hash` text,
	`model` text,
	`voices` text DEFAULT '[]' NOT NULL,
	`program` text,
	`version` text,
	`created_at` integer NOT NULL,
	`last_seen_at` integer,
	`revoked_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `tts_computers_token` ON `tts_computers` (`token_hash`);--> statement-breakpoint
ALTER TABLE `agent_conversions` ADD `adopted` integer DEFAULT false NOT NULL;