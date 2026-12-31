"use client";

import { LoaderCircle, Pause, Plus, RotateCcw, Trash2, Truck, X } from "lucide-react";
import Link from "next/link";
import { FormEvent, type KeyboardEvent as ReactKeyboardEvent, useCallback, useEffect, useRef, useState } from "react";
import { nairobiDateTime } from "@/lib/pos";
import { MapPicker, type PinnedLocation } from "@/app/map-picker";
import { parseCoordinates } from "@/lib/coordinates";
import { CustomerHistory } from "@/app/sales-office/customer-history";
import { LiveSales } from "@/app/sales-office/live-sales";
import { SalesReport } from "@/app/sales-office/sales-report";
import { SalesReturns } from "@/app/sales-office/sales-returns";
import type { HeldSale, PosProduct, PosReport, PosWorkspaceData } from "./types";
import styles from "./pos.module.css";

export type Panel = "held" | "stock" | "expense" | "close" | "reports" | "live" | "returns" | "history" | null;
/** A delivered phone or WhatsApp order: where it goes and what the cashier charges for it. */
export type PosDelivery = { address: string; area: string; fee: string; pin: PinnedLocation | null; calculatedFee: number | null };
type PosDeliveryQuote = { available: boolean; fee: number; distanceKm: number; message: string; bandLabel: string | null; branchName: string | null; fallbackReason: string | null };

export const money = (value: number) => `KES ${Number(value || 0).toLocaleString("en-KE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** type="number" still accepts e, E, + and - in most browsers; a till amount never contains them. */
export const digitsOnly = (event: ReactKeyboardEvent<HTMLInputElement>) => { if (["e", "E", "+", "-"].includes(event.key)) event.preventDefault(); };

/**
 * Adds delivery to a till sale: a customer who phoned or sent a WhatsApp and wants it brought to them.
 *
 * The cashier searches the customer's area on the map (or drags the pin), and the fee is calculated
 * from this till's shop with the same distance rules as the website. The cashier can change the fee,
 * for example free delivery for a regular customer; the sale records the calculated fee beside the one
 * charged. Without a Maps key the cashier types the address and the fee.
 */
export function DeliverySheet({ initial, sessionId, mapsApiKey, items, subtotal, onSave, onRemove, onClose }: {
  initial: PosDelivery | null;
  sessionId: number;
  mapsApiKey: string | null;
  items: Array<{ productId: number; quantity: number }>;
  subtotal: number;
  onSave: (delivery: PosDelivery) => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  const [pin, setPin] = useState<PinnedLocation | null>(initial?.pin ?? null);
  const [address, setAddress] = useState(initial?.address ?? "");
  const [area, setArea] = useState(initial?.area ?? "");
  // Until the cashier types a fee, the field follows the calculated one.
  const [fee, setFee] = useState(initial?.fee ?? "");
  const [feeTyped, setFeeTyped] = useState(Boolean(initial));
  const [quote, setQuote] = useState<{ key: string; result: PosDeliveryQuote | null; error: string } | null>(null);
  const [error, setError] = useState("");
  const autoAddress = useRef(initial?.pin?.address ?? "");
  // The exact spot as coordinates or a Google Maps link, for a customer who shares their location.
  const [coordinates, setCoordinates] = useState("");
  const [coordinatesNote, setCoordinatesNote] = useState<{ text: string; error: boolean } | null>(null);
  const pinKey = pin ? `${pin.latitude},${pin.longitude}` : "";
  const itemsKey = JSON.stringify(items);

  useEffect(() => {
    if (!pin) return;
    let cancelled = false;
    const key = pinKey;
    void (async () => {
      const response = await fetch("/api/pos/delivery-quote", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sessionId, latitude: pin.latitude, longitude: pin.longitude, subtotal, items: JSON.parse(itemsKey) }) }).catch(() => null);
      const body = await response?.json().catch(() => ({}));
      if (cancelled) return;
      if (!response?.ok) setQuote({ key, result: null, error: body?.error || "The fee could not be calculated. Type the fee instead." });
      else setQuote({ key, result: body as PosDeliveryQuote, error: "" });
    })();
    return () => { cancelled = true; };
    // pin is captured through pinKey; the basket through itemsKey.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pinKey, itemsKey, sessionId, subtotal]);

  const current = quote && quote.key === pinKey ? quote : null;
  const calculatedFee = current?.result?.available ? current.result.fee : null;
  const shownFee = feeTyped ? fee : calculatedFee !== null ? String(calculatedFee) : fee;
  const changed = calculatedFee !== null && shownFee !== "" && Math.abs((Number(shownFee) || 0) - calculatedFee) > 0.004;

  function choose(next: PinnedLocation | null) {
    setPin(next);
    // Fill the address from the map, unless the cashier has written their own.
    if (next?.address && (!address.trim() || address === autoAddress.current)) {
      setAddress(next.address);
      autoAddress.current = next.address;
    }
  }

  function applyCoordinates() {
    const result = parseCoordinates(coordinates);
    if (!result.ok) return setCoordinatesNote({ text: result.reason, error: true });
    const { latitude, longitude } = result.point;
    // Keeps the address the cashier typed; the pin is what the fee is measured to.
    choose({ latitude, longitude, address: null });
    setCoordinatesNote({ text: `Pin set to ${latitude.toFixed(5)}, ${longitude.toFixed(5)}${result.swapped ? " (the numbers were the wrong way round, so they were swapped)" : ""}.`, error: false });
  }

  function save() {
    if (address.trim().length < 3) return setError("Enter where the delivery is going.");
    const amount = Number(shownFee);
    if (shownFee === "" || !Number.isFinite(amount) || amount < 0) return setError("Enter the delivery fee. Use 0 for free delivery.");
    onSave({ address: address.trim(), area: area.trim(), fee: String(Math.round(amount * 100) / 100), pin, calculatedFee });
  }

  return <div className={styles.overlay} role="dialog" aria-modal="true" aria-label="Delivery">
    <section className={styles.sheet}>
      <header><strong>Delivery</strong><button type="button" aria-label="Close delivery" onClick={onClose}><X/></button></header>
      <div className={styles.sheetBody}>
        <div className={styles.sheetSection}>
          <h3>Where is it going?</h3>
          {mapsApiKey ? <MapPicker value={pin} onChange={choose} height={220} apiKey={mapsApiKey} searchPlaceholder="Search the customer's estate, road or landmark"/> : <p className={styles.methodNote}>Map search is not set up on this site, so type the address and the fee.</p>}
          <div className={styles.coordinatesRow}>
            <label>Exact location (optional)<input value={coordinates} onChange={(event) => { setCoordinates(event.target.value); setCoordinatesNote(null); }} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); applyCoordinates(); } }} placeholder="-1.0956, 37.0144 or a Google Maps link" inputMode="text" autoComplete="off"/></label>
            <button type="button" onClick={applyCoordinates} disabled={!coordinates.trim()}>Use</button>
          </div>
          {coordinatesNote ? <p className={coordinatesNote.error ? styles.quoteWarn : styles.coordinatesSet} role="status">{coordinatesNote.text}</p> : null}
          {pin ? <p className={styles.quoteNote} role="status">{!current ? <><LoaderCircle className={styles.spin}/> Calculating the delivery fee…</>
            : current.error ? current.error
            : current.result && current.result.available ? <>Calculated fee: <b>{money(current.result.fee)}</b>{current.result.distanceKm ? ` · ${current.result.distanceKm} km` : ""}{current.result.branchName ? ` from ${current.result.branchName}` : ""}{current.result.bandLabel ? ` · ${current.result.bandLabel}` : ""}{current.result.fallbackReason ? " · flat fee" : ""}</>
            : current.result?.message || "This location is outside the delivery area. You can still charge a fee by hand."}</p> : null}
        </div>
        <div className={styles.sheetSection}>
          <div className={styles.sheetFields}>
            <label className={styles.full}>Delivery address<textarea rows={2} value={address} onChange={(event) => setAddress(event.target.value)} placeholder="Estate, road, building, house or gate"/></label>
            <label>Area (optional)<input value={area} onChange={(event) => setArea(event.target.value)} placeholder="e.g. Juja, Gate C"/></label>
            <label>Delivery fee (KES)<input type="number" inputMode="decimal" min="0" step=".01" value={shownFee} onKeyDown={digitsOnly} onChange={(event) => { setFee(event.target.value); setFeeTyped(true); }} placeholder="0.00"/></label>
          </div>
          {changed ? <p className={styles.quoteWarn}>You changed the fee from the calculated {money(calculatedFee!)}. The sale records both. <button type="button" onClick={() => { setFeeTyped(false); setFee(""); }}>Use {money(calculatedFee!)}</button></p> : null}
        </div>
        {error ? <p className={styles.error}>{error}</p> : null}
      </div>
      <div className={styles.sheetFoot}>
        {initial ? <button type="button" className={styles.deliveryRemove} onClick={onRemove}>Remove delivery</button> : null}
        <button type="button" className={styles.confirmPay} onClick={save}><Truck/> {initial ? "Update delivery" : "Add delivery"}</button>
      </div>
    </section>
  </div>;
}

type DetectorApi = { detect(source: CanvasImageSource): Promise<Array<{ rawValue: string }>> };

/** The camera is best-effort: it must never block the cashier, so every failure falls back to typing the code. */
export function CameraScanner({ onClose, onCode }: { onClose: () => void; onCode: (code: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const codeRef = useRef(onCode);
  const [message, setMessage] = useState("Starting camera…");
  const [live, setLive] = useState(false);
  const [manual, setManual] = useState("");
  useEffect(() => { codeRef.current = onCode; }, [onCode]);
  useEffect(() => {
    let stream: MediaStream | null = null; let stopped = false; let timer = 0;
    async function start() {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
        return setMessage("Browsers only open the camera on a secure (https) address. Open the POS over https or on this computer, use a USB or Bluetooth scanner, or type the barcode below.");
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
      } catch (error) {
        const name = error instanceof DOMException ? error.name : "";
        return setMessage(name === "NotAllowedError" ? "Camera access is blocked for this site. Allow the camera in your browser settings and try again, or type the barcode below."
          : name === "NotFoundError" || name === "OverconstrainedError" ? "No camera was found on this device. Use a USB or Bluetooth scanner, or type the barcode below."
          : name === "NotReadableError" ? "The camera is already in use by another app. Close it and try again, or type the barcode below."
          : "The camera could not be started. Type the barcode below instead.");
      }
      if (stopped || !video.current) { stream.getTracks().forEach((track) => track.stop()); return; }
      video.current.srcObject = stream;
      await video.current.play().catch(() => {});
      setLive(true);
      const Detector = (window as unknown as { BarcodeDetector?: new (options?: { formats?: string[] }) => DetectorApi }).BarcodeDetector;
      let detector: DetectorApi | null = null;
      try { detector = Detector ? new Detector({ formats: ["ean_13", "ean_8", "code_128", "code_39", "upc_a", "upc_e", "itf"] }) : null; } catch { detector = null; }
      if (!detector) return setMessage("This browser cannot read barcodes automatically. Read the code on screen and type it below, or use a USB or Bluetooth scanner.");
      setMessage("Hold the barcode inside the frame.");
      async function detect() {
        if (stopped || !video.current) return;
        const codes = await detector!.detect(video.current).catch(() => [] as Array<{ rawValue: string }>);
        const value = codes[0]?.rawValue?.trim();
        if (value) return codeRef.current(value);
        timer = window.setTimeout(detect, 300);
      }
      timer = window.setTimeout(detect, 400);
    }
    void start();
    return () => { stopped = true; window.clearTimeout(timer); stream?.getTracks().forEach((track) => track.stop()); };
  }, []);
  function submitManual(event: FormEvent) { event.preventDefault(); const value = manual.trim(); if (value.length >= 3) codeRef.current(value); }
  return <div className={styles.overlay}><section className={styles.camera}>
    <header><strong>Scan a barcode</strong><button type="button" aria-label="Close the scanner" onClick={onClose}><X/></button></header>
    <div className={live ? styles.cameraView : `${styles.cameraView} ${styles.cameraOff}`}><video ref={video} playsInline muted/>{live ? <i/> : null}</div>
    <p>{message}</p>
    <form className={styles.manualCode} onSubmit={submitManual}>
      <input value={manual} onChange={(event) => setManual(event.target.value)} placeholder="Type or scan the barcode / SKU" inputMode="text" autoComplete="off"/>
      <button disabled={manual.trim().length < 3}>Add</button>
    </form>
  </section></div>;
}

type PanelProps = { panel: Exclude<Panel, null>; close: () => void; data: PosWorkspaceData; session: NonNullable<PosWorkspaceData["activeSession"]>; products: PosProduct[]; current: { cart: Record<number, number>; discount: number; customerName: string; phone: string; email: string }; onHeld: () => void; onResume: (held: HeldSale) => void; onChanged: () => void; offline: boolean; unsent: number; historyStart: string; onCustomer: (name: string, phone: string) => void };
const TITLES: Record<Exclude<Panel, null>, string> = { held: "Held sales", stock: "Receive stock", expense: "Session expenses", reports: "Reports", live: "Sales today, live", returns: "Returns and reversals", history: "Customer history", close: "Close session" };
export function PosPanel(props: PanelProps) {
  return <div className={styles.overlay}><section className={styles.drawer}><header><h2>{TITLES[props.panel]}</h2><button aria-label="Close" onClick={props.close}><X/></button></header>{props.offline ? <p className={styles.needsInternet} role="status">This needs internet. You can go on selling, and come back here when the till is online again.</p> : null}{props.panel === "held" ? <HeldPanel {...props}/> : props.panel === "stock" ? <StockPanel {...props}/> : props.panel === "expense" ? <ExpensePanel {...props}/> : props.panel === "reports" ? <ReportsPanel {...props}/> : props.panel === "live" ? <div className={styles.panelBody}><LiveSales/></div> : props.panel === "returns" ? <div className={styles.panelBody}><SalesReturns sessionId={props.session.id} onChanged={props.onChanged}/></div> : props.panel === "history" ? <div className={styles.panelBody}><CustomerHistory start={props.historyStart} onUse={props.onCustomer}/></div> : <ClosePanel {...props}/>}</section></div>;
}

function HeldPanel({ data, session, current, onHeld, onResume, onChanged }: PanelProps) {
  const [label, setLabel] = useState(current.customerName || `Held ${nairobiDateTime(new Date())}`); const [message, setMessage] = useState("");
  async function hold() { const cart = Object.entries(current.cart).map(([productId, quantity]) => ({ productId: Number(productId), quantity })); if (!cart.length) return setMessage("There is no current sale to hold."); const response = await fetch("/api/pos/held-sales", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sessionId: session.id, label, customerName: current.customerName, phone: current.phone, email: current.email, cart, discountAmount: current.discount }) }).catch(() => null); const body = await response?.json().catch(() => ({})); if (!response?.ok) setMessage(body?.error || "Sale could not be held."); else onHeld(); }
  async function act(held: HeldSale, action: "RESUME" | "CANCEL") { const response = await fetch(`/api/pos/held-sales/${held.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }) }).catch(() => null); if (!response?.ok) setMessage("This could not be done. Check the internet and try again."); else { if (action === "RESUME") onResume(held); else onChanged(); } }
  return <div className={styles.panelBody}><div className={styles.holdCurrent}><input value={label} onChange={(event) => setLabel(event.target.value)} placeholder="Name this held sale"/><button onClick={hold}><Pause/> Hold current sale</button></div>{message ? <p className={styles.error}>{message}</p> : null}<div className={styles.recordList}>{data.heldSales.map((held) => <article key={held.id}><div><strong>{held.label}</strong><span>{held.cart.reduce((sum, row) => sum + row.quantity, 0)} item(s) · {nairobiDateTime(held.heldAt)}</span></div><button onClick={() => act(held, "RESUME")}>Resume</button><button onClick={() => act(held, "CANCEL")}><Trash2/></button></article>)}{!data.heldSales.length ? <p>No held sales in this session.</p> : null}</div></div>;
}

function ExpensePanel({ data, session, onChanged }: PanelProps) {
  const [category, setCategory] = useState("Petty cash"); const [description, setDescription] = useState(""); const [amount, setAmount] = useState(""); const [paymentMethod, setPaymentMethod] = useState<"CASH" | "MPESA" | "OTHER">("CASH"); const [reference, setReference] = useState(""); const [message, setMessage] = useState(""); const [saving, setSaving] = useState(false);
  async function save(event: FormEvent) { event.preventDefault(); if (saving) return; setSaving(true); setMessage(""); const recorded = Number(amount) || 0; const response = await fetch("/api/pos/expenses", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sessionId: session.id, category, description, amount, paymentMethod, reference }) }).catch(() => null); const body = await response?.json().catch(() => ({})); if (!response?.ok) setMessage(body?.error || "Expense could not be recorded."); else { setDescription(""); setAmount(""); setReference(""); setMessage(`Recorded ${money(recorded)} against this session.`); onChanged(); } setSaving(false); }
  async function remove(id: number) { if (!confirm("Remove this expense from the open session?")) return; const response = await fetch(`/api/pos/expenses/${id}`, { method: "DELETE" }).catch(() => null); if (response?.ok) onChanged(); else setMessage("The expense could not be removed. Check the internet and try again."); }
  return <div className={styles.panelBody}><form className={styles.formGrid} onSubmit={save}><label>Category<select value={category} onChange={(event) => setCategory(event.target.value)}><option>Petty cash</option><option>Transport</option><option>Utilities</option><option>Supplies</option><option>Staff welfare</option><option>Other</option></select></label><label>Amount<input type="number" min=".01" step=".01" value={amount} onChange={(event) => setAmount(event.target.value)} required/></label><label>Paid through<select value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value as typeof paymentMethod)}><option value="CASH">Cash drawer</option><option value="MPESA">M-PESA</option><option value="OTHER">Other</option></select></label><label>Reference / voucher<input value={reference} onChange={(event) => setReference(event.target.value)}/></label><label className={styles.full}>Description<input value={description} onChange={(event) => setDescription(event.target.value)} required/></label><button disabled={saving}>{saving ? "Recording…" : "Record expense"}</button></form>{message ? <p className={message.startsWith("Recorded") ? styles.success : styles.error}>{message}</p> : null}<div className={styles.recordList}>{data.expenses.map((expense) => <article key={expense.id}><div><strong>{expense.category} · {money(expense.amount)}</strong><span>{expense.description} · {expense.paymentMethod} · {nairobiDateTime(expense.incurredAt)}</span></div><button onClick={() => remove(expense.id)}><Trash2/></button></article>)}{!data.expenses.length ? <p>No expenses in this session.</p> : null}</div></div>;
}

type StockLine = { productId: number; quantity: string; buyingPrice: string; batchNumber: string; expiryDate: string };
function StockPanel({ data, products, session, onChanged }: PanelProps) {
  const [supplierName, setSupplierName] = useState(""); const [supplierPhone, setSupplierPhone] = useState(""); const [invoice, setInvoice] = useState(""); const [file, setFile] = useState<File | null>(null); const [lines, setLines] = useState<StockLine[]>([{ productId: products[0]?.id || 0, quantity: "", buyingPrice: "", batchNumber: "", expiryDate: "" }]); const [message, setMessage] = useState(""); const [saving, setSaving] = useState(false);
  function changeSupplier(value: string) { setSupplierName(value); const match = data.suppliers.find((supplier) => supplier.name.toLocaleLowerCase() === value.trim().toLocaleLowerCase()); setSupplierPhone(match?.phone || ""); }
  function update(index: number, change: Partial<StockLine>) { setLines((current) => current.map((line, lineIndex) => lineIndex === index ? { ...line, ...change } : line)); }
  async function save(event: FormEvent) { event.preventDefault(); setSaving(true); setMessage(""); const form = new FormData(); form.set("sessionId", String(session.id)); form.set("supplierName", supplierName); form.set("supplierPhone", supplierPhone); form.set("supplierInvoice", invoice); form.set("items", JSON.stringify(lines.map((line) => ({ ...line, quantity: Number(line.quantity), buyingPrice: Number(line.buyingPrice), expiryDate: line.expiryDate || null })))); if (file) form.set("receiptImage", file); const response = await fetch("/api/pos/stock-receipts", { method: "POST", body: form }).catch(() => null); const body = await response?.json().catch(() => ({})); if (!response?.ok) setMessage(body?.error || "Stock could not be received."); else { setMessage(`${body.receiptNumber} saved. Stock is updated.`); setLines([{ productId: products[0]?.id || 0, quantity: "", buyingPrice: "", batchNumber: "", expiryDate: "" }]); setSupplierName(""); setSupplierPhone(""); setInvoice(""); setFile(null); onChanged(); } setSaving(false); }
  return <div className={styles.panelBody}><form onSubmit={save}><div className={styles.formGrid}><label>Supplier<input list="pos-suppliers" value={supplierName} onChange={(event) => changeSupplier(event.target.value)} placeholder="Search or enter a new supplier" autoComplete="off" required/><datalist id="pos-suppliers">{data.suppliers.map((supplier) => <option key={supplier.id} value={supplier.name}>{supplier.phone || "Saved supplier"}</option>)}</datalist><small>Choose a saved supplier or type a new name. New suppliers are saved automatically.</small></label><label>Supplier phone<input value={supplierPhone} onChange={(event) => setSupplierPhone(event.target.value)} placeholder="Filled from saved supplier"/></label><label>Invoice / delivery note<input value={invoice} onChange={(event) => setInvoice(event.target.value)}/></label><label>Receipt image or PDF<input type="file" accept="image/*,application/pdf" onChange={(event) => setFile(event.target.files?.[0] || null)}/></label></div><div className={styles.stockToolbar}><span>Products delivered</span><div>{data.cashier.role !== "STAFF" ? <Link href="/admin/products?new=1" target="_blank"><Plus/> Add new product</Link> : null}<button type="button" onClick={onChanged}><RotateCcw/> Refresh products</button></div></div><div className={styles.stockLines}>{lines.map((line, index) => <div key={index}><select aria-label={`Product ${index + 1}`} value={line.productId} onChange={(event) => update(index, { productId: Number(event.target.value) })}>{products.map((product) => <option key={product.id} value={product.id}>{product.name}</option>)}</select><input aria-label={`Quantity ${index + 1}`} type="number" min="1" step="1" placeholder="Quantity" value={line.quantity} onChange={(event) => update(index, { quantity: event.target.value })} required/><input aria-label={`Buying price ${index + 1}`} type="number" min=".01" step=".01" placeholder="Buying price" value={line.buyingPrice} onChange={(event) => update(index, { buyingPrice: event.target.value })} required/><input aria-label={`Batch number ${index + 1} optional`} placeholder="Batch (optional)" value={line.batchNumber} onChange={(event) => update(index, { batchNumber: event.target.value })}/><input aria-label={`Expiry date ${index + 1} optional`} type="date" value={line.expiryDate} onChange={(event) => update(index, { expiryDate: event.target.value })}/><button type="button" aria-label={`Remove product row ${index + 1}`} onClick={() => setLines((current) => current.filter((_, lineIndex) => lineIndex !== index))}><Trash2/></button></div>)}</div><div className={styles.formActions}><button type="button" onClick={() => setLines((current) => [...current, { productId: products[0]?.id || 0, quantity: "", buyingPrice: "", batchNumber: "", expiryDate: "" }])}><Plus/> Add another line</button><button disabled={saving}>{saving ? "Receiving…" : "Receive stock"}</button></div></form>{message ? <p className={message.includes("saved") ? styles.success : styles.error}>{message}</p> : null}</div>;
}

function ClosePanel({ data, session, onChanged, close, unsent }: PanelProps) {
  const totals = data.totals; const [actual, setActual] = useState(""); const [notes, setNotes] = useState(""); const [message, setMessage] = useState(""); const [saving, setSaving] = useState(false); const [confirming, setConfirming] = useState(false); const difference = (Number(actual) || 0) - (totals?.expectedCash || 0);
  async function submit(event: FormEvent) { event.preventDefault(); if (!confirming) { setConfirming(true); return; } setSaving(true); const response = await fetch(`/api/pos/sessions/${session.id}/close`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ actualCash: actual, notes }) }).catch(() => null); const body = await response?.json().catch(() => ({})); if (!response?.ok) { setMessage(body?.error || "Session could not be closed."); setConfirming(false); } else { const branchStatus = body.notifications?.branchFullyClosed ? "This was the branch's last open session." : body.notifications?.remainingOpenSessions ? `${body.notifications.remainingOpenSessions} other branch session(s) remain open.` : ""; setMessage(`Session closed. ${branchStatus} Email ${body.notifications?.emailSent ? "sent" : "not sent"}; ${body.notifications?.smsSent || 0} SMS delivered.`); onChanged(); window.setTimeout(close, 1600); } setSaving(false); }
  return <div className={styles.panelBody}>{unsent ? <p className={styles.error} role="alert">{unsent} sale{unsent === 1 ? " is" : "s are"} still on this computer and not in the figures below. Close the session after {unsent === 1 ? "it has" : "they have"} been sent or settled. See &ldquo;Sales on this computer&rdquo;.</p> : null}<div className={styles.closeSummary}><p><span>Opening float</span><b>{money(session.openingFloat)}</b></p><p><span>Opening cash</span><b>{money(session.openingCash)}</b></p><p><span>Cash sales</span><b>{money(totals?.cashSales || 0)}</b></p><p><span>M-PESA sales</span><b>{money((totals?.mpesaSales || 0) + (totals?.manualSales || 0))}</b></p><p><span>Discounts</span><b>{money(totals?.discounts || 0)}</b></p><p><span>Expenses</span><b>{money(totals?.expenses || 0)}</b></p>{totals?.returns ? <p><span>Returns paid in cash</span><b>{money(totals.returns)}</b></p> : null}{totals?.pastCash ? <p><span>Cash from past sales</span><b>{money(totals.pastCash)}</b></p> : null}<p className={styles.expected}><span>Expected cash</span><b>{money(totals?.expectedCash ?? session.openingCash)}</b></p></div><form className={styles.formGrid} onSubmit={submit}><label>Actual cash counted<input type="number" min="0" step=".01" value={actual} onChange={(event) => { setActual(event.target.value); setConfirming(false); }} required/><small className={difference < 0 ? styles.low : styles.inStock}>{actual ? `${difference < 0 ? "Shortage" : "Surplus"}: ${money(Math.abs(difference))}` : "Count the complete drawer."}</small></label><label className={styles.full}>Closing notes<textarea value={notes} onChange={(event) => { setNotes(event.target.value); setConfirming(false); }} rows={3}/></label>{confirming ? <div className={`${styles.confirmClose} ${styles.full}`} role="alert"><strong>Lock this cashier session?</strong><span>No more sales, expenses or stock receipts can be added. The session-specific branch report will be sent to the owner.</span><div><button type="button" onClick={() => setConfirming(false)}>Keep session open</button><button type="submit" disabled={saving}>{saving ? "Closing…" : "Yes, close and report"}</button></div></div> : <button disabled={saving || unsent > 0}>Close and send report</button>}</form>{message ? <p className={message.startsWith("Session closed") ? styles.success : styles.error}>{message}</p> : null}<small>The PDF covers this exact cashier, branch, till and session. A branch-closed SMS is used only when no other session remains open there.</small></div>;
}

function ReportsPanel(props: PanelProps) {
  const [tills, setTills] = useState(false);
  return <><div className={styles.reportTabs} role="group" aria-label="Report"><button type="button" aria-pressed={!tills} onClick={() => setTills(false)}>Sales and expenses</button><button type="button" aria-pressed={tills} onClick={() => setTills(true)}>Cashiers, stock and sessions</button></div>{tills ? <TillReport {...props}/> : <div className={styles.panelBody}><SalesReport inTill/></div>}</>;
}

function TillReport({ data }: PanelProps) {
  const kenyaDate = (date: Date) => { const parts = new Intl.DateTimeFormat("en", { timeZone: "Africa/Nairobi", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date); const value = Object.fromEntries(parts.map((part) => [part.type, part.value])); return `${value.year}-${value.month}-${value.day}`; }; const today = kenyaDate(new Date()); const monthAgo = kenyaDate(new Date(Date.now() - 30 * 24 * 60 * 60_000)); const [from, setFrom] = useState(monthAgo); const [to, setTo] = useState(today); const [branchId, setBranchId] = useState(""); const [cashierId, setCashierId] = useState(""); const [productId, setProductId] = useState(""); const [report, setReport] = useState<PosReport | null>(null); const [loading, setLoading] = useState(false); const [message, setMessage] = useState("");
  const load = useCallback(async () => { setLoading(true); setMessage(""); const params = new URLSearchParams({ from, to }); if (branchId) params.set("branchId", branchId); if (cashierId) params.set("cashierId", cashierId); if (productId) params.set("productId", productId); const response = await fetch(`/api/pos/reports?${params}`).catch(() => null); const body = await response?.json().catch(() => ({})); if (!response?.ok) setMessage(body?.error || "Reports could not be loaded."); else setReport(body); setLoading(false); }, [from, to, branchId, cashierId, productId]);
  useEffect(() => { void load(); }, [load]); const max = Math.max(1, ...(report?.dailySales.map((row) => row.sales) || [1]));
  return <div className={styles.panelBody}><div className={styles.reportFilters}><input type="date" value={from} onChange={(event) => setFrom(event.target.value)}/><input type="date" value={to} onChange={(event) => setTo(event.target.value)}/><select value={branchId} onChange={(event) => setBranchId(event.target.value)}><option value="">All branches</option>{data.branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}</select><select value={cashierId} onChange={(event) => setCashierId(event.target.value)}><option value="">All cashiers</option>{(data.cashiers || [data.cashier]).map((cashier) => <option key={cashier.id} value={cashier.id}>{cashier.name}</option>)}</select><select value={productId} onChange={(event) => setProductId(event.target.value)}><option value="">All products</option>{data.products.map((product) => <option key={product.id} value={product.id}>{product.name}</option>)}</select><button onClick={load}>{loading ? "Loading…" : "Apply"}</button></div>{message ? <p className={styles.error}>{message}</p> : null}{report ? <><div className={styles.reportMetrics}><article><small>Sales</small><b>{money(report.summary.sales)}</b></article><article><small>Transactions</small><b>{report.summary.orders}</b></article><article><small>Discounts</small><b>{money(report.summary.discounts)}</b></article><article><small>Refunds</small><b>{money(report.summary.refunds)}</b></article>{report.summary.profit !== null ? <article><small>Profit</small><b>{money(report.summary.profit)}</b></article> : null}</div><div className={styles.dailyChart}>{report.dailySales.map((row) => <div key={row.date}><span style={{ height: `${Math.max(3, row.sales / max * 100)}%` }}/><small>{row.date.slice(5)}</small><b>{money(row.sales)}</b></div>)}</div><div className={styles.reportGrid}><ReportTable title="Payment methods" rows={report.paymentMethods.map((row) => [row.method.replaceAll("_", " "), money(row.amount)])}/><ReportTable title="Cashier performance" rows={report.cashierPerformance.map((row) => [row.cashier, `${row.orders} sales · ${money(row.sales)}`])}/><ReportTable title="Best-selling products" rows={report.bestProducts.map((row) => [row.product, `${row.units} units · ${money(row.sales)}`])}/><ReportTable title="Cash differences" rows={report.sessions.filter((row) => row.cashDifference !== null).map((row) => [row.sessionNumber, `${row.cashDifference! < 0 ? "Short " : "Over "}${money(Math.abs(row.cashDifference!))}`])}/><ReportTable title="Low stock" rows={report.lowStock.map((row) => [`${row.product} · ${row.branch}`, `${row.available} left`])}/><ReportTable title="Expiring products" rows={report.expiringProducts.map((row) => [`${row.product} · ${row.batchNumber || "No batch"}`, `${row.expiryDate} · ${row.quantityRemaining} left`])}/><ReportTable title="Stock received" rows={report.stockReceived.map((row) => [`${row.product} · ${row.supplier}`, `${row.quantity} @ ${money(Number(row.buyingPrice))}`])}/></div></> : null}</div>;
}
function ReportTable({ title, rows }: { title: string; rows: string[][] }) { return <article className={styles.reportTable}><h3>{title}</h3>{rows.slice(0, 10).map((row, index) => <p key={`${row[0]}-${index}`}><span>{row[0]}</span><b>{row[1]}</b></p>)}{!rows.length ? <small>No records for this filter.</small> : null}</article>; }
