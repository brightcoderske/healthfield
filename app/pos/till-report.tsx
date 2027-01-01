"use client";

import { ArrowRight, ArrowUp, ChevronLeft } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { ask } from "@/app/sales-office/ask";
import { nairobiDateTime } from "@/lib/pos";
import { addDays, kenyaDay } from "@/lib/sales-report";
import { money, type PanelProps } from "./pos-panels";
import type { PosReport } from "./types";
import styles from "./pos.module.css";

type Invoice = {
  id: number; number: string; supplier: string; phone: string | null; invoice: string | null; branch: string; receivedBy: string; session: string; total: number; receivedAt: string;
  /** Only when it was typed in later than it came. */
  enteredAt: string | null; picture: "image" | "pdf" | null;
  items: Array<{ id: number; product: string; packSize: string | null; quantity: number; buyingPrice: number; lineTotal: number; batchNumber: string | null; expiryDate: string | null }>;
};
const day = (value: string) => new Date(`${value.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const received = (value: string) => day(kenyaDay(new Date(value)));

/** Cashiers, stock and sessions of a period, with every delivery as the invoice it came with. */
export function TillReport({ data }: PanelProps) {
  const [to, setTo] = useState(() => kenyaDay(new Date()));
  const [from, setFrom] = useState(() => addDays(kenyaDay(new Date()), -30));
  const [branchId, setBranchId] = useState("");
  const [cashierId, setCashierId] = useState("");
  const [productId, setProductId] = useState("");
  const [report, setReport] = useState<PosReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState("");
  const [open, setOpen] = useState(0);
  const load = useCallback(async () => {
    setLoading(true);
    const params = new URLSearchParams({ from, to, ...(branchId ? { branchId } : {}), ...(cashierId ? { cashierId } : {}), ...(productId ? { productId } : {}) });
    const { data: next, error } = await ask<PosReport>(`/api/pos/reports?${params}`);
    if (next) setReport(next);
    setMessage(error); setLoading(false);
  }, [from, to, branchId, cashierId, productId]);
  useEffect(() => { const timer = window.setTimeout(() => void load(), 0); return () => window.clearTimeout(timer); }, [load]);
  if (open) return <InvoiceView id={open} back={() => setOpen(0)}/>;
  const max = Math.max(1, ...(report?.dailySales.map((row) => row.sales) ?? []));
  return <div className={styles.panelBody}>
    <div className={styles.reportFilters}>
      <input type="date" aria-label="From" value={from} max={to} onChange={(event) => setFrom(event.target.value)}/>
      <input type="date" aria-label="To" value={to} onChange={(event) => setTo(event.target.value)}/>
      <select aria-label="Branch" value={branchId} onChange={(event) => setBranchId(event.target.value)}><option value="">All branches</option>{data.branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}</select>
      <select aria-label="Cashier" value={cashierId} onChange={(event) => setCashierId(event.target.value)}><option value="">All cashiers</option>{(data.cashiers || [data.cashier]).map((cashier) => <option key={cashier.id} value={cashier.id}>{cashier.name}</option>)}</select>
      <select aria-label="Product" value={productId} onChange={(event) => setProductId(event.target.value)}><option value="">All products</option>{data.products.map((product) => <option key={product.id} value={product.id}>{product.name}</option>)}</select>
      <button type="button" onClick={() => void load()}>{loading ? "Loading…" : "Refresh"}</button>
    </div>
    {message ? <p className={styles.error} role="alert">{message}</p> : null}
    {report ? <>
      <div className={styles.reportMetrics}>
        <article><small>Sales</small><b>{money(report.summary.sales)}</b></article><article><small>Transactions</small><b>{report.summary.orders}</b></article><article><small>Discounts</small><b>{money(report.summary.discounts)}</b></article><article><small>Refunds</small><b>{money(report.summary.refunds)}</b></article>
        {report.summary.profit !== null ? <article><small>Profit</small><b>{money(report.summary.profit)}</b></article> : null}
      </div>
      <div className={styles.dailyChart}>{report.dailySales.map((row) => <div key={row.date}><span style={{ height: `${Math.max(3, row.sales / max * 100)}%` }}/><small>{row.date.slice(5)}</small><b>{money(row.sales)}</b></div>)}</div>
      <Invoices list={report.invoices ?? []} open={setOpen}/>
      <div className={styles.reportGrid}>
        <ReportTable title="Payment methods" rows={report.paymentMethods.map((row) => [row.method.replaceAll("_", " "), money(row.amount)])}/>
        <ReportTable title="Cashier performance" rows={report.cashierPerformance.map((row) => [row.cashier, `${row.orders} sales · ${money(row.sales)}`])}/>
        <ReportTable title="Best-selling products" rows={report.bestProducts.map((row) => [row.product, `${row.units} units · ${money(row.sales)}`])}/>
        <ReportTable title="Till sessions" rows={report.sessions.map((row) => [row.sessionNumber, `${money(row.sales)}${row.closedAt ? row.cashDifference ? ` · ${row.cashDifference < 0 ? "short" : "over"} ${money(Math.abs(row.cashDifference))}` : "" : " · open"}`])}/>
        <ReportTable title="Low stock" rows={report.lowStock.map((row) => [`${row.product} · ${row.branch}`, `${row.available} left`])}/>
        <ReportTable title="Expiring products" rows={report.expiringProducts.map((row) => [`${row.product} · ${row.batchNumber || "No batch"}`, `${row.expiryDate} · ${row.quantityRemaining} left`])}/>
      </div>
    </> : null}
  </div>;
}

/** Ten rows, or with the arrow all of them. */
function SeeAll({ count, all, change }: { count: number; all: boolean; change: () => void }) {
  return count > 10 ? <button type="button" className={styles.seeAll} aria-expanded={all} onClick={change}>{all ? <>Show fewer <ArrowUp/></> : <>See all {count} <ArrowRight/></>}</button> : null;
}

function ReportTable({ title, rows }: { title: string; rows: string[][] }) {
  const [all, setAll] = useState(false);
  return <article className={`${styles.reportTable} ${all ? styles.whole : ""}`}><h3>{title}</h3>
    {(all ? rows : rows.slice(0, 10)).map((row, index) => <p key={`${row[0]}-${index}`}><span>{row[0]}</span><b>{row[1]}</b></p>)}
    {!rows.length ? <small>No records for this filter.</small> : null}
    <SeeAll count={rows.length} all={all} change={() => setAll(!all)}/>
  </article>;
}

function Invoices({ list, open }: { list: NonNullable<PosReport["invoices"]>; open: (id: number) => void }) {
  const [all, setAll] = useState(false);
  return <section className={styles.invoices}><h3>Stock received, by invoice</h3>
    {list.length ? <div className={styles.scroll}><table>
      <thead><tr><th>Received</th><th>Supplier</th><th>Invoice</th><th>Products</th><th className={styles.number}>Total</th></tr></thead>
      <tbody>{(all ? list : list.slice(0, 10)).map((row) => <tr key={row.id} onClick={() => open(row.id)}>
        <td>{received(row.receivedAt)}</td><td><button type="button" aria-label={`Open the invoice of ${row.supplier}, ${received(row.receivedAt)}`}>{row.supplier}</button><small>{row.branch}</small></td><td>{row.invoice || "No number"}<small>{row.number}</small></td><td>{row.products}<small>{row.units} units</small></td><td className={styles.number}>{money(row.total)}</td>
      </tr>)}</tbody>
    </table></div> : <small>No stock was received in this period.</small>}
    <SeeAll count={list.length} all={all} change={() => setAll(!all)}/>
  </section>;
}

function InvoiceView({ id, back }: { id: number; back: () => void }) {
  const [invoice, setInvoice] = useState<Invoice | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let old = false;
    void ask<Invoice>(`/api/pos/stock-receipts/${id}`).then(({ data, error: problem }) => { if (!old) { setInvoice(data); setError(problem); } });
    return () => { old = true; };
  }, [id]);
  const picture = `/api/pos/stock-receipts/${id}/image`;
  return <div className={`${styles.panelBody} ${styles.invoice}`}>
    <button type="button" className={styles.backButton} onClick={back}><ChevronLeft/> All invoices</button>
    {error ? <p className={styles.error} role="alert">{error}</p> : !invoice ? <p role="status">Opening the invoice…</p> : <>
      <h3>{invoice.supplier}{invoice.invoice ? ` · Invoice ${invoice.invoice}` : ""}</h3>
      <dl className={styles.invoiceFacts}>
        <div><dt>Received on</dt><dd>{received(invoice.receivedAt)}{invoice.enteredAt ? <small>Entered {nairobiDateTime(invoice.enteredAt)}</small> : null}</dd></div>
        <div><dt>Supplier contact</dt><dd>{invoice.phone ? <a href={`tel:${invoice.phone.replace(/\s/g, "")}`}>{invoice.phone}</a> : "Not recorded"}</dd></div>
        <div><dt>Received by</dt><dd>{invoice.receivedBy}<small>{invoice.branch}</small></dd></div>
        <div><dt>Our number</dt><dd>{invoice.number}<small>{invoice.session}</small></dd></div>
      </dl>
      <div className={styles.scroll}><table>
        <thead><tr><th>Product</th><th>Batch</th><th>Expiry date</th><th className={styles.number}>Quantity</th><th className={styles.number}>Buying price</th><th className={styles.number}>Total</th></tr></thead>
        <tbody>{invoice.items.map((item) => <tr key={item.id}><td>{item.product}<small>{item.packSize}</small></td><td>{item.batchNumber || "–"}</td><td>{item.expiryDate ? day(item.expiryDate) : "–"}</td><td className={styles.number}>{item.quantity}</td><td className={styles.number}>{money(item.buyingPrice)}</td><td className={styles.number}>{money(item.lineTotal)}</td></tr>)}</tbody>
        <tfoot><tr><td colSpan={5}>Invoice total</td><td className={styles.number}>{money(invoice.total)}</td></tr></tfoot>
      </table></div>
      {invoice.picture ? <div className={styles.invoicePaper}><a href={picture} target="_blank" rel="noopener">{invoice.picture === "pdf" ? "Open the supplier's PDF" : "Open the attached picture in full"}</a>{invoice.picture === "image" ? <img src={picture} alt={`The paper invoice of ${invoice.supplier}`}/> : null}</div> : <p className={styles.methodNote}>No photo or PDF was attached to this invoice.</p>}
    </>}
  </div>;
}
