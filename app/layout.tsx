import type { Metadata, Viewport } from "next";
import { Geist } from "next/font/google";
import "./globals.css";
import "./payment-settings.css";
import "./enhancements.css";
import "./latest-fixes.css";
import "./licence-admin.css";
import "./product-actions-compact.css";
import "./product-card-layout-fix.css";
import "./blog-admin-polish.css";
import "./promotional-banners-admin.css";
import "./call-menu.css";
import "./condition-matrix.css";
import "./footer-licence.css";
import "./two-factor.css";
import "./homepage-fixes.css";
import "./product-page-polish.css";
import "./variant-editor.css";
import "./variant-picker.css";
import "./account-tabs.css";
import { CartToast } from "./cart-toast";
import { MetaPixel } from "./meta-pixel";
import { GoogleTag } from "./google-tag";
import "./registration-notice.css";
import "./responsive-ui.css";
import "./product-grid.css";
import "./offers-ui.css";
import "./catalogue-breaks.css";
import "./document-zoom.css";
import "./home-blogs.css";
import "./delivery-bike.css";
import "./blog-index.css";
import "./thermal-receipt.css";
import "./consultations-ui.css";
import "./delivery-ui.css";
import "./prescription-hero.css";
import "./editor-modal-mobile.css";
import "./taxonomy-admin.css";
import "./category-tree.css";
import "./notification-matrix.css";
import "./app-experience.css";
import { AppShell } from "./app-shell";

const geist = Geist({ variable: "--font-geist", subsets: ["latin"] });

/**
 * `resizes-content` makes Android Chrome shrink the layout viewport when the keyboard
 * opens, instead of sliding it out of sight. Sticky footers inside the admin editors
 * then stay where they are put, which is half of keeping Save reachable while typing.
 */
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  interactiveWidget: "resizes-content",
};

export const metadata: Metadata = {
  metadataBase: new URL(process.env.APP_URL ?? "http://localhost:3000"),
  title: {
    // The homepage's own title, kept exactly as the owner set it. The national wording lives in the
    // description, keywords and structured data below; the branch pages (/pharmacy/…) carry the local terms.
    default: "Healthfield Pharmacy Website | Pharmacy in Kenya",
    template: "%s | Healthfield Pharmacy",
  },
  description:"Order genuine medicines, skincare and wellness products online from Healthfield Pharmacy, with pharmacist support and delivery across Kenya, including Nairobi, Mombasa, Kisumu, Nakuru and Eldoret.",
  keywords:["online pharmacy Kenya","pharmacy in Kenya","buy medicine online Kenya","medicine delivery Kenya","pharmacy delivery countrywide","online chemist Kenya","best pharmacy in Kenya","where can I get a pharmacist in Kenya","online pharmacy Nairobi","medicine delivery Mombasa","medicine delivery Kisumu","medicine delivery Nakuru","medicine delivery Eldoret","Healthfield Pharmacy","pharmacy in Juja","pharmacy in Nairobi","pharmacy in Kahawa West","pharmacy on Thika Road","pharmacy near me","chemist near me"],
  openGraph:{type:"website",siteName:"Healthfield Pharmacy",locale:"en_KE",title:"Healthfield Pharmacy Website | Pharmacy in Kenya",description:"Genuine medicines and wellness products with pharmacist support, delivered across Kenya.",images:["/healthfield-hero-pharmacist.png"]},
  manifest: "/manifest.webmanifest",
  icons: {
    icon: "/healthfield-icon.png",
    apple: "/icons/icon-512.png",
  },
};

/** An ID that is really set. The build comes with a blank that the server fills in, so this is looked at when a page is made. */
const given = (id: string | undefined) => id && /^[\w-]+$/.test(id) ? id : null;

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const pixelId = given(process.env.NEXT_PUBLIC_META_PIXEL_ID), adsId = given(process.env.NEXT_PUBLIC_GOOGLE_ADS_ID);
  return (
    <html lang="en" data-scroll-behavior="smooth">
      <body className={geist.variable}><script type="application/ld+json" dangerouslySetInnerHTML={{__html:JSON.stringify({"@context":"https://schema.org","@type":"Pharmacy",name:"Healthfield Pharmacy",url:process.env.APP_URL??"https://healthfieldpharmacy.co.ke",logo:`${(process.env.APP_URL??"https://healthfieldpharmacy.co.ke").replace(/\/$/,"")}/healthfield-logo-clean.png`,description:"Online pharmacy delivering genuine medicines and wellness products across Kenya, with pharmacist support.",areaServed:{"@type":"Country",name:"Kenya"},medicalSpecialty:"Pharmacy"}).replace(/</g,"\\u003c")}}/>{pixelId?<MetaPixel pixelId={pixelId}/>:null}{adsId?<GoogleTag adsId={adsId}/>:null}{children}<CartToast/><AppShell/></body>
    </html>
  );
}
