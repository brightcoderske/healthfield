-- Phones and browsers a customer has allowed to receive order and prescription notifications.
CREATE TABLE `push_devices` (
  `id` int AUTO_INCREMENT NOT NULL,
  `user_id` int NOT NULL,
  `session_hash` varchar(64) NOT NULL,
  `endpoint_hash` varchar(64) NOT NULL,
  `endpoint` varchar(1000) NOT NULL,
  `p256dh` varchar(200) NOT NULL,
  `auth` varchar(100) NOT NULL,
  `created_at` timestamp NOT NULL DEFAULT (now()),
  CONSTRAINT `push_devices_id` PRIMARY KEY(`id`),
  CONSTRAINT `push_devices_endpoint_unique` UNIQUE(`endpoint_hash`),
  CONSTRAINT `push_devices_user_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE
);--> statement-breakpoint
CREATE INDEX `push_devices_session_idx` ON `push_devices` (`session_hash`);--> statement-breakpoint
-- One row: the key pair that proves a notification comes from this pharmacy. Made on first use.
CREATE TABLE `push_keys` (
  `id` int NOT NULL,
  `public_key` varchar(200) NOT NULL,
  `private_key` varchar(100) NOT NULL,
  CONSTRAINT `push_keys_id` PRIMARY KEY(`id`)
);
