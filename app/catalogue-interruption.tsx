/* eslint-disable @next/next/no-img-element */
"use client";

import { BookOpen, ChevronLeft, ChevronRight, Flame, Package, Sparkles, Tag } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { offerTilePresentation, type OfferTeaserProduct } from "@/lib/offer-teaser";
import { OfferCountdown } from "./offer-countdown";
import { useAutoRotate } from "./use-auto-rotate";

export type Guide = { id:number; slug:string; title:string; excerpt:string; imageUrl:string|null };
export type OfferTeaser = { id:number; title:string; slug:string; description:string|null; total:number; normalTotal:number; isBundle:boolean; itemCount:number; fromPrice?:number|null; imageUrl:string|null; endsAt:string|null; items:OfferTeaserProduct[] };
// Opens a product, an offer when offerSlug is set, or a list of offers when offerSlugs has several.
export type Promotion = { id:number; title:string; imageUrl:string; productId:number|null; productName:string|null; offerSlug?:string|null; offerTitle?:string|null; offerSlugs?:string[] };

/** Where a banner goes, and what to call it for someone using a screen reader. */
function promotionLink(promotion: Promotion) {
  const slugs = promotion.offerSlugs ?? [];
  if (slugs.length > 1) return { href: `/offers?show=${slugs.map(encodeURIComponent).join(",")}`, label: `See ${slugs.length} offers: ${promotion.title}` };
  if (promotion.offerSlug) return { href: `/offers/${encodeURIComponent(promotion.offerSlug)}`, label: `See the offer: ${promotion.offerTitle || promotion.title}` };
  return { href: `/products/${promotion.productId}`, label: `Shop ${promotion.productName || promotion.title}` };
}

export type Interruption =
  | { kind:"guide"; guide:Guide; guides?:Guide[] }
  | { kind:"offer"; offer:OfferTeaser; offers?:OfferTeaser[] }
  | { kind:"promotion"; promotion:Promotion; promotions?:Promotion[] };

const money = (value: number) => `KES ${Math.round(value).toLocaleString("en-KE")}`;

function OfferSlide({ offer, index }: { offer: OfferTeaser; index: number }) {
  // Several products each at its own offer price: no single total to show, so the lowest price leads.
  const eachOnOffer = !offer.isBundle && offer.itemCount > 1;
  const saving = !eachOnOffer && offer.normalTotal > offer.total ? offer.normalTotal - offer.total : 0;
  const blue = index % 2 === 1;
  const products = offer.items.length ? offer.items : [{ productId: 0, imageUrl: offer.imageUrl, quantity: 1 }];
  const imageLayout = offerTilePresentation(products);
  const productLabel = offer.itemCount === 1 ? "1 product" : `${offer.itemCount} products`;
  return <article className={`offer-slide ${blue ? "is-blue" : "is-pink"}`}>
    <Link prefetch={false} className="offer-slide-card" href={`/offers/${encodeURIComponent(offer.slug)}`} aria-label={`See ${offer.title}: ${productLabel} in this offer`}>
      <span className="offer-slide-ribbon">
        {blue ? <Sparkles aria-hidden="true"/> : <Flame aria-hidden="true"/>}
        {blue ? "Special offer" : "Hot deal"}
      </span>
      <div className="offer-slide-copy">
        <strong>{offer.title}</strong>
        <p>{offer.description || (offer.isBundle ? `${offer.itemCount} products, one price.` : eachOnOffer ? `${offer.itemCount} products, each at its own offer price.` : "Reduced while this offer runs.")}</p>
        <p className="offer-slide-price">
          {eachOnOffer ? `From ${money(offer.fromPrice ?? offer.total)}` : money(offer.total)}
          {saving > 0 && <del>{money(offer.normalTotal)}</del>}
        </p>
        {saving > 0 && <span className="offer-slide-badge"><small>You save</small>{money(saving)}</span>}
      </div>
      <span className={`offer-slide-images is-${imageLayout.layout}`} aria-hidden="true">
        {imageLayout.tiles.map((product, productIndex) => <span className="offer-slide-image-tile" key={`${product.productId}-${productIndex}`}>
          {product.imageUrl ? <img src={product.imageUrl} alt="" loading="lazy" decoding="async"/> : (products.length === 1 && offer.imageUrl ? <img src={offer.imageUrl} alt="" loading="lazy" decoding="async"/> : <Package/>)}
          {product.quantity > 1 && <span className="offer-slide-quantity">×{product.quantity}</span>}
          {productIndex === 3 && imageLayout.remaining > 0 && <span className="offer-slide-more">+{imageLayout.remaining} more</span>}
        </span>)}
      </span>
      <span className="offer-slide-footer">
        <OfferCountdown endsAt={offer.endsAt}/>
        <span className="offer-slide-action">View offer <ChevronRight aria-hidden="true"/></span>
      </span>
    </Link>
  </article>;
}

function GuideSlide({ guide }: { guide: Guide }) {
  return <article className={`guide-slide${guide.imageUrl ? "" : " no-art"}`}>
    <Link prefetch={false} className="guide-slide-image" href={`/blog/${guide.slug}`} aria-label={`Read ${guide.title}`}>
      {guide.imageUrl ? <img src={guide.imageUrl} alt={`${guide.title} health guide`} loading="lazy" decoding="async"/> : <BookOpen/>}
      <div className="guide-slide-copy">
        <span><BookOpen/> Health guide</span>
        <strong>{guide.title}</strong>
        <p>{guide.excerpt}</p>
        <b>Read the guide <ChevronRight/></b>
      </div>
    </Link>
  </article>;
}

function GuideRail({ guides }: { guides: Guide[] }) {
  // One ref serves both the arrows and the rotation, so a guide that auto-advanced and
  // one an arrow moved leave the controls in the same state.
  const rail = useAutoRotate<HTMLDivElement>(guides.length);
  const [controls, setControls] = useState({ previous: false, next: false });

  const updateControls = useCallback(() => {
    const element = rail.current;
    if (!element) return;
    const previous = element.scrollLeft > 2;
    const next = element.scrollLeft < element.scrollWidth - element.clientWidth - 2;
    setControls((current) => current.previous === previous && current.next === next ? current : { previous, next });
  }, [rail]);

  useEffect(() => {
    updateControls();
    const element = rail.current;
    if (!element) return;
    const observer = new ResizeObserver(updateControls);
    observer.observe(element);
    return () => observer.disconnect();
  }, [guides.length, rail, updateControls]);

  function slide(direction: -1 | 1) {
    const element = rail.current;
    if (!element) return;
    const firstCard = element.querySelector<HTMLElement>(".guide-slide");
    const distance = (firstCard?.offsetWidth ?? Math.round(element.clientWidth * 0.82)) + 14;
    element.scrollBy({ left: distance * direction, behavior: "smooth" });
  }

  return <aside className={`catalogue-break catalogue-break-guide${guides.length === 1 ? " is-single" : ""}`}>
    <header className="guide-rail-header">
      <div><span><BookOpen/> Health guides</span><strong>Helpful reads from our pharmacy</strong></div>
      {guides.length > 1 && <nav aria-label="Browse health guides">
        <button type="button" onClick={() => slide(-1)} disabled={!controls.previous} aria-label="Previous health guides"><ChevronLeft/></button>
        <button type="button" onClick={() => slide(1)} disabled={!controls.next} aria-label="Next health guides"><ChevronRight/></button>
      </nav>}
    </header>
    <div className={`guide-slider${guides.length === 1 ? " is-single" : ""}`} ref={rail} onScroll={updateControls}>
      {guides.map((guide) => <GuideSlide key={guide.id} guide={guide}/>)}
    </div>
  </aside>;
}

function PromotionRail({ promotions }: { promotions: Promotion[] }) {
  const rail = useAutoRotate<HTMLDivElement>(promotions.length);
  return <aside className={`catalogue-break catalogue-break-promotion${promotions.length === 1 ? " is-single" : ""}`} aria-label="Product promotions">
    <div className={`promotion-slider${promotions.length === 1 ? " is-single" : ""}`} ref={rail}>
      {promotions.map((promotion) => <Link
        prefetch={false}
        className="promotion-slide"
        href={promotionLink(promotion).href}
        aria-label={promotionLink(promotion).label}
        key={promotion.id}
      >
        <img src={promotion.imageUrl} alt={promotion.title} loading="lazy" decoding="async"/>
      </Link>)}
    </div>
  </aside>;
}

function OfferRail({ offers }: { offers: OfferTeaser[] }) {
  const rail = useAutoRotate<HTMLDivElement>(offers.length);
  return <aside className={`catalogue-break catalogue-break-offer${offers.length === 1 ? " is-single" : ""}`}>
    <header className="offer-rail-header">
      <span><Tag/> {offers.length === 1 && offers[0].isBundle ? "Collection offer" : "Offers on now"}</span>
      <Link prefetch={false} href="/offers">View all offers <ChevronRight/></Link>
    </header>
    <div className={`offer-slider${offers.length === 1 ? " is-single" : ""}`} ref={rail}>
      {offers.map((offer, index) => <OfferSlide key={offer.id} offer={offer} index={index}/>)}
    </div>
  </aside>;
}

// A full-width break in the catalogue grid. It reads as editorial rather than as a
// product tile so the scroll has a change of rhythm instead of more of the same.
export function CatalogueInterruption({ item }: { item: Interruption }) {
  if (item.kind === "guide") {
    const guides = item.guides && item.guides.length ? item.guides : [item.guide];
    return <GuideRail guides={guides}/>;
  }

  if (item.kind === "offer") {
    const list = item.offers && item.offers.length ? item.offers : [item.offer];
    return <OfferRail offers={list}/>;
  }

  if (item.kind === "promotion") {
    const list = item.promotions && item.promotions.length ? item.promotions : [item.promotion];
    return <PromotionRail promotions={list}/>;
  }

  return null;
}
