-- A promotional banner can open an offer instead of a product. Exactly one of the two is
-- set, which the API enforces. Like the product link, the offer link removes the banner
-- if its offer is deleted, so no advert is left pointing at nothing.
ALTER TABLE `promotional_banners` MODIFY COLUMN `product_id` int;--> statement-breakpoint
ALTER TABLE `promotional_banners` ADD `offer_id` int;--> statement-breakpoint
ALTER TABLE `promotional_banners` ADD CONSTRAINT `promotional_banners_offer_id_offers_id_fk` FOREIGN KEY (`offer_id`) REFERENCES `offers`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `promotional_banners_offer_idx` ON `promotional_banners` (`offer_id`);
