import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { Percent } from "lucide-react";
import { OfferCard } from "./offer-card";
import { getLiveOffers } from "./offer-data";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Offers", description: "Current promotions and product bundles from Healthfield Pharmacy.", alternates: { canonical: "/offers" } };

export default async function OffersPage({ searchParams }: { searchParams: Promise<{ show?: string | string[] }> }) {
  const all = await getLiveOffers();
  // A banner advertising several offers opens this page with just those (?show=slug,slug), in its order.
  // Offers that have since ended drop out; if none is left, every live offer is shown.
  const shown = String((await searchParams).show ?? "").split(",").map((slug) => slug.trim()).filter(Boolean);
  const picked = shown.flatMap((slug) => all.filter((offer) => offer.slug === slug));
  const selected = picked.length > 0;
  const offers = selected ? picked : all;
  return <main className="offers-page">
    <header>
      <Link href="/"><Image src="/healthfield-logo-clean.png" alt="Healthfield Pharmacy" width={210} height={75} priority/></Link>
      <Link href="/#products">← Continue shopping</Link>
    </header>
    {selected
      ? <section className="offers-intro"><span><Percent/> Selected offers</span><h1>{offers.length === 1 ? "An offer for you" : `${offers.length} offers for you`}</h1><p>Prices return to normal when an offer ends.{all.length > offers.length ? <> <Link href="/offers" className="offers-see-all">See all {all.length} offers</Link></> : null}</p></section>
      : <section className="offers-intro"><span><Percent/> Current offers</span><h1>Save on the essentials</h1><p>Live promotions from our pharmacy. Prices return to normal when an offer ends.</p></section>}

    {offers.length ? <div className="offers-grid">{offers.map((offer)=><OfferCard offer={offer} key={offer.id}/>)}</div> : <div className="offers-empty"><Percent/><strong>No offers running right now</strong><span>Check back soon — promotions are added regularly.</span><Link href="/#products">Browse the catalogue</Link></div>}
  </main>;
}
