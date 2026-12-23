CREATE TABLE `action_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`instance_id` text NOT NULL,
	`action_id` text NOT NULL,
	`entity_id` integer,
	`target_name` text,
	`user_id` integer,
	`status` text NOT NULL,
	`progress` integer DEFAULT 0 NOT NULL,
	`error_code` text,
	`message` text,
	`started_at` integer NOT NULL,
	`finished_at` integer,
	FOREIGN KEY (`instance_id`) REFERENCES `plugin_instances`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`entity_id`) REFERENCES `entities`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `action_runs_instance_started` ON `action_runs` (`instance_id`,`started_at`);--> statement-breakpoint
CREATE INDEX `action_runs_status` ON `action_runs` (`status`);--> statement-breakpoint
ALTER TABLE `plugin_instances` ADD `actions_json` text DEFAULT '[]' NOT NULL;