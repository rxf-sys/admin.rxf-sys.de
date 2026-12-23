CREATE TABLE `alert_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`ts` integer NOT NULL,
	`type` text NOT NULL,
	`rule_id` text,
	`rule_name` text,
	`rule_origin` text NOT NULL,
	`severity` text NOT NULL,
	`instance_name` text NOT NULL,
	`target_name` text NOT NULL,
	`user_id` integer,
	FOREIGN KEY (`rule_id`) REFERENCES `alert_rules`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `alert_events_ts` ON `alert_events` (`ts`);--> statement-breakpoint
CREATE TABLE `alert_rules` (
	`id` text PRIMARY KEY NOT NULL,
	`origin` text NOT NULL,
	`name` text,
	`enabled` integer NOT NULL,
	`severity` text NOT NULL,
	`instance_id` text,
	`config_json` text NOT NULL,
	FOREIGN KEY (`instance_id`) REFERENCES `plugin_instances`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `alert_state` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`rule_id` text NOT NULL,
	`instance_id` text NOT NULL,
	`entity_id` integer,
	`target_name` text NOT NULL,
	`state` text NOT NULL,
	`since` integer NOT NULL,
	`acknowledged_at` integer,
	`acknowledged_by` integer,
	FOREIGN KEY (`rule_id`) REFERENCES `alert_rules`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`instance_id`) REFERENCES `plugin_instances`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`acknowledged_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `alert_state_rule_entity` ON `alert_state` (`rule_id`,`entity_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `alert_state_rule_instance` ON `alert_state` (`rule_id`,`instance_id`) WHERE "alert_state"."entity_id" is null;--> statement-breakpoint
CREATE INDEX `alert_state_instance` ON `alert_state` (`instance_id`);