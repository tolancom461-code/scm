CREATE TABLE `pm_work_orders` (
	`id` int AUTO_INCREMENT NOT NULL,
	`number` varchar(50) NOT NULL,
	`project_id` int NOT NULL,
	`project_number` varchar(50) NOT NULL,
	`project_name` varchar(255) NOT NULL,
	`root_task_id` int NOT NULL,
	`root_task_name` varchar(255) NOT NULL,
	`kind` varchar(16) NOT NULL,
	`original_number` varchar(50),
	`issued_by` int NOT NULL,
	`issued_at` timestamp NOT NULL DEFAULT (now()),
	`snapshot` json NOT NULL,
	CONSTRAINT `pm_work_orders_id` PRIMARY KEY(`id`),
	CONSTRAINT `pm_work_orders_number_unique` UNIQUE(`number`)
);
--> statement-breakpoint
CREATE TABLE `pm_work_order_tasks` (
	`task_id` int NOT NULL,
	`order_id` int NOT NULL,
	CONSTRAINT `pm_work_order_tasks_task_id` PRIMARY KEY(`task_id`)
);
--> statement-breakpoint
ALTER TABLE `pm_work_orders` ADD CONSTRAINT `pm_work_orders_project_id_pm_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `pm_projects`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `pm_work_orders` ADD CONSTRAINT `pm_work_orders_issued_by_users_id_fk` FOREIGN KEY (`issued_by`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `pm_work_order_tasks` ADD CONSTRAINT `pm_work_order_tasks_order_id_pm_work_orders_id_fk` FOREIGN KEY (`order_id`) REFERENCES `pm_work_orders`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `pm_wo_project_idx` ON `pm_work_orders` (`project_id`,`id`);--> statement-breakpoint
CREATE INDEX `pm_wo_tasks_order_idx` ON `pm_work_order_tasks` (`order_id`);