CREATE TABLE `pm_requisition_pricing` (
	`requisition_id` int NOT NULL,
	`number` varchar(50) NOT NULL,
	`revision` int NOT NULL,
	`state` json NOT NULL,
	`cancelled` boolean NOT NULL DEFAULT false,
	`source_id` varchar(64),
	`next_at` timestamp,
	`lease_id` varchar(36),
	`error` varchar(500),
	`updated_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `pm_requisition_pricing_requisition_id` PRIMARY KEY(`requisition_id`)
);
--> statement-breakpoint
CREATE INDEX `pm_req_pricing_due_idx` ON `pm_requisition_pricing` (`next_at`);