/**
 * The till's link to the server, shared by every screen that needs it: whether the website can be
 * reached, sending the sales made without it, and keeping a copy of the till itself for the next start.
 */
import { salesToSend, sendOutcome, withoutCustomer, type OfflineSale, type StoredSale } from "@/lib/pos-offline";
import { addSale, readSales, removeSale, saveSnapshot, updateSale } from "./till-store";
import type { PosWorkspaceData } from "./types";

export type TillState = {
  online: boolean;
  /** The server no longer knows this sign-in; sales wait until the cashier signs in again. */
  signedOut: boolean;
  sending: boolean;
  /** Why sending stopped although there is internet. */
  notice: string;
  sales: StoredSale[];
  updateReady: boolean;
};

export type TillUser = { id: number; role: string };

const initial: TillState = { online: true, signedOut: false, sending: false, notice: "", sales: [], updateReady: false };
let state = initial;
let user: TillUser | null = null;
let running = 0;
let timer = 0;
let probing: Promise<boolean> | null = null;
let clockAhead = 0;
/** How often the computer reported losing its network: an answer asked for before the last time proves nothing. */
let losses = 0;
let ownVersion = "";
let versionCheckedAt = 0;
let codesCheckedAt = 0;
let channel: BroadcastChannel | null = null;
const listeners = new Set<() => void>();
const afterSending = new Set<() => void>();

export const tillState = () => state;
export const tillStateOnServer = () => initial;
export function subscribeTill(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
/** Runs after sales reached the server or the connection came back, when stock and totals are out of date. */
export function onTillCaughtUp(listener: () => void) { afterSending.add(listener); return () => { afterSending.delete(listener); }; }

function set(change: Partial<TillState>) {
  if (Object.entries(change).every(([key, value]) => state[key as keyof TillState] === value)) return;
  state = { ...state, ...change };
  listeners.forEach((listener) => listener());
}

/** The till's clock corrected by the server's, so a wrong computer clock does not misdate a sale. */
export const tillNow = () => Date.now() - clockAhead;

type Answer = { status: number; isJson: boolean; body: Record<string, unknown> };

/** One request that always answers: status 0 when nothing came back in time. */
export async function askServer(path: string, init: RequestInit = {}, seconds = 25): Promise<Answer> {
  try {
    const response = await fetch(path, { ...init, cache: "no-store", signal: AbortSignal.timeout(seconds * 1000) });
    const isJson = (response.headers.get("content-type") || "").includes("application/json");
    const body = isJson ? await response.json() as Record<string, unknown> : {};
    const date = Date.parse(response.headers.get("date") || "");
    if (isJson && Number.isFinite(date)) clockAhead = Math.abs(Date.now() - date) > 5_000 ? Date.now() - date : 0;
    if (isJson && response.status === 401) set({ signedOut: true });
    // Our own API always answers in JSON. Anything else is the host's error page or a Wi-Fi login page.
    if (!isJson) { set({ online: false }); schedule(); }
    return { status: response.status, isJson, body };
  } catch {
    // Whatever failed, the sale must not wait for the next check to find out.
    set({ online: false });
    schedule();
    return { status: 0, isJson: false, body: {} };
  }
}
export const sendJson = (path: string, body: unknown, method = "POST", seconds?: number) => askServer(path, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, seconds);

export async function reloadSales() {
  set({ sales: await readSales().catch(() => state.sales) });
}
async function changed() { await reloadSales(); channel?.postMessage("sales"); }

export async function keepSale(sale: OfflineSale, details: { branchId: number; cashierName: string; replaces?: string }) {
  await addSale({ id: sale.id, status: "WAITING", sale, failures: 0, ...details });
  await changed();
  void checkConnection();
}

/**
 * Which open till this window sells at, for someone with several open. Remembered on the computer for the
 * next start; a second window of the same computer keeps its own.
 */
const TILL_KEY = "healthfield:pos:till-session";
let ownTill: number | null = null;
const rememberedTill = () => { try { return Number(localStorage.getItem(TILL_KEY)) || 0; } catch { return 0; } };
export const chosenTill = () => ownTill ??= rememberedTill();
export function chooseTill(sessionId: number) {
  ownTill = sessionId;
  try { localStorage.setItem(TILL_KEY, String(sessionId)); } catch { /* the newest one opens next time */ }
}
/** Keeps the figures for the next start, unless they are of another till than the one this computer is. */
export async function keepWorkspace(data: PosWorkspaceData) {
  const own = rememberedTill();
  if (data.activeSession?.id !== own && data.openSessions?.some((session) => session.id === own)) return;
  await saveSnapshot(data).catch(() => undefined);
}

/** The current till figures, kept on the device for the next time there is no internet. */
export async function readWorkspace(): Promise<{ data: PosWorkspaceData | null; status: number; error: string }> {
  const lossesBefore = losses;
  const answer = await askServer(`/api/pos/state${chosenTill() ? `?sessionId=${chosenTill()}` : ""}`);
  if (answer.status !== 200 || !answer.isJson) return { data: null, status: answer.isJson ? answer.status : 0, error: typeof answer.body.error === "string" ? answer.body.error : "" };
  const data = answer.body as unknown as PosWorkspaceData;
  set({ signedOut: false, ...(losses === lossesBefore ? { online: true } : {}) });
  await keepWorkspace(data);
  return { data, status: 200, error: "" };
}

/** Really asks the website: a computer joined to a router without internet still calls itself online. */
export function checkConnection(): Promise<boolean> {
  probing ??= (async () => {
    const before = state.online;
    const lossesBefore = losses;
    const answer = await askServer("/api/pos/ping", {}, 8);
    const online = answer.status === 200 && answer.body.till === "ok" && losses === lossesBefore;
    set({ online });
    if (online) {
      const sent = await sendWaiting();
      if (!before || sent) afterSending.forEach((listener) => listener());
      void checkCodes();
      void checkVersion(!before);
    }
    return online;
  })().finally(() => { probing = null; schedule(); });
  return probing;
}

function schedule() {
  window.clearTimeout(timer);
  if (running) timer = window.setTimeout(() => void checkConnection(), !state.online ? 8_000 : salesToSend(state.sales, user?.id ?? 0).length ? 15_000 : 60_000);
}

/** Sends waiting sales one after another, oldest first. Safe to repeat: the server records each ID once. */
export async function sendWaiting(includeOthers = false): Promise<boolean> {
  const send = async () => {
    if (!user || state.sending) return false;
    let sentAny = false;
    set({ sending: true, notice: "" });
    try {
      for (const entry of salesToSend(await readSales(), user.id, includeOthers)) {
        const answer = await sendJson("/api/pos/offline-sales", entry.sale, "POST", 40);
        const error = typeof answer.body.error === "string" ? answer.body.error : "";
        const outcome = sendOutcome(answer.status, answer.isJson, entry.failures);
        if (outcome === "SENT") {
          const notes = Array.isArray(answer.body.notes) ? answer.body.notes.map(String) : [];
          const paid = answer.body.paid === true;
          await updateSale(entry.id, { status: "SENT", sentAt: Number(answer.body.recordedAt) || Date.now(), sale: withoutCustomer(entry.sale), orderId: Number(answer.body.id), orderNumber: String(answer.body.orderNumber), paid, notes, error: undefined });
          sentAny = true;
          set({ signedOut: false });
          if (entry.replaces) await dropReplaced(entry, notes);
          await changed();
          continue;
        }
        if (outcome === "REFUSED") {
          await updateSale(entry.id, { status: "REFUSED", failures: entry.failures + 1, error: error || "The server refused this sale." });
          await changed();
          continue;
        }
        if (answer.status === 500) await updateSale(entry.id, { failures: entry.failures + 1 });
        if (outcome === "NOT_ALLOWED") set({ notice: error || "This account may not send till sales. Ask an administrator." });
        break;
      }
    } finally {
      set({ sending: false });
      await reloadSales();
    }
    return sentAny;
  };
  // Two windows of the till must not send side by side. Without locks the server still keeps them apart.
  return navigator.locks ? navigator.locks.request("healthfield-till-send", { ifAvailable: true }, (lock) => lock ? send() : false) : send();
}

/** Cancels the M-PESA attempt this sale took the place of, unless Safaricom says it was paid after all. */
async function dropReplaced(entry: StoredSale, notes: string[]) {
  const answer = await sendJson("/api/payments/cancel", { checkoutToken: entry.replaces });
  if (answer.status === 404 || (answer.status >= 200 && answer.status < 300)) return;
  await updateSale(entry.id, { notes: [...notes, "The connection dropped during an earlier M-PESA attempt for this sale, and that attempt could not be cancelled. Check in Orders that the customer did not pay twice."] });
}

/** Looks once every few minutes whether typed M-PESA codes have been confirmed since. */
async function checkCodes() {
  if (Date.now() - codesCheckedAt < 3 * 60_000) return;
  codesCheckedAt = Date.now();
  for (const entry of state.sales.filter((sale) => sale.status === "SENT" && sale.paid === false).slice(0, 20)) {
    const answer = await askServer(`/api/payments/status?checkoutToken=${entry.id}`);
    if (!answer.status) return;
    if ((answer.body.order as { paymentStatus?: string } | undefined)?.paymentStatus === "PAID") { await updateSale(entry.id, { paid: true }); await changed(); }
  }
}

export async function correctCode(id: string, code: string) {
  const answer = await sendJson("/api/pos/offline-sales", { id, code }, "PATCH");
  if (answer.status !== 200) return { ok: false, message: String(answer.body.error || "The code could not be saved. Check the internet and try again.") };
  const notes = state.sales.find((entry) => entry.id === id)?.notes?.filter((note) => !note.includes("M-PESA"));
  await updateSale(id, { paid: answer.body.paid === true, notes });
  await changed();
  return { ok: true, message: String(answer.body.message || "Payment confirmed.") };
}
export async function tryAgain(id: string) {
  await updateSale(id, { status: "WAITING", failures: 0, error: undefined });
  await changed();
  await checkConnection();
}
export async function setAside(entry: StoredSale, reason: string) {
  const answer = await sendJson("/api/pos/offline-sales/set-aside", { reason, error: entry.error, sale: entry.sale });
  if (answer.status !== 200) return String(answer.body.error || "This needs internet. The sale stays here.");
  await removeSale(entry.id);
  await changed();
  return "";
}
export async function clearNotes(id: string) { await updateSale(id, { notes: [] }); await changed(); }

/** Signs out of the app and goes to its sign-in. The service worker clears the shop's figures off the computer. */
export async function signOutOfTill() {
  const unsent = state.sales.filter((sale) => sale.status !== "SENT").length;
  if (!confirm(unsent ? `${unsent} sale${unsent === 1 ? " has" : "s have"} not reached the server yet. They stay safely on this computer, but are sent only after you sign in here again. Sign out anyway?` : "Sign out of Healthfield POS?")) return;
  // Only with internet: signing out here alone would leave the sign-in working on the server.
  const answer = await fetch("/api/auth/logout", { method: "POST" }).catch(() => null);
  if (!answer?.ok) return alert("Signing out needs internet. Try again when the till is online.");
  window.location.assign("/login?next=/pos");
}

/* ---- Keeping the till itself on the device ---- */

const SHELL = "/pos";
const CACHE = "healthfield-till";
const EXTRAS = ["/healthfield-logo-clean.png", "/healthfield-icon.png", "/pos.webmanifest", "/icons/pos-192.png"];
const addresses = (text: string) => [...text.matchAll(/(?:\/_next\/)?static\/(?:chunks|css|media)\/[^"'\\\s)<>]+/g)].map((match) => match[0].startsWith("/") ? match[0] : `/_next/${match[0]}`);

/** Reads the till page as it is on the server now, saves all of it for use offline, and notices a new version. */
async function checkVersion(now = false) {
  if (process.env.NODE_ENV !== "production" || typeof caches === "undefined") return;
  if (!now && Date.now() - versionCheckedAt < 10 * 60_000) return;
  versionCheckedAt = Date.now();
  try {
    const page = await fetch(SHELL, { cache: "no-store", credentials: "omit", signal: AbortSignal.timeout(20_000) });
    const html = page.ok ? await page.text() : "";
    const version = html.match(/data-till-version="([^"]+)"/)?.[1];
    if (!version) return;
    const cache = await caches.open(CACHE);
    const saved = (await (await cache.match(SHELL))?.text())?.match(/data-till-version="([^"]+)"/)?.[1];
    if (saved !== version) {
      const needed = new Set([...addresses(html), ...EXTRAS]);
      const add = async (address: string) => {
        if (await cache.match(address)) return;
        const file = await fetch(address, { signal: AbortSignal.timeout(30_000) });
        if (!file.ok) throw new Error(`${address} answered ${file.status}`);
        if (address.includes(".css")) for (const inner of addresses(await file.clone().text())) needed.add(inner);
        await cache.put(address, file);
      };
      // Files named inside the style sheets join the set while it is being walked.
      for (const address of needed) await add(address);
      const previous = await (await cache.match("/pos-files"))?.json().catch(() => null) as string[][] | null;
      // The page goes in last: until then the saved till is the old one, complete.
      await cache.put(SHELL, new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } }));
      const kept = [[...needed], ...(previous ?? [])].slice(0, 2);
      await cache.put("/pos-files", Response.json(kept));
      const wanted = new Set([SHELL, "/pos-files", ...kept.flat()]);
      for (const request of await cache.keys()) if (!wanted.has(new URL(request.url).pathname)) await cache.delete(request);
      void navigator.serviceWorker?.ready.then((registration) => registration.active?.postMessage("till-saved"));
    }
    ownVersion ||= version;
    if (version !== ownVersion && sessionStorage.getItem("healthfield:pos:loaded-for") !== version) {
      sessionStorage.setItem("healthfield:pos:new-version", version);
      set({ updateReady: true });
    }
  } catch {
    versionCheckedAt = 0;
  }
}

/** Set just before the till reloads itself, so that the cashier lands back in the same session unasked. */
export const CONTINUE_KEY = "healthfield:pos:continue-session";

/** Loads the new version. Only called while nothing is being sold or typed. */
export function loadUpdate(sessionId: number) {
  sessionStorage.setItem(CONTINUE_KEY, String(sessionId));
  sessionStorage.setItem("healthfield:pos:loaded-for", sessionStorage.getItem("healthfield:pos:new-version") || "");
  window.location.reload();
}

/** Remembered so that the back office watches for unsent sales only on computers that are used as a till. */
export const TILL_USED_KEY = "healthfield:pos:used";

/** Starts watching the connection; every screen that starts it also stops it. */
export function startTill(who: TillUser | null, version = "") {
  if (who) user = who;
  if (version) ownVersion = version;
  running += 1;
  const recheck = () => { if (document.visibilityState === "visible") void checkConnection(); };
  const lost = () => { losses += 1; set({ online: false }); schedule(); };
  window.addEventListener("online", recheck);
  window.addEventListener("offline", lost);
  document.addEventListener("visibilitychange", recheck);
  if (running === 1 && typeof BroadcastChannel !== "undefined") {
    channel = new BroadcastChannel("healthfield-till");
    channel.onmessage = () => void reloadSales();
  }
  void reloadSales().then(checkConnection);
  return () => {
    running -= 1;
    window.removeEventListener("online", recheck);
    window.removeEventListener("offline", lost);
    document.removeEventListener("visibilitychange", recheck);
    if (!running) { window.clearTimeout(timer); channel?.close(); channel = null; }
  };
}
