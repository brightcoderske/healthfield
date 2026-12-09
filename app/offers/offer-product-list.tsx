"use client";

import { ProductCard } from "@/app/product-card";
import type { Offer } from "./offer-data";

/**
 * The products of an offer that prices each of them separately ("each on offer"), as ordinary product
 * cards: picture, name (which opens the product), the offer price beside the normal one, and Add to
 * cart. Adding returns to this page, so a shopper can pick several without losing the list, and Back
 * from a product comes straight back here.
 */
export function OfferProductList({ offer }: { offer: Offer }) {
  const returnTo = `/offers/${encodeURIComponent(offer.slug)}`;
  return (
    <section className="approved-section offer-product-list" aria-label={`Products on offer: ${offer.title}`}>
      <div className="approved-title">
        <div>
          <h2>{offer.items.length} products on offer</h2>
          <small>Each at its own offer price. Add any of them to your cart.</small>
        </div>
      </div>
      <div className="approved-products catalogue-expanded">
        {offer.items.map((item) => (
          <ProductCard
            key={item.productId}
            product={{
              id: item.productId,
              name: item.name,
              imageUrl: item.imageUrl,
              price: item.normalPrice,
              discountPrice: item.offerPrice !== null && item.offerPrice < item.normalPrice ? item.offerPrice : null,
              prescriptionRequired: item.prescriptionRequired,
            }}
            returnTo={returnTo}
          />
        ))}
      </div>
    </section>
  );
}
