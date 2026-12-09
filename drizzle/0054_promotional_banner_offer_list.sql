CREATE TABLE `promotional_banner_offers` (
	`id` int AUTO_INCREMENT NOT NULL,
	`banner_id` int NOT NULL,
	`offer_id` int NOT NULL,
	`display_order` int NOT NULL DEFAULT 0,
	CONSTRAINT `promotional_banner_offers_id` PRIMARY KEY(`id`),
	CONSTRAINT `promotional_banner_offer_unique` UNIQUE(`banner_id`,`offer_id`)
);
--> statement-breakpoint
ALTER TABLE `promotional_banner_offers` ADD CONSTRAINT `promotional_banner_offers_banner_fk` FOREIGN KEY (`banner_id`) REFERENCES `promotional_banners`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `promotional_banner_offers` ADD CONSTRAINT `promotional_banner_offers_offer_fk` FOREIGN KEY (`offer_id`) REFERENCES `offers`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `promotional_banner_offers_offer_idx` ON `promotional_banner_offers` (`offer_id`);--> statement-breakpoint
INSERT INTO `promotional_banner_offers` (`banner_id`, `offer_id`, `display_order`) SELECT `id`, `offer_id`, 0 FROM `promotional_banners` WHERE `offer_id` IS NOT NULL;--> statement-breakpoint
ALTER TABLE `promotional_banners` DROP FOREIGN KEY `promotional_banners_offer_id_offers_id_fk`;
