import type { Metadata, Viewport } from "next";
import { TillApp } from "./till-app";

// Healthfield POS, the till as an app of its own (public/pos.webmanifest). The page is the same for everyone,
// with nothing in it about the shop: the computer saves it and opens it without internet, and the products and
// the session come from what the till kept on the device.
export const dynamic = "force-static";
export const metadata: Metadata = { title: { absolute: "Healthfield POS" }, manifest: "/pos.webmanifest", icons: { icon: "/icons/pos-192.png" }, robots: { index: false, follow: false } };
export const viewport: Viewport = { themeColor: "#4a1556" };

// Set when the website is built. A till that finds another one here knows there is a new version.
const version = Date.now().toString(36);

export default function TillPage() {
  return <div data-till-version={version}><TillApp version={version}/></div>;
}
