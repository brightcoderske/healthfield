import type { Metadata, Viewport } from "next";
import { InstallPos } from "./install-pos";

export const dynamic = "force-static";
export const metadata: Metadata = { title: { absolute: "Download Healthfield POS" }, manifest: "/pos.webmanifest", icons: { icon: "/icons/pos-192.png" }, robots: { index: false, follow: false } };
export const viewport: Viewport = { themeColor: "#4a1556" };

export default function DownloadPosPage() {
  return <InstallPos/>;
}
