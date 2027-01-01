"use client";

import { Plus, RotateCcw, Trash2 } from "lucide-react";
import Link from "next/link";
import { type FormEvent, useState } from "react";
import { kenyaDay } from "@/lib/sales-report";
import type { PanelProps } from "./pos-panels";
import styles from "./pos.module.css";

type Line = { productId: number; quantity: string; buyingPrice: string; batchNumber: string; expiryDate: string };
/** The same supplier, however it was typed: the server compares names this way too. */
const nameKey = (name: string) => name.replace(/\s+/g, " ").trim().toLocaleLowerCase("en");

/** A delivery with its supplier, paper and products. One that came earlier keeps the day it really came. */
export function StockPanel({ data, products, session, onChanged }: PanelProps) {
  const blank = (): Line => ({ productId: products[0]?.id || 0, quantity: "", buyingPrice: "", batchNumber: "", expiryDate: "" });
  const [today] = useState(() => kenyaDay(new Date()));
  const [receivedOn, setReceivedOn] = useState(today);
  const [supplierName, setSupplierName] = useState("");
  const [supplierPhone, setSupplierPhone] = useState("");
  const [phoneTyped, setPhoneTyped] = useState(false);
  const [invoice, setInvoice] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [fileKey, setFileKey] = useState(0);
  const [lines, setLines] = useState<Line[]>(() => [blank()]);
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const known = supplierName.trim() ? data.suppliers.find((supplier) => nameKey(supplier.name) === nameKey(supplierName)) : undefined;
  const total = lines.reduce((sum, line) => sum + (Number(line.quantity) || 0) * (Number(line.buyingPrice) || 0), 0);

  function changeSupplier(value: string) {
    setSupplierName(value);
    const match = data.suppliers.find((supplier) => nameKey(supplier.name) === nameKey(value));
    if (match?.phone) { setSupplierPhone(match.phone); setPhoneTyped(false); }
    // A number typed by hand for a new supplier stays; one filled in for another supplier does not.
    else if (!phoneTyped) setSupplierPhone("");
  }
  const update = (index: number, change: Partial<Line>) => setLines((current) => current.map((line, at) => at === index ? { ...line, ...change } : line));

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    setSaving(true); setMessage("");
    const form = new FormData();
    form.set("sessionId", String(session.id)); form.set("receivedOn", receivedOn); form.set("supplierName", known?.name ?? supplierName); form.set("supplierPhone", supplierPhone); form.set("supplierInvoice", invoice);
    form.set("items", JSON.stringify(lines.map((line) => ({ ...line, quantity: Number(line.quantity), buyingPrice: Number(line.buyingPrice), expiryDate: line.expiryDate || null }))));
    if (file) form.set("receiptImage", file);
    const response = await fetch("/api/pos/stock-receipts", { method: "POST", body: form }).catch(() => null);
    const body = await response?.json().catch(() => ({}));
    if (!response?.ok) setMessage(body?.error || "Stock could not be received.");
    else {
      setMessage(`${body.receiptNumber} saved. Stock is updated.`);
      setLines([blank()]); setSupplierName(""); setSupplierPhone(""); setPhoneTyped(false); setInvoice(""); setFile(null); setFileKey((key) => key + 1); setReceivedOn(today);
      onChanged();
    }
    setSaving(false);
  }

  return <div className={styles.panelBody}>
    <form onSubmit={save}>
      <div className={styles.formGrid}>
        <label>Date received<input type="date" value={receivedOn} max={today} onChange={(event) => setReceivedOn(event.target.value)} required/><small>{receivedOn && receivedOn < today ? "Recorded on this earlier day. The day it was entered is kept too." : "Choose an earlier day for stock that came before today."}</small></label>
        <label>Invoice / delivery note<input value={invoice} onChange={(event) => setInvoice(event.target.value)} placeholder="Number on the supplier's paper"/></label>
        <label>Supplier<input list="pos-suppliers" value={supplierName} onChange={(event) => changeSupplier(event.target.value)} placeholder="Search or enter a new supplier" autoComplete="off" required/><datalist id="pos-suppliers">{data.suppliers.map((supplier) => <option key={supplier.id} value={supplier.name}>{supplier.phone || "No phone saved yet"}</option>)}</datalist><small>Choose a saved supplier or type a new name. New suppliers are saved automatically.</small></label>
        <label>Supplier contact<input type="tel" value={supplierPhone} onChange={(event) => { setSupplierPhone(event.target.value); setPhoneTyped(true); }} placeholder="Phone number" autoComplete="off"/><small>{known ? known.phone ? "Filled in from the saved supplier. Change it here if it is new." : "No number saved for this supplier yet. Type it once and it is kept." : "Saved with the supplier."}</small></label>
        <label className={styles.full}>Photo or PDF of the invoice<input key={fileKey} type="file" accept="image/*,application/pdf" onChange={(event) => setFile(event.target.files?.[0] || null)}/></label>
      </div>
      <div className={styles.stockToolbar}><span>Products delivered</span><div>{data.cashier.role !== "STAFF" ? <Link href="/admin/products?new=1" target="_blank"><Plus/> Add new product</Link> : null}<button type="button" onClick={onChanged}><RotateCcw/> Refresh products</button></div></div>
      <div className={styles.stockLines}>
        <div className={styles.stockHead} aria-hidden="true"><span>Product</span><span>Quantity</span><span>Buying price</span><span>Batch</span><span>Expiry date</span><span/></div>
        {lines.map((line, index) => <div key={index}>
          <select aria-label={`Product ${index + 1}`} value={line.productId} onChange={(event) => update(index, { productId: Number(event.target.value) })}>{products.map((product) => <option key={product.id} value={product.id}>{product.name}</option>)}</select>
          <input aria-label={`Quantity ${index + 1}`} type="number" min="1" step="1" placeholder="Quantity" value={line.quantity} onChange={(event) => update(index, { quantity: event.target.value })} required/>
          <input aria-label={`Buying price ${index + 1}`} type="number" min=".01" step=".01" placeholder="For one" value={line.buyingPrice} onChange={(event) => update(index, { buyingPrice: event.target.value })} required/>
          <input aria-label={`Batch number ${index + 1} optional`} placeholder="Optional" value={line.batchNumber} onChange={(event) => update(index, { batchNumber: event.target.value })}/>
          <label><span>Expiry date</span><input aria-label={`Expiry date ${index + 1} optional`} title="Expiry date" type="date" value={line.expiryDate} onChange={(event) => update(index, { expiryDate: event.target.value })}/></label>
          <button type="button" aria-label={`Remove product row ${index + 1}`} onClick={() => setLines((current) => current.filter((_, at) => at !== index))}><Trash2/></button>
        </div>)}
      </div>
      <div className={styles.formActions}><button type="button" onClick={() => setLines((current) => [...current, blank()])}><Plus/> Add another line</button><button disabled={saving || !lines.length}>{saving ? "Receiving…" : total ? `Receive stock · KES ${total.toLocaleString("en-KE")}` : "Receive stock"}</button></div>
    </form>
    {message ? <p className={message.includes("saved") ? styles.success : styles.error} role="status">{message}</p> : null}
  </div>;
}
