ALTER TABLE `users` MODIFY COLUMN `last_login_at` timestamp NULL DEFAULT NULL;--> statement-breakpoint
UPDATE `users` SET `last_login_at` = NULL WHERE `last_login_at` IS NOT NULL AND CAST(`last_login_at` AS CHAR) LIKE '0000-00-00%';--> statement-breakpoint
ALTER TABLE `users` MODIFY COLUMN `terms_accepted_at` timestamp NULL DEFAULT NULL;--> statement-breakpoint
UPDATE `users` SET `terms_accepted_at` = NULL WHERE `terms_accepted_at` IS NOT NULL AND CAST(`terms_accepted_at` AS CHAR) LIKE '0000-00-00%';--> statement-breakpoint
ALTER TABLE `users` MODIFY COLUMN `marketing_consent_at` timestamp NULL DEFAULT NULL;--> statement-breakpoint
UPDATE `users` SET `marketing_consent_at` = NULL WHERE `marketing_consent_at` IS NOT NULL AND CAST(`marketing_consent_at` AS CHAR) LIKE '0000-00-00%';
