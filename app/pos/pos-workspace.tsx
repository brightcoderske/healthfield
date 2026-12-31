"use client";

import {
  Activity, Banknote, BarChart3, CalendarClock, Camera, CheckCircle2, ChevronLeft, ClipboardList, CloudUpload, Download, HandCoins, LayoutGrid, List, LoaderCircle, LogOut, type LucideIcon,
  Maximize2, Minimize2, Minus, PackagePlus, PanelLeftClose, PanelLeftOpen, Pause, Plus, Printer, RotateCcw, Search, ShoppingCart, Smartphone, Store,
  Repeat, Trash2, Truck, Undo2, UserRound, UserSearch, WalletCards, X,
} from "lucide-react";
import Link from "next/link";
import Image from "next/image";
import { FormEvent, Fragment, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createCheckoutToken } from "@/lib/checkout-token";
import { cashChange, nairobiDateTime, saleTotal, splitPaymentBalances } from "@/lib/pos";
import { mpesaCode, offlineReceiptNumber, offlineSaleProblem, offlineTotals, unitsNotInStock, type OfflineSale } from "@/lib/pos-offline";
import { manualTillPollDelay, paymentPollDelay } from "@/lib/payment-poll";
import { parseVatRate, vatOnNet, vatRateLabel } from "@/lib/vat";
import { useOwnWindow } from "./installed";
import { OfflineReceipt } from "./offline-receipt";
import { CameraScanner, DeliverySheet, digitsOnly, money, PosPanel, type Panel, type PosDelivery } from "./pos-panels";
import { chooseTill, chosenTill, CONTINUE_KEY, keepSale, keepWorkspace, loadUpdate, onTillCaughtUp, readWorkspace, sendJson, signOutOfTill, startTill, TILL_USED_KEY, tillNow } from "./till-connection";
import { needsAttention, TillSales, TillStrip } from "./till-status";
import type { PosProduct, PosWorkspaceData } from "./types";
import { useTill } from "./use-till";
import styles from "./pos.module.css";

type Mode = "CASH" | "MPESA_EXPRESS" | "MANUAL_MPESA" | "SPLIT";
type Sheet = "PAY" | "CUSTOMER" | null;
type TillCandidate = { id: number; receiptNumber: string; amount: number; phone: string | null; payerName: string | null; accountReference: string | null; receivedAt: string };
type Sale = {
  id: number; orderNumber: string; total: number; checkoutToken: string; state: "WAITING" | "VERIFYING" | "REVIEWING" | "FAILED" | "CANCELLING" | "CANCELLED" | "COMPLETE"; message: string;
  candidate?: TillCandidate | null; candidates?: TillCandidate[]; receiptNumber?: string | null; change?: number | null;
  /** Made without internet: the sale as it is kept on this computer. */
  kept?: OfflineSale;
  /** Of an earlier day, typed in now. */
  past?: boolean;
};

type Can = NonNullable<PosWorkspaceData["can"]>;
const NAV: Array<{ id: Exclude<Panel, null>; label: string; Icon: LucideIcon; needs?: keyof Can }> = [
  { id: "held", label: "Held sales", Icon: Pause },
  { id: "stock", label: "Receive stock", Icon: PackagePlus },
  { id: "expense", label: "Expenses", Icon: HandCoins },
  { id: "live", label: "Today, live", Icon: Activity, needs: "live" },
  { id: "reports", label: "Reports", Icon: BarChart3, needs: "reports" },
  { id: "returns", label: "Returns", Icon: Undo2, needs: "returns" },
  { id: "history", label: "Customers", Icon: UserSearch, needs: "history" },
  { id: "close", label: "Close session", Icon: WalletCards },
];
/** How many products are drawn at a time; "Show more" adds another batch. */
const TILE_BATCH = 60;
/** A past sale may be of goods the system no longer counts: they left the shop before the count did. */
const PAST_LIMIT = 999;
const LIST_KEY = "healthfield:pos:list";
const PRINT_KEY = "healthfield:pos:auto-print";

/** For table cells, where the currency is already understood and cents show only when there are some. */
const amount = (value: number) => value.toLocaleString("en-KE", { minimumFractionDigits: Number.isInteger(value) ? 0 : 2, maximumFractionDigits: 2 });
/** Stands in for a missing photo. */
const initials = (name: string) => name.split(/\s+/).filter((word) => /^[a-z0-9]/i.test(word)).slice(0, 2).map((word) => word[0].toUpperCase()).join("");

// Hiding the admin or staff menu beside the till, remembered on this device. Kept outside React state
// so the server render and the first browser render agree; the till has its own menu, so the other one
// starts hidden; the class it sets on <html> is
// what hides the menu (pos.module.css cannot reach the layout around the till).
const MENU_KEY = "healthfield:pos:menu-hidden";
const menuListeners = new Set<() => void>();
function subscribeMenu(listener: () => void) {
  menuListeners.add(listener);
  window.addEventListener("storage", listener);
  return () => { menuListeners.delete(listener); window.removeEventListener("storage", listener); };
}
function menuHiddenNow() {
  try { return window.localStorage.getItem(MENU_KEY) !== "false"; } catch { return true; }
}
function setMenuHidden(hidden: boolean) {
  try { window.localStorage.setItem(MENU_KEY, String(hidden)); } catch { /* not remembered, still applied */ }
  menuListeners.forEach((listener) => listener());
}
function subscribeFullscreen(listener: () => void) {
  document.addEventListener("fullscreenchange", listener);
  return () => document.removeEventListener("fullscreenchange", listener);
}

/** Exact amount first, then the notes a customer is most likely to hand over. */
function tenderOptions(due: number) {
  const amount = Math.round(due * 100) / 100;
  if (!(amount > 0)) return [];
  return [amount, ...[50, 100, 200, 500, 1000, 2000, 5000].filter((note) => note > amount).slice(0, 3)];
}

/** A way out of the till. Without internet the page behind it cannot open, so the cashier stays here. */
function Leave({ href, className, children }: { href: string; className?: string; children: ReactNode }) {
  const till = useTill();
  // The installed app is the till and nothing else: there is no website behind it to go back to.
  if (useOwnWindow()) return className === styles.brand ? <span className={className}>{children}</span> : className === styles.back ? null : <button type="button" onClick={() => void signOutOfTill()}><LogOut/><span>Sign out</span></button>;
  return <Link prefetch={false} href={href} className={className} onClick={(event) => { if (!till.online) { event.preventDefault(); alert("The rest of the website needs internet. The till stays open."); } }}>{children}</Link>;
}

/** On the website's till: gets the same till as an app of its own. */
const DownloadPos = ({ className }: { className?: string }) => useOwnWindow() ? null : <a href="/pos/download" target="_blank" rel="noopener" className={className}><Download/><span>Download POS</span></a>;

type WorkspaceProps = { data: PosWorkspaceData; backHref: string; version?: string; standalone?: boolean };
export function PosWorkspace({ data: given, backHref, version = "", standalone = false }: WorkspaceProps) {
  const [current, setCurrent] = useState({ data: given, given });
  // New figures from the page itself replace what the till last read.
  if (current.given !== given) setCurrent({ data: given, given });
  const data = current.data;
  const session = data.activeSession;
  const { id: cashierId, role } = data.cashier;
  const till = useTill();
  const [clock, setClock] = useState(() => new Date());
  const [existingSessionAction, setExistingSessionAction] = useState<"ASK" | "CONTINUE" | "CLOSE">("ASK");
  const [salesOpen, setSalesOpen] = useState(false);
  const [openingAnother, setOpeningAnother] = useState(false);
  const selling = useRef(false);
  const shownSession = useRef<number | undefined>(undefined);
  /** The till the cashier chose themselves. */
  const accepted = useRef(0);
  useEffect(() => { shownSession.current = session?.id; }, [session?.id]);
  useEffect(() => { const timer = window.setInterval(() => setClock(new Date()), 30_000); return () => window.clearInterval(timer); }, []);

  const refresh = useCallback(async () => {
    const next = (await readWorkspace()).data;
    // A session closed elsewhere must not wipe the sale on the screen; it shows once that sale is done.
    if (!next || (selling.current && next.activeSession?.id !== shownSession.current)) return next;
    // Another till than the one on the screen, for example because that one was closed: never sell at it unasked.
    if (shownSession.current && next.activeSession && next.activeSession.id !== shownSession.current && next.activeSession.id !== accepted.current) setExistingSessionAction("ASK");
    setCurrent((now) => ({ ...now, data: next }));
    return next;
  }, []);
  /** Goes to one of this person's open tills. */
  const useTillSession = useCallback(async (id: number) => {
    accepted.current = id;
    chooseTill(id);
    const next = await refresh();
    if (next?.activeSession?.id !== id) return "This till could not be opened here. Check the internet and try again.";
    setOpeningAnother(false); setExistingSessionAction("CONTINUE");
    return "";
  }, [refresh]);
  useEffect(() => {
    try { localStorage.setItem(TILL_USED_KEY, "true"); } catch { /* only the back office's reminder is lost */ }
    const stop = startTill({ id: cashierId, role }, version);
    const forget = onTillCaughtUp(() => void refresh());
    return () => { forget(); stop(); };
  }, [cashierId, role, version, refresh]);
  // Opened from the back office: keep these figures for the next start without internet.
  useEffect(() => {
    if (standalone) return;
    void keepWorkspace(given);
    // The back office's page does not know which of several open tills this computer is.
    if (chosenTill() !== given.activeSession?.id && given.openSessions?.some((entry) => entry.id === chosenTill())) void refresh();
  }, [standalone, given, refresh]);
  useEffect(() => {
    if (!session || sessionStorage.getItem(CONTINUE_KEY) !== String(session.id)) return;
    sessionStorage.removeItem(CONTINUE_KEY);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- known only in the browser, once, after the till reloaded itself
    setExistingSessionAction("CONTINUE");
  }, [session]);
  const onSelling = useCallback((busy: boolean) => { selling.current = busy; }, []);
  const asking = Boolean(session) && existingSessionAction === "ASK";
  useEffect(() => { if (asking && till.updateReady && session) loadUpdate(session.id); }, [asking, till.updateReady, session]);

  const strip = (fixed: boolean) => <TillStrip fixed={fixed} onOpen={() => setSalesOpen(true)}/>;
  return <>
    {!session || openingAnother ? <OpenSession data={data} backHref={backHref} strip={strip(true)} onOpened={useTillSession} back={session ? () => setOpeningAnother(false) : undefined}/>
      : asking ? <ExistingSessionPrompt data={data} backHref={backHref} strip={strip(true)} onContinue={() => { accepted.current = session.id; chooseTill(session.id); setExistingSessionAction("CONTINUE"); }} onClose={() => { accepted.current = session.id; chooseTill(session.id); setExistingSessionAction("CLOSE"); }} onUse={useTillSession} onOpenAnother={() => setOpeningAnother(true)}/>
      : <ActivePos key={session.id} data={data} backHref={backHref} clock={clock} standalone={standalone} strip={strip(false)} openSales={() => setSalesOpen(true)} refresh={refresh} onSelling={onSelling} switchTill={() => setExistingSessionAction("ASK")} initialPanel={existingSessionAction === "CLOSE" ? "close" : null}/>}
    {salesOpen ? <TillSales cashier={data.cashier} backHref={backHref} close={() => setSalesOpen(false)}/> : null}
  </>;
}

function ExistingSessionPrompt({ data, backHref, strip, onContinue, onClose, onUse, onOpenAnother }: { data: PosWorkspaceData; backHref: string; strip: ReactNode; onContinue: () => void; onClose: () => void; onUse: (id: number) => Promise<string>; onOpenAnother: () => void }) {
  const session = data.activeSession!;
  const others = (data.openSessions ?? []).filter((entry) => entry.id !== session.id);
  const [message, setMessage] = useState("");
  return <main className={styles.openPage}>{strip}<section className={styles.openCard}>
    <Leave href={backHref} className={styles.back}><ChevronLeft/> Back to workspace</Leave>
    <div className={styles.openIcon}><ClipboardList/></div>
    <span className={styles.eyebrow}>Open session found</span>
    <h1>Continue this cashier session?</h1>
    <p>This session was not closed. Review it before adding new sales so transactions stay attached to the correct drawer and till.</p>
    <div className={styles.existingSessionDetails}>
      <p><span>Session</span><b>{session.sessionNumber}</b></p><p><span>Branch</span><b>{session.branchName}</b></p>
      <p><span>Till</span><b>{session.tillName}</b></p><p><span>Opened</span><b>{nairobiDateTime(session.openedAt)}</b></p>
      <p><span>Opening cash</span><b>{money(session.openingCash)}</b></p><p><span>Sales so far</span><b>{money(data.totals?.sales || 0)}</b></p>
    </div>
    <div className={styles.sessionDecision}><button onClick={onContinue}><CheckCircle2/> Continue session</button><button onClick={onClose}><WalletCards/> Review and close</button></div>
    {others.length ? <div className={styles.otherTills}><strong>Your other open tills</strong>{others.map((entry) => <p key={entry.id}><span><b>{entry.tillName}</b> · {entry.branchName}<small>Opened {nairobiDateTime(entry.openedAt)}</small></span><button type="button" onClick={() => void onUse(entry.id).then(setMessage)}>Use this till</button></p>)}</div> : null}
    {data.can?.multiTill ? <button type="button" className={styles.anotherTill} onClick={onOpenAnother}><Plus/> Open another till</button> : null}
    {message ? <p className={styles.error} role="alert">{message}</p> : null}
    <DownloadPos className={styles.getApp}/>
  </section></main>;
}

function OpenSession({ data, backHref, strip, onOpened, back }: { data: PosWorkspaceData; backHref: string; strip: ReactNode; onOpened: (id: number) => Promise<string>; back?: () => void }) {
  const [branchId, setBranchId] = useState(data.branches[0]?.id || 0);
  const tills = data.tills.filter((till) => till.branchId === branchId);
  const [chosen, setTillId] = useState(0);
  // Until one is chosen: the first till of the branch that this person does not have open already.
  const tillId = (tills.find((till) => till.id === chosen) ?? tills.find((till) => !data.openSessions?.some((entry) => entry.tillId === till.id)) ?? tills[0])?.id || 0;
  const [openingFloat, setOpeningFloat] = useState("");
  const [openingCash, setOpeningCash] = useState("");
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  async function open(event: FormEvent) {
    event.preventDefault(); setSaving(true); setMessage("");
    const response = await fetch("/api/pos/sessions", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ branchId, tillId, openingFloat, openingCash }) }).catch(() => null);
    const body = await response?.json().catch(() => ({}));
    if (!response?.ok) setMessage(body?.error || "The POS session could not be opened. Opening one needs internet.");
    else setMessage(await onOpened(Number(body.id)));
    setSaving(false);
  }
  return <main className={styles.openPage}>{strip}
    <section className={styles.openCard}>
      {back ? <button type="button" className={styles.backButton} onClick={back}><ChevronLeft/> Back to my open tills</button> : <Leave href={backHref} className={styles.back}><ChevronLeft/> Back to workspace</Leave>}
      <div className={styles.openIcon}><WalletCards/></div>
      <span className={styles.eyebrow}>Healthfield point of sale</span>
      <h1>{back ? "Open another till" : "Open your cashier session"}</h1>
      <p>{back ? "The tills you already have open stay open. Each one keeps its own sales and cash, and is closed on its own. " : ""}Every sale, payment, stock receipt and expense will be attached to you until you close this session.</p>
      <form onSubmit={open}>
        <label>Branch<select value={branchId} onChange={(event) => setBranchId(Number(event.target.value))}>{data.branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}</select></label>
        <label>Till<select value={tillId} onChange={(event) => setTillId(Number(event.target.value))} required>{tills.map((till) => <option key={till.id} value={till.id}>{till.name}</option>)}</select></label>
        <label>Opening float<input type="number" min="0" step=".01" value={openingFloat} onChange={(event) => setOpeningFloat(event.target.value)} placeholder="0.00" required/><small>Change set aside for customers.</small></label>
        <label>Opening cash counted<input type="number" min="0" step=".01" value={openingCash} onChange={(event) => setOpeningCash(event.target.value)} placeholder="0.00" required/><small>All cash physically in the drawer now.</small></label>
        {message ? <p className={styles.error}>{message}</p> : null}
        <button disabled={saving || !branchId || !tillId}>{saving ? <LoaderCircle className={styles.spin}/> : <CheckCircle2/>}{saving ? "Opening…" : "Open session"}</button>
      </form>
      <small className={styles.kenyaTime}>Kenya time: {nairobiDateTime(new Date())}</small>
      <DownloadPos className={styles.getApp}/>
    </section>
  </main>;
}

function ActivePos({ data, backHref, clock, standalone, strip, openSales, refresh, onSelling, switchTill, initialPanel = null }: { data: PosWorkspaceData; backHref: string; clock: Date; standalone: boolean; strip: ReactNode; openSales: () => void; refresh: () => Promise<unknown>; onSelling: (busy: boolean) => void; switchTill: () => void; initialPanel?: Panel }) {
  const session = data.activeSession!;
  const till = useTill();
  // Without a sign-in the server takes nothing either, so the till works as it does without internet.
  const offline = !till.online || till.signedOut;
  const searchRef = useRef<HTMLInputElement>(null);
  const lastRowRef = useRef<HTMLDivElement>(null);
  const checkoutToken = useRef(createCheckoutToken());
  // An M-PESA attempt was sent with the current token and no answer came back: it may exist on the server.
  const unanswered = useRef(false);
  const pollCount = useRef(0);
  const [query, setQuery] = useState("");
  const [cart, setCart] = useState<Record<number, number>>({});
  const [discount, setDiscount] = useState("");
  const [customerName, setCustomerName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  // Sales made earlier, for example by hand during a power cut, typed in with the day they were made.
  const [past, setPast] = useState<{ when: string; reason: string; cashInDrawer: boolean } | null>(null);
  const pastMode = Boolean(past);
  // The money is already paid, so it is typed in, as it is without internet.
  const typed = offline || pastMode;
  const [historyStart, setHistoryStart] = useState("");
  const methods = useMemo(() => {
    const { cashEnabled, mpesaEnabled, manualEnabled } = data.payment;
    const mpesa = mpesaEnabled || manualEnabled;
    const all: Array<{ id: Mode; label: string; Icon: LucideIcon; on: boolean }> = typed ? [
      { id: "CASH", label: "Cash", Icon: Banknote, on: cashEnabled },
      { id: "MANUAL_MPESA", label: "M-PESA code", Icon: Store, on: mpesa },
      { id: "SPLIT", label: "Split", Icon: HandCoins, on: cashEnabled && mpesa },
    ] : [
      { id: "CASH", label: "Cash", Icon: Banknote, on: cashEnabled },
      { id: "MPESA_EXPRESS", label: "M-PESA prompt", Icon: Smartphone, on: mpesaEnabled },
      { id: "MANUAL_MPESA", label: "Till number", Icon: Store, on: manualEnabled },
      { id: "SPLIT", label: "Split", Icon: HandCoins, on: cashEnabled && mpesa },
    ];
    return all.filter((method) => method.on);
  }, [data.payment, typed]);
  const [chosenMode, setMode] = useState<Mode>("CASH");
  // The choices change with the connection; one that is gone falls back to the first that is left.
  const mode = methods.some(({ id }) => id === chosenMode) ? chosenMode : methods[0]?.id ?? "CASH";
  const [splitCash, setSplitCash] = useState("");
  const [splitOther, setSplitOther] = useState("");
  const [chosenSplit, setSplitMethod] = useState<"MPESA_EXPRESS" | "MANUAL_MPESA">(data.payment.mpesaEnabled ? "MPESA_EXPRESS" : "MANUAL_MPESA");
  const splitMethod = typed ? "MANUAL_MPESA" : chosenSplit;
  const [cashReceived, setCashReceived] = useState("");
  const [typedCode, setTypedCode] = useState("");
  const [prescriptionSeen, setPrescriptionSeen] = useState(false);
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);
  const [panel, setPanel] = useState<Panel>(initialPanel);
  const [sheet, setSheet] = useState<Sheet>(null);
  const [sale, setSale] = useState<Sale | null>(null);
  const [heldSaleId, setHeldSaleId] = useState<number | undefined>();
  const [manualProof, setManualProof] = useState("");
  const [cameraOpen, setCameraOpen] = useState(false);
  const [categoryId, setCategoryId] = useState(0);
  const [limit, setLimit] = useState(TILE_BATCH);
  const [list, setList] = useState(false);
  const [saleOpen, setSaleOpen] = useState(false);
  const [lastAdded, setLastAdded] = useState(0);
  const [autoPrint, setAutoPrint] = useState(false);
  const [printCount, setPrintCount] = useState(0);
  const [printing, setPrinting] = useState<OfflineSale | null>(null);
  const [showVat, setShowVat] = useState(false);
  const focusSearch = useCallback(() => { if (window.matchMedia?.("(pointer: coarse)").matches) return; searchRef.current?.focus(); }, []);
  // Prices changed for this sale only, as typed, by product. The product's own price is untouched.
  const canEditPrices = Boolean(data.canEditPrices);
  const [prices, setPrices] = useState<Record<number, string>>({});
  const [editingPrice, setEditingPrice] = useState<number | null>(null);
  const [delivery, setDelivery] = useState<PosDelivery | null>(null);
  const [deliveryOpen, setDeliveryOpen] = useState(false);
  // More room for the sale: the menu beside the till can be hidden, and the till can go full screen.
  const menuHidden = useSyncExternalStore(subscribeMenu, menuHiddenNow, () => true);
  const fullscreen = useSyncExternalStore(subscribeFullscreen, () => Boolean(document.fullscreenElement), () => false);
  useEffect(() => {
    document.documentElement.classList.toggle("pos-menu-hidden", menuHidden);
    // Leaving the till puts the menu back for the rest of the admin.
    return () => document.documentElement.classList.remove("pos-menu-hidden");
  }, [menuHidden]);
  function toggleFullscreen() {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    else void document.documentElement.requestFullscreen?.().catch(() => setMessage("This browser would not open full screen. Press F11 instead."));
  }

  useEffect(() => {
    /* eslint-disable react-hooks/set-state-in-effect -- choices remembered on this device, unknown to the server */
    setAutoPrint(window.localStorage.getItem(PRINT_KEY) === "true");
    setList(window.localStorage.getItem(LIST_KEY) === "true");
    /* eslint-enable react-hooks/set-state-in-effect */
  }, []);
  useEffect(() => { focusSearch(); }, [focusSearch]);
  // Notices over the till fade on their own; errors inside a payment stay until the cashier acts.
  useEffect(() => {
    if (!message || sheet || sale) return;
    const timer = window.setTimeout(() => setMessage(""), 5000);
    return () => window.clearTimeout(timer);
  }, [message, sheet, sale]);
  useEffect(() => { lastRowRef.current?.scrollIntoView({ block: "nearest" }); }, [lastAdded]);

  // Stock as last read from the server, less what this computer has sold that those figures do not include.
  const availability = useMemo(() => {
    const unsent = unitsNotInStock(till.sales, session.branchId, data.readAt ?? 0);
    return new Map(data.stock.filter((row) => row.branchId === session.branchId).map((row) => [row.productId, Math.max(0, row.available - (unsent.get(row.productId) || 0))]));
  }, [data.stock, data.readAt, session.branchId, till.sales]);
  const reorderLevels = useMemo(() => new Map(data.stock.filter((row) => row.branchId === session.branchId).map((row) => [row.productId, row.reorderLevel])), [data.stock, session.branchId]);
  const rows = useMemo(() => data.products.filter((product) => cart[product.id]).map((product) => {
    const shelf = product.discountPrice ?? product.price;
    const typed = Number(prices[product.id]);
    // A price typed for this sale counts only for someone allowed to change prices, and only when it is a real price.
    const unit = canEditPrices && prices[product.id] && typed > 0 ? Math.round(typed * 100) / 100 : shelf;
    return { ...product, quantity: cart[product.id], available: pastMode ? PAST_LIMIT : availability.get(product.id) || 0, shelf, unit };
  }), [data.products, cart, availability, prices, canEditPrices, pastMode]);
  const subtotal = rows.reduce((sum, row) => sum + row.unit * row.quantity, 0);
  const net = saleTotal(subtotal, Number(discount) || 0);
  const vatRate = parseVatRate(data.vat?.rate);
  const vatAmount = showVat && vatRate ? vatOnNet(net, vatRate) : null;
  // Delivery is added after VAT and is not taxed, the same as on a website order.
  const deliveryFee = delivery ? Math.max(0, Math.round((Number(delivery.fee) || 0) * 100) / 100) : 0;
  const total = Math.round((net + (vatAmount ?? 0) + deliveryFee) * 100) / 100;
  const change = cashChange(mode === "SPLIT" ? Number(splitCash) || 0 : total, Number(cashReceived) || 0);
  const categories = useMemo(() => {
    const stocked = new Set(data.products.filter((product) => (availability.get(product.id) || 0) > 0).map((product) => product.categoryId));
    return (data.categories ?? []).filter((category) => stocked.has(category.id));
  }, [data.categories, data.products, availability]);
  // Browsing shows what can be sold; a search also finds sold-out products, so the cashier knows they exist.
  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    const stocked = (product: PosProduct) => (availability.get(product.id) || 0) > 0;
    return data.products
      .filter((product) => (!categoryId || product.categoryId === categoryId) && (term ? `${product.name} ${product.sku} ${product.barcode || ""} ${product.brand || ""}`.toLowerCase().includes(term) : stocked(product)))
      .sort((a, b) => Number(stocked(b)) - Number(stocked(a)));
  }, [data.products, availability, query, categoryId]);
  const cartCount = rows.reduce((sum, row) => sum + row.quantity, 0);
  const cashLeg = mode === "CASH" || mode === "SPLIT";
  const mpesaLeg = mode === "MPESA_EXPRESS" || (mode === "SPLIT" && splitMethod === "MPESA_EXPRESS");
  const tillLeg = mode === "MANUAL_MPESA" || (mode === "SPLIT" && splitMethod === "MANUAL_MPESA");
  const codeLeg = typed && tillLeg;
  const askPrescription = typed && rows.some((row) => row.prescriptionRequired);
  const cashPortion = mode === "SPLIT" ? Math.max(0, Number(splitCash) || 0) : total;
  const otherSide = (value: string) => value === "" ? "" : (Math.round(Math.max(0, total - (Number(value) || 0)) * 100) / 100).toFixed(2);
  function editSplitCash(value: string) { setSplitCash(value); setSplitOther(otherSide(value)); }
  function editSplitOther(value: string) { setSplitOther(value); setSplitCash(otherSide(value)); }
  const tenders = tenderOptions(cashPortion);
  const customerSummary = [customerName.trim(), phone.trim()].filter(Boolean).join(" · ");
  const canPay = !sending && rows.length > 0 && total > 0 && methods.length > 0;
  const unsentHere = till.sales.filter((entry) => entry.status !== "SENT" && entry.sale.sessionId === session.id).length;
  const unsentAll = till.sales.filter((entry) => entry.status !== "SENT").length;

  const selling = rows.length > 0 || pastMode || Boolean(sale || sheet);
  useEffect(() => { onSelling(selling); return () => onSelling(false); }, [selling, onSelling]);
  // A new version loads by itself, but only while nothing is being sold, typed or printed.
  const idle = !selling && !panel && !cameraOpen && !deliveryOpen && !query && !customerSummary && !email && !printing;
  useEffect(() => {
    if (!idle || !till.updateReady || !till.online) return;
    const timer = window.setTimeout(() => loadUpdate(session.id), 1500);
    return () => window.clearTimeout(timer);
  }, [idle, till.updateReady, till.online, session.id]);

  const sellable = (id: number) => pastMode ? PAST_LIMIT : availability.get(id) || 0;
  function setQuantity(id: number, value: number) {
    const available = sellable(id);
    setCart((current) => { const next = { ...current }; if (value > 0) next[id] = Math.min(available, value); else delete next[id]; return next; });
  }
  const dropPrice = (id: number) => setPrices((current) => { const next = { ...current }; delete next[id]; return next; });
  function addProduct(product: PosProduct) {
    const available = sellable(product.id);
    const next = (cart[product.id] || 0) + 1;
    if (next > available) setMessage(`Only ${available} of ${product.name} in stock.`);
    else { setQuantity(product.id, next); setLastAdded(product.id); setMessage(""); }
    setQuery(""); window.setTimeout(focusSearch, 0);
  }
  function scanValue(value: string) {
    const code = value.trim().toLowerCase();
    const product = data.products.find((item) => item.barcode?.toLowerCase() === code || item.sku.toLowerCase() === code);
    if (!product) return setMessage(`No product matches barcode ${value}.`);
    if (sellable(product.id) <= 0) return setMessage(`${product.name} has no available stock in ${session.branchName}.`);
    addProduct(product);
  }
  function handleCameraCode(code: string) { setCameraOpen(false); scanValue(code); }
  function searchKey(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (event.key !== "Enter") return;
    event.preventDefault();
    const term = query.trim().toLowerCase();
    if (!term) return;
    const first = filtered[0];
    if (data.products.some((product) => product.barcode?.toLowerCase() === term || product.sku.toLowerCase() === term)) scanValue(query);
    else if (first) addProduct(first);
    else setMessage(`Nothing matches “${query}”.`);
  }

  // The newest one, without starting over in the middle of a scan each time the screen is drawn again.
  const scan = useRef(scanValue);
  useEffect(() => { scan.current = scanValue; });
  useEffect(() => {
    if (cameraOpen || panel || sheet || sale) return;
    let buffer = ""; let timer = 0;
    function key(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      if (target?.matches("input,textarea,select,[contenteditable=true]")) return;
      if (event.key === "Enter" && buffer.length >= 3) { scan.current(buffer); buffer = ""; window.clearTimeout(timer); return; }
      if (event.key.length !== 1 || event.ctrlKey || event.altKey || event.metaKey) return;
      buffer += event.key; window.clearTimeout(timer); timer = window.setTimeout(() => { buffer = ""; }, 120);
    }
    window.addEventListener("keydown", key); return () => { window.removeEventListener("keydown", key); window.clearTimeout(timer); };
  }, [cameraOpen, panel, sheet, sale]);

  useEffect(() => {
    if (!sale || !["WAITING", "REVIEWING", "CANCELLING"].includes(sale.state)) return;
    let cancelled = false; let timer = 0;
    async function check() {
      pollCount.current += 1;
      const response = await fetch("/api/payments/reconcile", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ checkoutToken: sale!.checkoutToken }) }).catch(() => null);
      if (!response || cancelled) return;
      const body = await response.json().catch(() => ({}));
      if (body.paid || body.order?.paymentStatus === "PAID") setSale((current) => current ? { ...current, state: "COMPLETE", receiptNumber: body.order?.paymentReference, message: "Payment confirmed, stock updated and receipt created." } : current);
      else if (body.cancelled) setSale((current) => current ? { ...current, state: "CANCELLED", message: body.message || "The sale was cancelled and reserved stock was released." } : current);
      else if (body.candidatePayment) setSale((current) => current ? { ...current, state: "VERIFYING", candidate: body.candidatePayment, candidates: undefined, message: body.message } : current);
      else if (Array.isArray(body.candidatePayments) && body.candidatePayments.length) setSale((current) => current ? { ...current, state: "VERIFYING", candidate: null, candidates: body.candidatePayments, message: body.message } : current);
      else if (body.failed || body.order?.paymentStatus === "FAILED") setSale((current) => current ? { ...current, state: "FAILED", message: body.message || body.payment?.resultDescription || "Payment was not completed." } : current);
      else setSale((current) => current ? { ...current, message: body.message || "Waiting for payment confirmation." } : current);
    }
    function schedule() { if (cancelled) return; timer = window.setTimeout(() => void check().finally(schedule), mode === "MANUAL_MPESA" || splitMethod === "MANUAL_MPESA" ? manualTillPollDelay(pollCount.current) : paymentPollDelay(pollCount.current)); }
    void check().finally(schedule); return () => { cancelled = true; window.clearTimeout(timer); };
  }, [sale?.state, sale?.checkoutToken, mode, splitMethod]);

  function clearCart() { setCart({}); setDiscount(""); setPrices({}); setEditingPrice(null); setMessage("Sale cleared."); }
  function resetSale() {
    setCart({}); setDiscount(""); setCustomerName(""); setPhone(""); setEmail(""); setCashReceived(""); setSplitCash(""); setSplitOther(""); setSale(null); setHeldSaleId(undefined); setManualProof(""); setMessage(""); setSheet(null); setShowVat(false); setPrices({}); setEditingPrice(null); setDelivery(null); setDeliveryOpen(false); setTypedCode(""); setPrescriptionSeen(false); setSaleOpen(false); setPrinting(null); setMode("CASH"); setPrintCount(0);
    checkoutToken.current = createCheckoutToken(); unanswered.current = false; pollCount.current = 0;
    onSelling(false);
    if (!offline) void refresh();
    window.setTimeout(focusSearch, 0);
  }
  function payNow() {
    if (!canPay) return;
    setMessage(""); setSheet("PAY");
  }

  /** Records the sale on this computer. Nothing is called done before the browser says it is written. */
  async function saveOffline() {
    const code = codeLeg ? mpesaCode(typedCode) : null;
    if (codeLeg && !code) return setMessage("Enter the 10-character M-PESA code from the customer's message.");
    // The server may know the earlier M-PESA attempt under the first ID. This is another payment, so it needs
    // an ID of its own; the earlier attempt is cancelled when this sale arrives.
    const replaces = unanswered.current ? checkoutToken.current : undefined;
    const id = replaces ? createCheckoutToken() : checkoutToken.current;
    const soldAt = new Date(tillNow());
    const made: OfflineSale = {
      id, sessionId: session.id, cashierId: data.cashier.id, soldAt: soldAt.toISOString(),
      receiptNumber: offlineReceiptNumber(data.tills.find((entry) => entry.id === session.tillId)?.code || session.tillName, id, soldAt),
      ...(heldSaleId ? { heldSaleId } : {}), ...(customerName.trim() ? { customerName: customerName.trim() } : {}), ...(phone.trim() ? { phone: phone.trim() } : {}), ...(email.trim() ? { email: email.trim() } : {}),
      discountAmount: Number(discount) || 0, vatRate: showVat && vatRate ? vatRate : 0, prescriptionSeen: askPrescription && prescriptionSeen,
      items: rows.map((row) => ({ productId: row.id, name: row.name, packSize: row.packSize, quantity: row.quantity, unitPrice: row.unit, shelfPrice: row.shelf, ...(row.prescriptionRequired ? { prescriptionRequired: true } : {}) })),
      ...(delivery ? { delivery: { fee: deliveryFee, address: delivery.address, ...(delivery.area ? { area: delivery.area } : {}), ...(delivery.pin ? { latitude: delivery.pin.latitude, longitude: delivery.pin.longitude } : {}) } } : {}),
      payments: mode === "SPLIT" ? [{ method: "CASH", amount: Number(splitCash), cashReceived: Number(cashReceived) }, { method: "MANUAL_MPESA", amount: Number(splitOther), code: code! }]
        : mode === "CASH" ? [{ method: "CASH", amount: total, cashReceived: Number(cashReceived) }] : [{ method: "MANUAL_MPESA", amount: total, code: code! }],
      total,
    };
    made.total = offlineTotals(made).total;
    const problem = offlineSaleProblem(made);
    if (problem) return setMessage(problem);
    setSending(true); setMessage("");
    try {
      await keepSale(made, { branchId: session.branchId, cashierName: data.cashier.name, ...(replaces ? { replaces } : {}) });
    } catch {
      setSending(false);
      return setMessage("This computer could not save the sale, so it is NOT recorded. Write it down, and free some space on the computer.");
    }
    setSending(false); setSheet(null);
    setSale({ id: 0, orderNumber: made.receiptNumber, total: made.total, checkoutToken: id, state: "COMPLETE", change: mode === "CASH" || mode === "SPLIT" ? change : null, kept: made, message: "Saved on this computer. It is sent by itself when the internet is back." });
    if (autoPrint) setPrinting(made);
  }

  function startPast() {
    if (rows.length) return setMessage("Finish or clear the sale on the screen first.");
    if (offline) return setMessage("Past sales are entered with internet. Try again when the till is online.");
    setPanel(null); setDelivery(null); setHeldSaleId(undefined); setSaleOpen(true);
    setPast({ when: "", reason: "", cashInDrawer: false });
  }
  function endPast() {
    if (rows.length && !confirm("Leave past sales? The one on the screen has not been recorded.")) return;
    setPast(null); resetSale();
  }
  /** Records a sale of an earlier day. Asked again with the same ID after a lost answer, it is still recorded once. */
  async function savePast() {
    if (!past) return;
    if (offline) return setMessage("Past sales need internet. Try again when the till is online.");
    const soldAt = new Date(`${past.when}:00+03:00`);
    if (Number.isNaN(soldAt.getTime())) return setMessage("Choose the day and time the sale was made.");
    if (soldAt.getTime() > tillNow()) return setMessage("The sale must have been made before now.");
    if (past.reason.trim().length < 3) return setMessage("Write why this sale is entered late, for example \"Power cut\".");
    const code = codeLeg ? mpesaCode(typedCode) : null;
    if (codeLeg && !code) return setMessage("Enter the 10-character M-PESA code from the customer's message.");
    const items = rows.map((row) => ({ productId: row.id, name: row.name, packSize: row.packSize, quantity: row.quantity, unitPrice: row.unit, shelfPrice: row.shelf, ...(row.prescriptionRequired ? { prescriptionRequired: true } : {}) }));
    const rate = showVat && vatRate ? vatRate : 0;
    const due = offlineTotals({ items, discountAmount: Number(discount) || 0, vatRate: rate }).total;
    setSending(true); setMessage("");
    const { status, isJson, body } = await sendJson("/api/pos/backdated-sales", {
      id: checkoutToken.current, sessionId: session.id, soldAt: soldAt.toISOString(), reason: past.reason.trim(), cashInDrawer: cashLeg && past.cashInDrawer,
      ...(customerName.trim() ? { customerName: customerName.trim() } : {}), ...(phone.trim() ? { phone: phone.trim() } : {}), ...(email.trim() ? { email: email.trim() } : {}),
      discountAmount: Number(discount) || 0, vatRate: rate, prescriptionSeen: askPrescription && prescriptionSeen, items, total: due,
      payments: mode === "SPLIT" ? [{ method: "CASH", amount: Number(splitCash), cashReceived: Number(cashReceived) }, { method: "MANUAL_MPESA", amount: Number(splitOther), code }]
        : mode === "CASH" ? [{ method: "CASH", amount: due, cashReceived: Number(cashReceived) }] : [{ method: "MANUAL_MPESA", amount: due, code }],
    }, "POST", 45);
    setSending(false);
    if (!isJson) return setMessage("No answer came back. Press the button again when the till is online: the sale is recorded only once.");
    if (status < 200 || status >= 300) return setMessage(String(body.error || "The past sale could not be recorded."));
    setSheet(null);
    setSale({ id: Number(body.id), orderNumber: String(body.orderNumber), total: Number(body.total), checkoutToken: checkoutToken.current, state: "COMPLETE", past: true, change: null, message: [`Recorded on ${nairobiDateTime(soldAt)}, the day it was made.`, ...(Array.isArray(body.notes) ? body.notes.map(String) : [])].join(" ") });
  }

  async function submitPayment(event: FormEvent) {
    event.preventDefault();
    if (sending) return;
    if (!rows.length) return setMessage("Add at least one product.");
    if (mpesaLeg && phone.replace(/\D/g, "").length < 9) return setMessage("Enter the M-PESA number that will receive the payment prompt.");
    const cashAmount = mode === "SPLIT" ? Number(splitCash) : total;
    const otherAmount = Number(splitOther);
    if (mode === "SPLIT" && (!(cashAmount > 0) || !(otherAmount > 0))) return setMessage("Enter both amounts. For a single method use Cash or M-PESA on its own.");
    if (mode === "SPLIT" && !splitPaymentBalances(total, [{ amount: cashAmount }, { amount: otherAmount }])) return setMessage(`The two amounts must add up to ${money(total)}.`);
    if (cashLeg && change === null) return setMessage(mode === "SPLIT" ? `The cash handed over is less than the ${money(cashPortion)} cash part of this bill.` : "The cash handed over is less than the amount due.");
    if (askPrescription && !prescriptionSeen) return setMessage("Confirm that you have seen the prescription.");
    if (past) return savePast();
    if (offline) return saveOffline();
    const payments = mode === "SPLIT" ? [
      { method: "CASH", amount: cashAmount, cashReceived: Number(cashReceived) },
      { method: splitMethod, amount: otherAmount, phone },
    ] : [{ method: mode, amount: total, cashReceived: mode === "CASH" ? Number(cashReceived) : undefined, phone }];
    setSending(true); setMessage("");
    const { status, isJson, body } = await sendJson("/api/walk-in-sales", { sessionId: session.id, heldSaleId, customerName, phone, email, checkoutToken: checkoutToken.current, discountAmount: Number(discount) || 0, chargeVat: showVat, items: rows.map((row) => ({ productId: row.id, quantity: row.quantity, ...(row.unit !== row.shelf ? { unitPrice: row.unit } : {}) })), delivery: delivery ? { fee: deliveryFee, address: delivery.address, area: delivery.area || undefined, latitude: delivery.pin?.latitude, longitude: delivery.pin?.longitude } : undefined, payments }, "POST", 45);
    setSending(false);
    if (!isJson || status === 401) {
      // No answer of ours: the server may or may not have the sale. With the same ID it can be kept and sent
      // again without being recorded twice, but only cash is certain to have been paid.
      if (mode !== "CASH") {
        if (status !== 401) unanswered.current = true;
        return setMessage(status === 401 ? "Your sign-in has ended, so no M-PESA request was sent. Take cash, or type the customer's M-PESA code." : "The internet dropped before the server answered. Ask the customer to check their phone: if they have paid, type the M-PESA code from their message; if not, take cash.");
      }
      if (rows.some((row) => row.prescriptionRequired)) return setMessage("The internet dropped. Confirm the prescription below, then complete the sale again: it will be kept on this computer.");
      return saveOffline();
    }
    if (status < 200 || status >= 300) return setMessage(String(body.error || "The sale could not be completed."));
    pollCount.current = 0; unanswered.current = false;
    setSheet(null);
    setSale({ id: Number(body.id), orderNumber: String(body.orderNumber), total: Number(body.total), checkoutToken: checkoutToken.current, state: body.paid ? "COMPLETE" : body.paymentStatus === "FAILED" ? "FAILED" : "WAITING", receiptNumber: body.receiptNumber ? String(body.receiptNumber) : null, change: cashLeg ? change : null, message: String(body.message || (body.paid ? "Sale completed." : "Waiting for payment confirmation.")) });
  }
  async function retryPayment() {
    setSending(true);
    const response = await fetch("/api/payments/retry", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ checkoutToken: sale?.checkoutToken, billingPhone: phone }) }).catch(() => null);
    const body = await response?.json().catch(() => ({}));
    if (!response?.ok) setMessage(body?.error || "The payment could not be retried.");
    else setSale((current) => current ? { ...current, state: body.paymentStatus === "PAID" ? "COMPLETE" : "WAITING", message: body.message || "Approve the new prompt." } : current);
    setSending(false);
  }
  async function cancelPayment() {
    if (!sale) return;
    setSending(true);
    const response = await fetch("/api/payments/cancel", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ checkoutToken: sale.checkoutToken }) }).catch(() => null);
    const body = await response?.json().catch(() => ({}));
    if (!response?.ok) setSale((current) => current ? { ...current, message: body?.error || "The pending sale could not be cancelled." } : current);
    else setSale((current) => current ? { ...current, state: "CANCELLING", message: body.message || "Checking for a late M-PESA confirmation before releasing stock." } : current);
    setSending(false);
  }
  function toggleAutoPrint() { window.localStorage.setItem(PRINT_KEY, String(!autoPrint)); setAutoPrint(!autoPrint); }
  function toggleList() { window.localStorage.setItem(LIST_KEY, String(!list)); setList(!list); }
  function printReceipt() {
    if (!sale) return;
    if (sale.kept) return setPrinting(sale.kept);
    setPrintCount((current) => current + 1);
  }
  const printed = useCallback(() => setPrinting(null), []);
  async function submitManualProof(event: FormEvent) {
    event.preventDefault(); if (manualProof.trim().length < 10) return;
    setSending(true); setMessage("");
    const response = await fetch("/api/payments/manual", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ checkoutToken: sale?.checkoutToken, message: manualProof.trim() }) }).catch(() => null);
    const body = await response?.json().catch(() => ({}));
    if (!response?.ok) setMessage(body?.error || "The receipt could not be checked.");
    else if (body.paid) setSale((current) => current ? { ...current, state: "COMPLETE", message: "Till payment confirmed." } : current);
    else if (body.candidatePayment || body.candidatePayments?.length) setSale((current) => current ? { ...current, state: "VERIFYING", candidate: body.candidatePayment || null, candidates: body.candidatePayments, message: body.message } : current);
    else setSale((current) => current ? { ...current, state: "REVIEWING", message: body.message } : current);
    setSending(false);
  }
  async function confirmTill(candidate: TillCandidate) {
    setSending(true); setMessage("");
    const response = await fetch(`/api/payments/incoming/${candidate.id}/confirm-pos`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ checkoutToken: sale?.checkoutToken }) }).catch(() => null);
    const body = await response?.json().catch(() => ({}));
    if (!response?.ok) setMessage(body?.error || "The Till payment could not be confirmed.");
    else setSale((current) => current ? { ...current, state: "COMPLETE", receiptNumber: body.receiptNumber, message: body.message || "Till payment confirmed." } : current);
    setSending(false);
  }

  const customerFields = <div className={styles.sheetFields}>
    <label className={styles.full}>Name<input value={customerName} onChange={(event) => setCustomerName(event.target.value)} placeholder="Walk-in customer" autoComplete="off"/></label>
    {mpesaLeg && sheet === "PAY" ? null : <label>Phone<input type="tel" inputMode="tel" value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="07XX XXX XXX" autoComplete="off"/></label>}
    <label>Email<input type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="Optional" autoComplete="off"/></label>
    {data.can?.history && !offline ? <button type="button" className={`${styles.findCustomer} ${styles.full}`} onClick={() => { setHistoryStart(phone.trim() || customerName.trim()); setSheet(null); setMessage(""); setPanel("history"); }}><UserSearch/> Find this customer and what they bought before</button> : null}
  </div>;
  const sheetTitle = sheet === "CUSTOMER" ? "Customer details" : `${methods.find(({ id }) => id === mode)?.label ?? ""} payment`;

  return <main className={styles.pos}>
    <header className={styles.top}>
      <Leave href={backHref} className={styles.brand}><img src="/healthfield-icon.png" alt="" width={36} height={36}/><span><strong>Healthfield</strong><small>Pharmacy POS</small></span></Leave>
      <div className={styles.search}>
        <label><Search/><input ref={searchRef} value={query} onChange={(event) => { setQuery(event.target.value); setLimit(TILE_BATCH); }} onKeyDown={searchKey} placeholder="Search or scan a product" aria-label="Search or scan a product" autoComplete="off"/></label>
        <button type="button" onClick={() => setCameraOpen(true)} aria-label="Scan with the camera"><Camera/></button>
      </div>
      <time className={styles.clock}>{nairobiDateTime(clock)}</time>
      <button type="button" className={offline ? styles.offline : styles.online} onClick={openSales} title="Sales on this computer"><i/>{till.signedOut ? "Signed out" : offline ? "No internet" : "Online"}</button>
      <div className={styles.who}><UserRound/><span><strong>{data.cashier.name}</strong><small>{session.branchName} · {session.tillName}</small></span></div>
    </header>
    {strip}

    <nav className={styles.side} aria-label="Point of sale">
      <button type="button" className={panel ? undefined : styles.sideOn} onClick={() => setPanel(null)}><ShoppingCart/><span>Sales</span></button>
      {NAV.filter(({ needs }) => !needs || data.can?.[needs]).map(({ id, label, Icon }) => <button key={id} type="button" className={panel === id ? styles.sideOn : undefined} onClick={() => { setHistoryStart(""); setPanel(id); }}><Icon/><span>{label}</span>{id === "held" && data.heldSales.length ? <b>{data.heldSales.length}</b> : null}</button>)}
      {data.can?.backdate ? <button type="button" className={past ? styles.sideOn : undefined} onClick={past ? endPast : startPast}><CalendarClock/><span>{past ? "End past sales" : "Past sale"}</span></button> : null}
      {data.can?.multiTill || (data.openSessions?.length ?? 0) > 1 ? <button type="button" onClick={() => selling ? setMessage("Finish or clear the sale on the screen first.") : switchTill()}><Repeat/><span>Switch till</span></button> : null}
      <button type="button" onClick={openSales}><CloudUpload/><span>Offline sales</span>{unsentAll ? <b className={till.sales.some(needsAttention) ? styles.badBadge : undefined}>{unsentAll}</b> : null}</button>
      <button type="button" className={styles.sideFoot} role="switch" aria-checked={autoPrint} onClick={toggleAutoPrint}><Printer/><span>Auto-print</span><i className={autoPrint ? styles.switchOn : styles.switch}/></button>
      <button type="button" className={styles.menuToggle} onClick={toggleFullscreen}>{fullscreen ? <Minimize2/> : <Maximize2/>}<span>{fullscreen ? "Exit full screen" : "Full screen"}</span></button>
      {standalone ? null : <button type="button" className={styles.menuToggle} onClick={() => setMenuHidden(!menuHidden)}>{menuHidden ? <PanelLeftOpen/> : <PanelLeftClose/>}<span>{menuHidden ? "Show menu" : "Hide menu"}</span></button>}
      <DownloadPos/>
      <Leave href={backHref}><ChevronLeft/><span>Leave POS</span></Leave>
    </nav>

    <section className={styles.catalogue} aria-label="Products">
      <div className={styles.filters}>
        <div className={styles.tabs}>
          {[{ id: 0, name: "All" }, ...categories].map((category) => <button key={category.id} type="button" aria-pressed={categoryId === category.id} onClick={() => { setCategoryId(category.id); setLimit(TILE_BATCH); }}>{category.name}</button>)}
        </div>
        <button type="button" className={styles.viewToggle} onClick={toggleList} aria-label={list ? "Show products as tiles" : "Show products as a list"}>{list ? <LayoutGrid/> : <List/>}</button>
      </div>
      <div className={list ? styles.list : styles.tiles}>
        {filtered.slice(0, limit).map((product) => {
          const available = availability.get(product.id) || 0;
          const low = available <= (reorderLevels.get(product.id) || 5);
          return <button key={product.id} type="button" className={styles.tile} disabled={sellable(product.id) <= 0} onClick={() => addProduct(product)}>
            <Photo product={product}/>
            <span className={styles.tileName}><strong>{product.name}</strong><small>{[product.packSize, product.brand].filter(Boolean).join(" · ") || product.sku}</small></span>
            <b className={styles.tilePrice}>{money(product.discountPrice ?? product.price)}</b>
            <span className={available <= 0 ? styles.none : low ? styles.low : styles.inStock}>{available <= 0 ? "Out of stock" : `${available} left`}</span>
            {product.prescriptionRequired ? <i className={styles.rx} title="Prescription required">Rx</i> : null}
            {cart[product.id] ? <i className={styles.inCart}>{cart[product.id]}</i> : null}
          </button>;
        })}
        {!filtered.length ? <p className={styles.noProducts}>{query ? `Nothing matches “${query}”${categoryId ? " in this category" : ""}.` : "No products in stock here."}</p> : null}
        {filtered.length > limit ? <button type="button" className={styles.more} onClick={() => setLimit((current) => current + TILE_BATCH)}>Show more ({filtered.length - limit})</button> : null}
      </div>
    </section>

    <section className={`${styles.sale} ${saleOpen ? styles.saleOpen : ""}`} aria-label="Current sale">
      <header>
        <button type="button" className={styles.saleBack} onClick={() => setSaleOpen(false)} aria-label="Back to products"><ChevronLeft/></button>
        <ShoppingCart/><strong>{past ? "Past sale" : "Current sale"}</strong><span>Items: {cartCount}</span>
      </header>
      {past ? <div className={styles.past}>
        <label>Sold on (Kenya time)<input type="datetime-local" value={past.when} max={new Date(clock.getTime() + 3 * 3_600_000).toISOString().slice(0, 16)} onChange={(event) => setPast({ ...past, when: event.target.value })}/></label>
        <label>Why it is entered late<input value={past.reason} maxLength={300} onChange={(event) => setPast({ ...past, reason: event.target.value })} placeholder="e.g. Power cut" autoComplete="off"/></label>
        <label className={styles.pastCash}><input type="checkbox" checked={past.cashInDrawer} onChange={(event) => setPast({ ...past, cashInDrawer: event.target.checked })}/>The cash is in this till&apos;s drawer now</label>
        <button type="button" onClick={endPast}>End past sales</button>
      </div> : null}
      <button type="button" className={styles.customerChip} onClick={() => { setMessage(""); setSheet("CUSTOMER"); }}><UserRound/><strong>{customerSummary || "Walk-in customer"}</strong><span>{customerSummary ? "Edit" : "Add details"}</span></button>
      {past ? null : <button type="button" className={styles.customerChip} disabled={!rows.length} onClick={() => { setMessage(""); setDeliveryOpen(true); }}><Truck/><strong>{delivery ? delivery.address : "Collected at the counter"}</strong><span>{delivery ? money(deliveryFee) : "Add delivery"}</span></button>}
      <div className={styles.cart}>{rows.length ? <div className={styles.cartHead}><span>Item</span><span>Qty</span><span>Price</span><span>Total</span></div> : null}{rows.length ? rows.map((row) => <Fragment key={row.id}>
        <div className={row.id === lastAdded ? `${styles.cartRow} ${styles.cartRowNew}` : styles.cartRow} ref={row.id === lastAdded ? lastRowRef : undefined}>
          <div className={styles.cartItem}><strong title={row.name}>{row.name}</strong>{canEditPrices ? <button type="button" className={styles.priceLink} onClick={() => setEditingPrice((current) => current === row.id ? null : row.id)}>{editingPrice === row.id ? "Done" : "Change price"}</button> : null}{row.unit !== row.shelf ? <em> shelf {amount(row.shelf)}</em> : null}</div>
          <div className={styles.stepper}>
            <button type="button" aria-label={`One less ${row.name}`} onClick={() => setQuantity(row.id, row.quantity - 1)}><Minus/></button>
            <input type="number" min="1" max={row.available} value={row.quantity} aria-label={`Quantity of ${row.name}`} onFocus={(event) => event.target.select()} onKeyDown={digitsOnly} onChange={(event) => { if (Number(event.target.value) >= 1) setQuantity(row.id, Math.floor(Number(event.target.value))); }}/>
            <button type="button" aria-label={`One more ${row.name}`} disabled={row.quantity >= row.available} onClick={() => setQuantity(row.id, row.quantity + 1)}><Plus/></button>
          </div>
          <span>{amount(row.unit)}</span>
          <b>{amount(row.unit * row.quantity)}</b>
          <button type="button" className={styles.remove} aria-label={`Remove ${row.name}`} onClick={() => { setQuantity(row.id, 0); dropPrice(row.id); }}><Trash2/></button>
        </div>
        {canEditPrices && editingPrice === row.id ? <div className={styles.priceEditor}>
          <label htmlFor={`pos-price-${row.id}`}>New price each for this sale <small>Shelf price {money(row.shelf)}</small></label>
          <div className={styles.priceEditorRow}>
            <span>KES</span>
            <input id={`pos-price-${row.id}`} type="number" inputMode="decimal" min="0.01" step=".01" autoFocus value={prices[row.id] ?? String(row.shelf)} onFocus={(event) => event.currentTarget.select()} onKeyDown={(event) => { digitsOnly(event); if (event.key === "Enter") { event.preventDefault(); setEditingPrice(null); } }} onChange={(event) => { const value = event.target.value; setPrices((current) => ({ ...current, [row.id]: value })); }}/>
            <button type="button" className={styles.priceDone} onClick={() => setEditingPrice(null)}>Done</button>
          </div>
          <div className={styles.priceEditorFoot}>
            <button type="button" onClick={() => { dropPrice(row.id); setEditingPrice(null); }}>Use shelf price</button>
            <small>Only this sale changes. Recorded with the shelf price and your name.</small>
          </div>
        </div> : null}
      </Fragment>) : <div className={styles.emptyCart}><ShoppingCart/><strong>Start a new sale</strong><span>Scan, search or tap a product.</span></div>}</div>
      <div className={styles.totals}>
        <p><span>Subtotal</span><b>{money(subtotal)}</b></p>
        <label><span>Discount</span><input type="number" inputMode="decimal" min="0" max={subtotal} step=".01" value={discount} onKeyDown={digitsOnly} onChange={(event) => setDiscount(event.target.value)} placeholder="0.00"/></label>
        {vatRate ? <button type="button" role="switch" aria-checked={showVat} onClick={() => setShowVat((current) => !current)}><span>{vatRateLabel(vatRate)}</span><i className={showVat ? styles.switchOn : styles.switch}/><b>{vatAmount === null ? "Off" : money(vatAmount)}</b></button> : null}
        {delivery ? <p><span>Delivery{delivery.area ? ` · ${delivery.area}` : ""}</span><b>{money(deliveryFee)}</b></p> : null}
        <p className={styles.grand}><span>Total</span><b>{money(total)}</b></p>
      </div>
      <div className={styles.methods} role="group" aria-label="Payment method">
        {methods.map(({ id, label, Icon }) => <button key={id} type="button" aria-pressed={mode === id} onClick={() => setMode(id)}><Icon/>{label}</button>)}
        {!methods.length ? <p className={styles.error}>No payment method is switched on for the POS. Turn one on in settings.</p> : null}
      </div>
      <div className={styles.saleActions}>
        <button type="button" disabled={!rows.length || sending} onClick={() => { if (confirm("Clear this sale?")) clearCart(); }}><RotateCcw/> Clear</button>
        <button type="button" disabled={!rows.length || sending || pastMode} onClick={() => setPanel("held")}><Pause/> Hold</button>
        <button type="button" className={styles.payNow} disabled={!canPay} onClick={payNow}><CheckCircle2/> Pay Now</button>
      </div>
    </section>

    {rows.length && !saleOpen ? <button type="button" className={styles.saleBar} onClick={() => setSaleOpen(true)}><ShoppingCart/><span>{cartCount} item{cartCount === 1 ? "" : "s"}</span><strong>{money(total)}</strong><b>View sale</b></button> : null}
    {message && !sheet && !sale ? <p className={styles.toast} role="status">{message}</p> : null}

    {sheet ? <div className={styles.overlay} role="dialog" aria-modal="true" aria-label={sheetTitle}>
      <form className={styles.sheet} noValidate onChange={() => setMessage("")} onSubmit={sheet === "PAY" ? submitPayment : (event) => { event.preventDefault(); setSheet(null); }}>
        <header><strong>{sheetTitle}</strong><button type="button" aria-label="Close" onClick={() => setSheet(null)}><X/></button></header>
        {sheet === "PAY" ? <div className={styles.sheetTotal}><small>Amount due</small><strong>{money(total)}</strong><span>{cartCount} item{cartCount === 1 ? "" : "s"}{vatAmount !== null ? ` · includes ${vatRateLabel(vatRate)} of ${money(vatAmount)}` : ""}{delivery ? ` · includes delivery of ${money(deliveryFee)}` : ""}</span></div> : null}
        <div className={styles.sheetBody}>
          {sheet === "CUSTOMER" ? customerFields : <>
            {mode === "SPLIT" ? <div className={styles.splitRows}>
              <label className={styles.splitRow}><span>Cash part</span><input autoFocus type="number" inputMode="decimal" min="0" max={total} step=".01" value={splitCash} onChange={(event) => editSplitCash(event.target.value)} onKeyDown={digitsOnly} placeholder="0.00"/></label>
              <div className={styles.splitRow}>{typed ? <span>M-PESA part</span> : <select value={splitMethod} onChange={(event) => setSplitMethod(event.target.value as typeof splitMethod)} aria-label="Second payment method">{data.payment.mpesaEnabled ? <option value="MPESA_EXPRESS">M-PESA prompt</option> : null}{data.payment.manualEnabled ? <option value="MANUAL_MPESA">Till number</option> : null}</select>}<input type="number" inputMode="decimal" min="0" max={total} step=".01" value={splitOther} onChange={(event) => editSplitOther(event.target.value)} onKeyDown={digitsOnly} placeholder="0.00" aria-label="Second payment amount"/></div>
            </div> : null}
            {cashLeg ? <div className={styles.splitRows}>
              <label className={styles.splitRow}><span>Cash received</span><input autoFocus={mode === "CASH"} type="number" inputMode="decimal" min="0" step=".01" value={cashReceived} onChange={(event) => setCashReceived(event.target.value)} onKeyDown={digitsOnly} placeholder="0.00"/></label>
              <div className={styles.tenders}>{tenders.map((value) => <button key={value} type="button" onClick={() => { setCashReceived(String(value)); setMessage(""); }}>{value === tenders[0] ? "Exact" : value.toLocaleString("en-KE")}</button>)}</div>
              <p className={`${styles.changeLine} ${change === null ? styles.changeShort : ""}`}><span>{change === null ? "Still short" : "Change"}</span><strong>{money(change === null ? Math.max(0, cashPortion - (Number(cashReceived) || 0)) : change)}</strong></p>
            </div> : null}
            {mpesaLeg ? <div className={styles.sheetFields}><label className={styles.full}>Customer&apos;s M-PESA number<input autoFocus={mode === "MPESA_EXPRESS"} type="tel" inputMode="tel" value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="07XX XXX XXX" autoComplete="off"/><small>The customer gets a prompt on this phone and approves it with their PIN.</small></label></div> : null}
            {codeLeg ? <>
              <div className={styles.sheetFields}><label className={styles.full}>M-PESA code from the customer&apos;s message<input autoFocus={mode === "MANUAL_MPESA"} value={typedCode} onChange={(event) => setTypedCode(event.target.value)} placeholder="e.g. TLV4K7M2QX" autoComplete="off" autoCapitalize="characters"/>{data.payment.tillNumber ? <small>The customer pays Till {data.payment.tillNumber}{data.payment.accountName ? ` (${data.payment.accountName})` : ""}.</small> : null}</label></div>
              {past ? <p className={styles.methodNote}>The sale counts once this code is matched with the shop&apos;s M-PESA payments.</p> : <p className={styles.unverified}><b>Not verified.</b> Without internet this payment cannot be checked with Safaricom. Look at the amount, the name and the time in the customer&apos;s own message before handing over the goods.</p>}
            </> : null}
            {tillLeg && !typed ? <p className={styles.methodNote}>The customer pays Till <b>{data.payment.tillNumber}</b> next, and Healthfield looks for the matching payment.</p> : null}
            {askPrescription ? <label className={styles.seenPrescription}><input type="checkbox" checked={prescriptionSeen} onChange={(event) => setPrescriptionSeen(event.target.checked)}/><span>I have seen the prescription for {rows.filter((row) => row.prescriptionRequired).map((row) => row.name).join(", ")}.</span></label> : null}
            <details className={styles.moreFields}><summary>Customer details <span>{customerSummary || "optional"}</span></summary>{customerFields}</details>
          </>}
          {message ? <p className={styles.error} role="alert">{message}</p> : null}
        </div>
        <div className={styles.sheetFoot}><button className={styles.confirmPay} disabled={sending || (sheet === "PAY" && !canPay)}>{sending ? <LoaderCircle className={styles.spin}/> : <CheckCircle2/>}{sending ? "Processing…" : sheet === "CUSTOMER" ? "Done" : past ? "Record past sale" : offline || mode === "CASH" ? "Complete sale" : mode === "MPESA_EXPRESS" ? "Send prompt" : "Take payment"}</button></div>
      </form>
    </div> : null}
    {deliveryOpen ? <DeliverySheet
      initial={delivery}
      sessionId={session.id}
      mapsApiKey={offline ? null : data.delivery?.mapsApiKey ?? null}
      items={rows.map((row) => ({ productId: row.id, quantity: row.quantity }))}
      subtotal={net}
      onSave={(next) => { setDelivery(next); setDeliveryOpen(false); setMessage("Delivery added to the sale."); }}
      onRemove={() => { setDelivery(null); setDeliveryOpen(false); setMessage("Delivery removed. The sale is collected at the counter."); }}
      onClose={() => setDeliveryOpen(false)}
    /> : null}
    {cameraOpen ? <CameraScanner onClose={() => setCameraOpen(false)} onCode={handleCameraCode}/> : null}
    {panel ? <PosPanel panel={panel} close={() => setPanel(null)} data={data} session={session} products={data.products} offline={offline} unsent={unsentHere} current={{ cart, discount: Number(discount) || 0, customerName, phone, email }} onHeld={() => { setCart({}); setDiscount(""); setCustomerName(""); setPhone(""); setEmail(""); setPanel(null); void refresh(); }} onResume={(held) => { setCart(Object.fromEntries(held.cart.map((item) => [item.productId, item.quantity]))); setDiscount(String(held.discountAmount || "")); setCustomerName(held.customerName || ""); setPhone(held.phone || ""); setEmail(held.email || ""); setHeldSaleId(held.id); setPanel(null); }} onChanged={() => void refresh()} historyStart={historyStart} onCustomer={(name, number) => { if (name) setCustomerName(name); if (number) setPhone(number); setPanel(null); setMessage(`${name || number} added to the sale.`); }}/> : null}
    {sale?.state === "COMPLETE" && !sale.kept && ((autoPrint && !sale.past) || printCount) ? <iframe key={printCount} className={styles.printFrame} title="Receipt printing" src={`${backHref}/receipts/orders/${sale.id}?autoPrint=1`} onLoad={(event) => { if (!event.currentTarget.contentDocument?.querySelector(".thermal-receipt")) setMessage("The receipt could not be opened for printing. Your account may need the \"View receipts\" permission; ask an administrator. The sale itself is recorded."); }}/> : null}
    {printing ? <OfflineReceipt sale={printing} data={data} branchId={session.branchId} onPrinted={printed}/> : null}
    {sale ? <SaleStatus sale={sale} error={message} backHref={backHref} offline={offline} till={tillLeg ? data.payment : null} sending={sending} manualProof={manualProof} setManualProof={setManualProof} submitManualProof={submitManualProof} confirmTill={confirmTill} retry={retryPayment} cancel={cancelPayment} print={printReceipt} newSale={resetSale}/> : null}
  </main>;
}

/** A product's picture; its initials when it has none, or when the picture cannot load without internet. */
function Photo({ product }: { product: PosProduct }) {
  const [broken, setBroken] = useState("");
  return <span className={styles.photo}>{product.imageUrl && broken !== product.imageUrl ? <Image src={product.imageUrl} alt="" width={120} height={90} unoptimized onError={() => setBroken(product.imageUrl!)}/> : <em aria-hidden="true">{initials(product.name)}</em>}</span>;
}

function SaleStatus({ sale, error, backHref, offline, till, sending, manualProof, setManualProof, submitManualProof, confirmTill, retry, cancel, print, newSale }: { sale: Sale; error: string; backHref: string; offline: boolean; till: PosWorkspaceData["payment"] | null; sending: boolean; manualProof: string; setManualProof: (value: string) => void; submitManualProof: (event: FormEvent) => void; confirmTill: (candidate: TillCandidate) => void; retry: () => void; cancel: () => void; print: () => void; newSale: () => void }) {
  const waiting = ["WAITING", "REVIEWING", "CANCELLING"].includes(sale.state);
  const done = sale.state === "COMPLETE" || sale.state === "CANCELLED";
  const code = sale.kept?.payments.find((part) => part.code)?.code;
  const title = sale.past ? "Past sale recorded" : sale.kept ? "Sale saved" : { COMPLETE: "Sale complete", CANCELLED: "Sale cancelled", CANCELLING: "Cancelling safely", FAILED: "Payment needs action", VERIFYING: "Confirm the payer", REVIEWING: "Checking the receipt", WAITING: till ? "Looking for the payment" : "Waiting for payment" }[sale.state];
  return <div className={styles.overlay} role="dialog" aria-modal="true" aria-label={title}><section className={styles.statusCard}>
    {done ? <CheckCircle2 className={styles.successIcon}/> : waiting ? <LoaderCircle className={`${styles.statusIcon} ${styles.spin}`}/> : <WalletCards className={styles.statusIcon}/>}
    <span className={styles.eyebrow}>{sale.orderNumber}</span><h2>{title}</h2><strong className={styles.statusTotal}>{money(sale.total)}</strong>
    {sale.state === "COMPLETE" && sale.change ? <p className={styles.changeLine}><span>Give change</span><strong>{money(sale.change)}</strong></p> : null}
    {till && !sale.kept && sale.state === "WAITING" ? <p className={styles.tillNote}><span>Customer pays Till</span><b>{till.tillNumber}</b><span>{till.accountName || "Healthfield Pharmacy"}</span></p> : null}
    <p>{sale.message}</p>
    {code ? <p className={styles.unverified}>M-PESA code <b>{code}</b> is <b>not yet verified</b>. It is checked after the sale has been sent.</p> : null}
    {!done && offline ? <p className={styles.unverified}>No internet, so the payment cannot be checked now. The sale is safe on the server and goes on being checked there. You can serve the next customer.</p> : null}
    {error ? <p className={styles.error} role="alert">{error}</p> : null}
    {sale.state === "VERIFYING" ? <div className={styles.candidates}>{[...(sale.candidate ? [sale.candidate] : []), ...(sale.candidates || [])].map((candidate) => <button key={candidate.id} disabled={sending} onClick={() => confirmTill(candidate)}><b>{candidate.payerName || "Payer name unavailable"}</b><span>{candidate.receiptNumber} · {money(candidate.amount)}</span><small>{candidate.accountReference || "No reference"}</small></button>)}</div> : null}
    {["WAITING", "REVIEWING"].includes(sale.state) ? <form className={styles.proof} onSubmit={submitManualProof}><input value={manualProof} onChange={(event) => setManualProof(event.target.value)} placeholder="Receipt code or full M-PESA SMS" aria-label="Receipt code or full M-PESA SMS"/><button disabled={sending || manualProof.trim().length < 10}>Verify receipt</button><small>Only if the payment is slow to appear. Never ask the customer to pay twice.</small></form> : null}
    <div className={styles.statusActions}>
      {sale.state === "COMPLETE" ? <><button type="button" onClick={print}><Printer/> Print receipt</button>{sale.kept ? null : <a className={styles.quiet} href={`${backHref}/receipts/orders/${sale.id}`} target="_blank" rel="noopener">Open receipt</a>}</> : null}
      {sale.state === "FAILED" ? <button type="button" disabled={sending} onClick={retry}>Retry M-PESA</button> : null}
      {["FAILED", "WAITING"].includes(sale.state) ? <button type="button" className={styles.quiet} disabled={sending} onClick={cancel}>Cancel sale</button> : null}
      <button type="button" className={done ? styles.nextSale : undefined} autoFocus={done} onClick={newSale}>{done ? <><Plus/> New sale</> : "Serve next customer"}</button>
    </div>
    {done ? null : <small className={styles.statusHint}>{sale.state === "CANCELLING" ? "Stock is released automatically if no late payment arrives." : "You can serve someone else while this settles. The session cannot close until it does."}</small>}
  </section></div>;
}
