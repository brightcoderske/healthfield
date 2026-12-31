"use client";

import { useSyncExternalStore } from "react";

type InstallPrompt = Event & { prompt: () => Promise<{ outcome: "accepted" | "dismissed" }> };

// Chrome and Edge offer the installation once, whenever they are ready, so it is caught here for any button.
let offer: InstallPrompt | null = null;
let done = false;
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((listener) => listener());
if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (event) => { event.preventDefault(); offer = event as InstallPrompt; tell(); });
  window.addEventListener("appinstalled", () => { offer = null; done = true; tell(); });
}
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

export const useInstallOffer = () => useSyncExternalStore(subscribe, () => Boolean(offer), () => false);
export const useJustInstalled = () => useSyncExternalStore(subscribe, () => done, () => false);
/** Asks the computer to install the app. False when the browser has not offered to. */
export async function installPos() {
  const current = offer;
  if (!current) return false;
  offer = null;
  await current.prompt();
  tell();
  return true;
}

const windows = "(display-mode: standalone), (display-mode: window-controls-overlay)";
function subscribeWindow(listener: () => void) {
  const query = window.matchMedia(windows);
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
}
/** Whether this is the installed app in its own window, not a page in a browser. */
let own = false;
export const useOwnWindow = () => useSyncExternalStore(subscribeWindow, () => (own ||= window.matchMedia(windows).matches), () => false);
