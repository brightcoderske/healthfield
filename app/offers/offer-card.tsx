import { Tag } from "lucide-react";
import Link from "next/link";
import { OfferShareButton } from "./offer-share-button";
import { OfferItems } from "./offer-items";
import { OfferArtwork } from "./offer-artwork";
import type { Offer } from "./offer-data";
import { PrescriptionAddButton } from "@/app/prescription-add-button";

const money = (value: number) =>
  `KES ${Math.round(value).toLocaleString("en-KE")}`;

export function OfferCard({
  offer,
  showArtwork = false,
}: {
  offer: Offer;
  showArtwork?: boolean;
}) {
  const normal = offer.items.reduce(
    (sum, item) => sum + item.normalPrice * item.quantity,
    0,
  );
  const saving = normal > offer.total ? normal - offer.total : 0;
  // Several products each at its own offer price, bought separately: there is no one price to show
  // or one button to press, so the card points to the list on the offer's page instead.
  const eachOnOffer = !offer.isBundle && offer.items.length > 1;
  const lowest = Math.min(...offer.items.map((item) => item.offerPrice ?? item.normalPrice));
  const prescriptionItems = offer.items
    .filter((item) => item.prescriptionRequired)
    .map((item) => ({
      id: item.productId,
      name: item.name,
      quantity: item.quantity,
    }));
  return (
    <article
      className={showArtwork ? "offer-card shared-offer-card" : "offer-card"}
      id={`offer-${offer.id}`}
    >
      {showArtwork && offer.imageUrl ? (
        <OfferArtwork src={offer.imageUrl} title={offer.title} />
      ) : null}
      <header>
        <span className="offer-card-flag">
          <Tag /> {offer.isBundle ? "Collection" : eachOnOffer ? `${offer.items.length} products on offer` : "Offer"}
        </span>
        <span className="offer-card-header-actions">
          {offer.endsAt && (
            <small>
              Ends {new Date(offer.endsAt).toLocaleDateString("en-KE")}
            </small>
          )}
          <OfferShareButton slug={offer.slug} title={offer.title} />
        </span>
      </header>
      {/* On an offer's own page the title is already the page heading directly above,
          so the card does not repeat it. */}
      {showArtwork ? null : <h2>{offer.title}</h2>}
      {offer.description && <p>{offer.description}</p>}
      {/* On its own page an each-priced offer lists its products as full product cards below. */}
      {eachOnOffer && showArtwork ? null : <OfferItems items={offer.items} isBundle={offer.isBundle} />}
      {eachOnOffer ? (
        <footer>
          <div className="offer-card-price">
            <b>From {money(lowest)}</b>
            <em>{offer.items.length} products</em>
          </div>
          {showArtwork ? null : (
            <Link className="offer-card-view" href={`/offers/${encodeURIComponent(offer.slug)}`}>
              View the {offer.items.length} products
            </Link>
          )}
        </footer>
      ) : (
      <footer>
        <div className="offer-card-price">
          <b>{money(offer.total)}</b>
          {saving > 0 && (
            <>
              <del>{money(normal)}</del>
              <em>Save {money(saving)}</em>
            </>
          )}
        </div>
        {prescriptionItems.length ? (
          <PrescriptionAddButton items={prescriptionItems}>
            {offer.isBundle ? "Add bundle to cart" : "Add to cart"}
          </PrescriptionAddButton>
        ) : (
          <form action="/api/cart" method="post">
            {offer.isBundle ? (
              <input type="hidden" name="offerId" value={offer.id} />
            ) : (
              <input
                type="hidden"
                name="productId"
                value={offer.items[0]?.productId}
              />
            )}
            <input type="hidden" name="action" value="add" />
            <input type="hidden" name="return" value="/cart" />
            <button type="submit">
              {offer.isBundle ? "Add bundle to cart" : "Add to cart"}
            </button>
          </form>
        )}
      </footer>
      )}
      {showArtwork ? (
        <div className="shared-offer-share">
          <OfferShareButton slug={offer.slug} title={offer.title} labelled />
        </div>
      ) : null}
    </article>
  );
}
