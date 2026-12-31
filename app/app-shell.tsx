"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect } from "react";
import { AppNav } from "./app-nav";
import { isIphoneApp } from "./iphone-app";
import { forgetRefresh, INSTALLED_COOKIE, isInstalledApp, refreshPhone } from "./phone-notifications";

/** What makes the website behave as an app: the offline screen, notifications and a longer sign-in and the bottom menu. */
export function AppShell() {
  const pathname = usePathname();
  const router = useRouter();

  useEffect(() => {
    if (isInstalledApp()) document.cookie = `${INSTALLED_COOKIE}=1; path=/; max-age=31536000; samesite=lax${location.protocol === "https:" ? "; secure" : ""}`;
    // In development the worker would keep answering for an old server.
    if ("serviceWorker" in navigator && process.env.NODE_ENV === "production") navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" }).catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!isIphoneApp()) return;
    // Hides the website's own bottom menu (app-experience.css). The app sets it earlier, so nothing flashes.
    document.documentElement.dataset.app = "ios";
    window.healthfieldGo = (path) => router.push(path);
    return () => { delete window.healthfieldGo; };
  }, [router]);

  useEffect(() => {
    if (pathname === "/login" && isIphoneApp()) forgetRefresh();
    // Only on pages that need signing in, so a visitor who is not signed in never asks for nothing.
    if (pathname.startsWith("/account")) refreshPhone().catch(() => undefined);
  }, [pathname]);

  return <AppNav pathname={pathname} />;
}
