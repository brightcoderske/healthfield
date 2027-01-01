"use client";

import { Maximize2, Minimize2 } from "lucide-react";
import { useSyncExternalStore } from "react";

// Whether the till's windows fill the screen or are compact. One choice for all of them, remembered on this device.
const KEY = "healthfield:pos:big-windows";
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => { listeners.delete(listener); window.removeEventListener("storage", listener); };
}
let chosen: boolean | null = null;
function bigNow() {
  try { return window.localStorage.getItem(KEY) === "true"; } catch { return chosen ?? false; }
}
export const useBig = () => useSyncExternalStore(subscribe, bigNow, () => false);

export function SizeButton() {
  const big = useBig();
  function change() {
    chosen = !big;
    try { window.localStorage.setItem(KEY, String(!big)); } catch { /* not remembered, still applied */ }
    listeners.forEach((listener) => listener());
  }
  return <button type="button" data-size="" aria-label={big ? "Make this window compact" : "Make this window fill the screen"} title={big ? "Compact" : "Fill the screen"} onClick={change}>{big ? <Minimize2/> : <Maximize2/>}</button>;
}
