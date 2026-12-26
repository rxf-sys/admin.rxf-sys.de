CREATE TABLE `entity_identifiers` (
	`entity_id` integer NOT NULL,
	`identifier` text NOT NULL,
	PRIMARY KEY(`entity_id`, `identifier`),
	FOREIGN KEY (`entity_id`) REFERENCES `entities`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `entity_identifiers_identifier` ON `entity_identifiers` (`identifier`);