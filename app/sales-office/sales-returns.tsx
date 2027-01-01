"use client";

import { ChevronLeft, Search } from "lucide-react";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { createCheckoutToken } from "@/lib/checkout-token";
import { everythingLeft, refundAmounts, remainingQuantity, returnProblem, type ReturnableLine, type ReturnableSale } from "@/lib/sale-returns";
import { ask, method, money, when } from "./ask";
import styles from "./sales-office.module.css";

type Row = { id: number; number: string; customer: string; total: number; returned: number; method: string; reference: string | null; sold: string; entered: string | null; shop: string | null; cashier: string | null };
type Detail = {
  id: number; number: string; customer: string; phone: string; method: string; reference: string | null; status: string; paid: boolean; shop: string | null; cashier: string | null; sold: string; entered: string | null; enteredBecause: string | null; discount: number;
  sale: Omit<ReturnableSale, "lines"> & { lines: Array<ReturnableLine & { name: string }> };
  returns: Array<{ id: number; number: string; kind: "RETURN" | "REVERSAL"; reason: string; method: string; reference: string | null; total: number; who: string; at: string; lines: Array<{ name: string; quantity: number; restocked: boolean }> }>;
  drawers: Array<{ id: number; name: string; mine: boolean }>; mayReturn: boolean; mayReverse: boolean;
};
const REFUND = { CASH: "Cash from an open till", MPESA: "M-PESA, already sent back", OTHER: "Another way", NONE: "No money given back" } as const;
type Refund = keyof typeof REFUND;

/** One sale with what was sold, and what this person may do with it. */
export function SaleDetails({ id, sessionId, back, onChanged }: { id: number; sessionId?: number; back: () => void; onChanged?: () => void }) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    const { data, error: problem } = await ask<Detail>(`/api/sales/${id}`);
    if (data) setDetail(data);
    setError(problem);
  }, [id]);
  useEffect(() => { const first = window.setTimeout(() => void load(), 0); return () => window.clearTimeout(first); }, [load]);
  if (!detail) return <div className={styles.stack}><button type="button" className={styles.back} onClick={back}><ChevronLeft/> All sales</button><p className={error ? styles.error : styles.quiet} role="status">{error || "Opening the sale…"}</p></div>;
  return <Sale key={`${detail.id}-${detail.returns.length}`} detail={detail} sessionId={sessionId} back={back} done={() => { void load(); onChanged?.(); }}/>;
}

/** Finds a sale and takes goods back or undoes it. `sessionId` is the till this is opened in, if any. */
export function SalesReturns({ sessionId, onChanged }: { sessionId?: number; onChanged?: () => void }) {
  const [text, setText] = useState("");
  const [sales, setSales] = useState<Row[] | null>(null);
  const [searched, setSearched] = useState("");
  const [open, setOpen] = useState(0);
  const [error, setError] = useState("");
  const load = useCallback(async (q: string) => {
    const { data, error: problem } = await ask<{ sales: Row[] }>("/api/sales", { q });
    if (data) { setSales(data.sales); setSearched(q); }
    setError(problem);
  }, []);
  useEffect(() => { const first = window.setTimeout(() => void load(""), 0); return () => window.clearTimeout(first); }, [load]);
  if (open) return <SaleDetails id={open} sessionId={sessionId} back={() => { setOpen(0); void load(searched); }} onChanged={onChanged}/>;
  return <div className={styles.stack}>
    <form className={styles.search} onSubmit={(event) => { event.preventDefault(); void load(text.trim()); }}><label><Search/><input value={text} onChange={(event) => setText(event.target.value)} placeholder="Order number, M-PESA code, name or phone" aria-label="Find a sale" autoComplete="off"/></label><button>Find sale</button></form>
    {error ? <p className={styles.error} role="alert">{error}</p> : null}
    <section className={styles.card}><h2>{searched ? "Sales found" : "Latest sales"}</h2>{sales === null ? <p className={styles.quiet}>Loading…</p> : !sales.length ? <p className={styles.quiet}>No completed sale matches.</p> : <div className={styles.wide}><table>
      <thead><tr><th>Sale</th><th>Sold on</th><th>Customer</th><th>Payment</th><th>Total</th><th/></tr></thead>
      <tbody>{sales.map((row) => <tr key={row.id} className={styles.opens} onClick={() => setOpen(row.id)}><td>{row.number}<small>{[row.cashier || "Website", row.shop].filter(Boolean).join(" · ")}</small></td><td>{when(row.sold)}{row.entered ? <small>Entered {when(row.entered)}</small> : null}</td><td>{row.customer}</td><td>{method(row.method)}<small>{row.reference}</small></td><td>{money(row.total)}{row.returned ? <small>{row.returned >= row.total ? "All given back" : `${money(row.returned)} given back`}</small> : null}</td><td><button type="button" onClick={() => setOpen(row.id)}>Open</button></td></tr>)}</tbody>
    </table></div>}</section>
  </div>;
}

function Sale({ detail, sessionId, back, done }: { detail: Detail; sessionId?: number; back: () => void; done: () => void }) {
  const { sale } = detail;
  const [kind, setKind] = useState<"RETURN" | "REVERSAL" | null>(null);
  const [counts, setCounts] = useState<Record<number, string>>({});
  const [shelf, setShelf] = useState<Record<number, boolean>>({});
  const [refund, setRefund] = useState<Refund>(detail.drawers.length ? "CASH" : "OTHER");
  const [code, setCode] = useState("");
  const [drawer, setDrawer] = useState(() => (detail.drawers.find((entry) => entry.id === sessionId) ?? detail.drawers.find((entry) => entry.mine) ?? detail.drawers[0])?.id ?? 0);
  const [reason, setReason] = useState("");
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // Kept for this form, so that pressing twice or a lost answer cannot give the money back twice.
  const [token] = useState(createCheckoutToken);
  const left = everythingLeft(sale);
  const picks = kind === "REVERSAL" ? left : sale.lines.flatMap((line) => Number(counts[line.id]) > 0 ? [{ id: line.id, quantity: Number(counts[line.id]) }] : []);
  const problem = kind ? returnProblem(sale, picks) : null;
  const amounts = kind && !problem ? refundAmounts(sale, picks, kind === "REVERSAL") : null;
  const possible = detail.paid && detail.status === "COMPLETED" && left.length > 0;
  function start(next: "RETURN" | "REVERSAL") {
    setKind(next); setError(""); setSure(false);
    if (next === "RETURN" && refund === "NONE") setRefund("OTHER");
    // A mistake at the till never left the shop; goods a customer brings back usually may not be sold again.
    setShelf(Object.fromEntries(sale.lines.map((line) => [line.id, next === "REVERSAL"])));
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (problem || !amounts) return setError(problem || "Choose what is being returned.");
    if (reason.trim().length < 3) return setError("Write the reason in a few words.");
    if (refund === "MPESA" && !code.trim()) return setError("Enter the M-PESA code of the money you sent back.");
    setError("");
    if (!sure) return setSure(true);
    setBusy(true);
    const { data, error: refused } = await ask<{ number: string }>(`/api/sales/${detail.id}/returns`, { kind, token, reason: reason.trim(), refundMethod: refund, refundReference: code.trim() || undefined, drawerId: refund === "CASH" ? drawer : undefined, items: picks.map((pick) => ({ ...pick, restock: Boolean(shelf[pick.id]) })), expectedTotal: amounts.total });
    setBusy(false);
    if (data) done(); else { setError(refused); setSure(false); }
  }
  const change = () => { setSure(false); setError(""); };
  return <div className={styles.stack}>
    <button type="button" className={styles.back} onClick={back}><ChevronLeft/> All sales</button>
    <section className={styles.card}>
      <h2>{detail.number}</h2>
      <dl className={styles.facts}><div><dt>Sold on</dt><dd>{when(detail.sold)}</dd></div>{detail.entered ? <div><dt>Entered later, on</dt><dd>{when(detail.entered)}<small>{detail.enteredBecause}</small></dd></div> : null}<div><dt>Sold by</dt><dd>{detail.cashier || "Website"}<small>{detail.shop}</small></dd></div><div><dt>Customer</dt><dd>{detail.customer}<small>{detail.phone === "Walk-in" ? "" : detail.phone}</small></dd></div><div><dt>Payment</dt><dd>{method(detail.method)}<small>{detail.reference}</small></dd></div><div><dt>Total paid</dt><dd>{money(sale.total)}{sale.returnedTotal ? <small>{money(sale.returnedTotal)} given back</small> : null}</dd></div>{detail.discount ? <div><dt>Discount</dt><dd>{money(detail.discount)}</dd></div> : null}{sale.vat ? <div><dt>VAT</dt><dd>{money(sale.vat)}</dd></div> : null}{sale.deliveryFee ? <div><dt>Delivery</dt><dd>{money(sale.deliveryFee)}</dd></div> : null}</dl>
      <form onSubmit={submit} onChange={change}>
        <div className={styles.wide}><table><thead><tr><th>Product</th><th>Bought</th><th>Paid</th>{kind ? <><th>Coming back</th><th>Back on the shelf</th></> : null}</tr></thead><tbody>{sale.lines.map((line) => <tr key={line.id}><td>{line.name}{line.returnedQuantity ? <small>{line.returnedQuantity} returned before</small> : null}</td><td>{line.quantity}</td><td>{money(line.lineTotal)}</td>{kind ? <><td>{kind === "REVERSAL" ? remainingQuantity(line) : <input type="number" min="0" max={remainingQuantity(line)} step="1" disabled={!remainingQuantity(line)} value={counts[line.id] ?? ""} placeholder="0" aria-label={`How many of ${line.name} come back`} onChange={(event) => setCounts((now) => ({ ...now, [line.id]: event.target.value }))}/>}</td><td><input type="checkbox" checked={Boolean(shelf[line.id])} disabled={!remainingQuantity(line)} aria-label={`Put ${line.name} back on the shelf`} onChange={(event) => setShelf((now) => ({ ...now, [line.id]: event.target.checked }))}/></td></> : null}</tr>)}</tbody></table></div>
        {!kind ? !detail.mayReturn && !detail.mayReverse ? null : possible ? <div className={styles.actions}>{detail.mayReturn ? <button type="button" onClick={() => start("RETURN")}>Return goods</button> : null}{detail.mayReverse ? <button type="button" onClick={() => start("REVERSAL")}>Reverse the whole sale</button> : null}</div> : <p className={styles.quiet}>{left.length ? "Only a paid and completed sale can be returned or reversed." : "Everything in this sale has been given back."}</p>
          : <div className={styles.form}>
            <p className={styles.note}>{kind === "RETURN" ? "Tick \"back on the shelf\" only for goods that may be sold again. The others are recorded as a loss." : "The whole sale is undone. It stays on record, marked as reversed."}</p>
            <label>How is the money given back?<select value={refund} onChange={(event) => setRefund(event.target.value as Refund)}>{(Object.keys(REFUND) as Refund[]).filter((entry) => (entry !== "CASH" || detail.drawers.length) && (entry !== "NONE" || kind === "REVERSAL")).map((entry) => <option key={entry} value={entry}>{REFUND[entry]}</option>)}</select><small>{refund === "MPESA" ? "The system does not send money. Send it from the shop's M-PESA first, then type the code here." : refund === "CASH" ? "The cash this till should hold goes down by this amount." : refund === "NONE" ? "For a sale that was entered by mistake and never paid." : detail.drawers.length ? "The till's cash is not changed." : "No till is open in this shop, so cash cannot come out of a till."}</small></label>
            {refund === "CASH" && detail.drawers.length > 1 ? <label>Which till?<select value={drawer} onChange={(event) => setDrawer(Number(event.target.value))}>{detail.drawers.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}</select></label> : null}
            {refund === "MPESA" || refund === "OTHER" ? <label>{refund === "MPESA" ? "M-PESA code" : "Reference (optional)"}<input value={code} maxLength={120} onChange={(event) => setCode(event.target.value)} autoComplete="off"/></label> : null}
            <label>Reason<input value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} placeholder={kind === "RETURN" ? "e.g. Wrong strength" : "e.g. Entered twice"} autoComplete="off"/></label>
            <p className={styles.sum}><span>{refund === "NONE" ? "Taken off sales" : "Give back"}</span><strong>{money(amounts?.total ?? 0)}</strong>{amounts && (amounts.vat || amounts.delivery) ? <small>{[amounts.vat ? `VAT ${money(amounts.vat)}` : "", amounts.delivery ? `delivery ${money(amounts.delivery)}` : ""].filter(Boolean).join(" and ")} included</small> : null}</p>
            {error || (problem && picks.length) ? <p className={styles.error} role="alert">{error || problem}</p> : null}
            {sure ? <p className={styles.warn} role="alert">This cannot be undone. Check the amount, then press again to record it.</p> : null}
            <div className={styles.actions}><button type="submit" className={styles.main} disabled={busy}>{busy ? "Recording…" : sure ? `Yes, record this ${kind === "RETURN" ? "return" : "reversal"}` : kind === "RETURN" ? "Record return" : "Reverse sale"}</button><button type="button" disabled={busy} onClick={() => setKind(null)}>Cancel</button></div>
          </div>}
      </form>
    </section>
    {detail.returns.length ? <section className={styles.card}><h2>Given back</h2>{detail.returns.map((entry) => <article key={entry.id} className={styles.entry}><header><b>{entry.kind === "RETURN" ? "Return" : "Reversal"} {entry.number}</b><b>{money(entry.total)}</b></header><p>{when(entry.at)} · {entry.who} · {REFUND[entry.method as Refund]}{entry.reference ? ` (${entry.reference})` : ""}</p><p>{entry.lines.map((line) => `${line.quantity} × ${line.name}${line.restocked ? "" : " (not put back)"}`).join(", ")}</p><p>Reason: {entry.reason}</p></article>)}</section> : null}
  </div>;
}
