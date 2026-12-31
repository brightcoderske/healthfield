-- Goods brought back, and sales undone. The original sale is never changed: what was given back is
-- recorded beside it, on the day it happened, by whom and why.
CREATE TABLE `sale_returns` (
  `id` int AUTO_INCREMENT NOT NULL,
  `return_number` varchar(60) NOT NULL,
  `request_token` varchar(64) NOT NULL,
  `order_id` int NOT NULL,
  `kind` enum('RETURN','REVERSAL') NOT NULL,
  `branch_id` int NULL,
  `session_id` int NULL,
  `processed_by` int NOT NULL,
  `reason` varchar(500) NOT NULL,
  `refund_method` enum('CASH','MPESA','OTHER','NONE') NOT NULL,
  `refund_reference` varchar(120) NULL,
  `goods_amount` decimal(12,2) NOT NULL,
  `vat_amount` decimal(12,2) NOT NULL,
  `delivery_amount` decimal(12,2) NOT NULL,
  `total_amount` decimal(12,2) NOT NULL,
  `created_at` timestamp NOT NULL DEFAULT (now()),
  CONSTRAINT `sale_returns_id` PRIMARY KEY(`id`),
  CONSTRAINT `sale_returns_token_unique` UNIQUE(`request_token`),
  CONSTRAINT `sale_returns_order_fk` FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`),
  CONSTRAINT `sale_returns_branch_fk` FOREIGN KEY (`branch_id`) REFERENCES `branches`(`id`),
  CONSTRAINT `sale_returns_session_fk` FOREIGN KEY (`session_id`) REFERENCES `pos_sessions`(`id`),
  CONSTRAINT `sale_returns_user_fk` FOREIGN KEY (`processed_by`) REFERENCES `users`(`id`)
);--> statement-breakpoint
CREATE INDEX `sale_returns_created_idx` ON `sale_returns` (`created_at`);--> statement-breakpoint
CREATE TABLE `sale_return_items` (
  `id` int AUTO_INCREMENT NOT NULL,
  `return_id` int NOT NULL,
  `order_item_id` int NOT NULL,
  `product_id` int NULL,
  `product_name` varchar(220) NOT NULL,
  `quantity` int NOT NULL,
  `amount` decimal(12,2) NOT NULL,
  `unit_cost` decimal(12,2) NULL,
  `restocked` boolean NOT NULL DEFAULT false,
  CONSTRAINT `sale_return_items_id` PRIMARY KEY(`id`),
  CONSTRAINT `sale_return_items_return_fk` FOREIGN KEY (`return_id`) REFERENCES `sale_returns`(`id`) ON DELETE CASCADE,
  CONSTRAINT `sale_return_items_item_fk` FOREIGN KEY (`order_item_id`) REFERENCES `order_items`(`id`),
  CONSTRAINT `sale_return_items_product_fk` FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON DELETE SET NULL
);--> statement-breakpoint
-- Sales entered after the day they were made. orders.transacted_at is the day of the sale;
-- entered_at here is when it was typed in. The cash is part of a drawer only when it was put in one.
CREATE TABLE `pos_backdated_sales` (
  `order_id` int NOT NULL,
  `entered_by` int NOT NULL,
  `entered_at` timestamp NOT NULL DEFAULT (now()),
  `reason` varchar(300) NOT NULL,
  `cash_session_id` int NULL,
  `cash_amount` decimal(12,2) NOT NULL DEFAULT '0',
  CONSTRAINT `pos_backdated_sales_order` PRIMARY KEY(`order_id`),
  CONSTRAINT `pos_backdated_sales_order_fk` FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`) ON DELETE CASCADE,
  CONSTRAINT `pos_backdated_sales_user_fk` FOREIGN KEY (`entered_by`) REFERENCES `users`(`id`),
  CONSTRAINT `pos_backdated_sales_session_fk` FOREIGN KEY (`cash_session_id`) REFERENCES `pos_sessions`(`id`)
);--> statement-breakpoint
-- Till reports came with "Use point of sale" and now have a permission of their own.
-- Everyone who could open them keeps them; the owner can take them away per account.
INSERT IGNORE INTO `staff_permissions` (`user_id`, `permission`, `granted_by`)
SELECT `user_id`, 'SALES_REPORTS_VIEW', NULL FROM `staff_permissions` AS `held` WHERE `held`.`permission` = 'POS_USE';
