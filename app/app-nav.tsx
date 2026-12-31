"use client";

import { CircleUserRound, Heart, HeartPulse, Package, ShoppingCart } from "lucide-react";
import Link from "next/link";
import { useSyncExternalStore } from "react";
import { isIphoneApp } from "./iphone-app";
import { isInstalledApp } from "./phone-notifications";

/** The iPhone app has a bottom menu of its own. */
const needsMenu = () => isInstalledApp() && !isIphoneApp();

/** Pages without a bottom menu of their own. Not the cart, checkout or a product: those keep their buttons at the bottom. */
const PAGES = /^\/(account|wishlist|offers|contact|faq|conditions|about|privacy-policy|terms|returns-policy|shipping-policy)(\/|$)/;

/** The homepage's bottom menu on the other pages, in the installed app only, where there is no browser bar to leave with. */
export function AppNav({ pathname }: { pathname: string }) {
  const installed = useSyncExternalStore(() => () => undefined, needsMenu, () => false);
  if (!installed || !PAGES.test(pathname) || /\/checkout$/.test(pathname)) return null;
  const active = (path: string) => (pathname.startsWith(path) ? "active" : undefined);
  return (
    <nav className="approved-nav app-nav" aria-label="Main menu">
      <Link href="/"><HeartPulse /><span>Home</span></Link>
      <Link prefetch={false} href="/account#orders" className={active("/account/orders")}><Package /><span>Orders</span></Link>
      <Link prefetch={false} href="/wishlist" className={active("/wishlist")}><Heart /><span>Wishlist</span></Link>
      <Link prefetch={false} href="/cart"><ShoppingCart /><span>Cart</span></Link>
      <Link prefetch={false} href="/account" className={pathname.startsWith("/account/orders") ? undefined : active("/account")}><CircleUserRound /><span>Account</span></Link>
    </nav>
  );
}
