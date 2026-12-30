"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";
import { AppNav } from "./app-nav";
import { INSTALLED_COOKIE, isInstalledApp, refreshPhone } from "./phone-notifications";

/** What makes the website behave as an app: the offline screen, notifications and a longer sign-in and the bottom menu. */
export function AppShell() {
  const pathname = usePathname();

  useEffect(() => {
    if (isInstalledApp()) document.cookie = `${INSTALLED_COOKIE}=1; path=/; max-age=31536000; samesite=lax${location.protocol === "https:" ? "; secure" : ""}`;
    // In development the worker would keep answering for an old server.
    if ("serviceWorker" in navigator && process.env.NODE_ENV === "production") navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" }).catch(() => undefined);
  }, []);

  useEffect(() => {
    // Only on pages that need signing in, so a visitor who is not signed in never asks for nothing.
    if (pathname.startsWith("/account")) refreshPhone().catch(() => undefined);
  }, [pathname]);

  return <AppNav pathname={pathname} />;
}
