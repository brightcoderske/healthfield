"use client";

import { useCallback, useEffect, useState } from "react";
import type { Figures } from "@/lib/sales-report";
import { ask, method, money, when } from "./ask";
import { COLOURS, Columns } from "./chart";
import { SaleDetails } from "./sales-returns";
import styles from "./sales-office.module.css";

type Live = {
  at: string; branchId: number | null; shops: Array<{ id: number; name: string }>; total: Figures; yesterdayByNow: number; tillSales: number; websiteSales: number;
  hours: Array<Figures & { hour: string }>; methods: Array<{ method: string; amount: number }>; byShop: Array<{ shop: string; orders: number; sales: number }>;
  sessions: Array<{ id: number; cashier: string; till: string; shop: string; opened: string; orders: number; sales: number }>;
  latest: Array<{ id: number; number: string; total: number; returned: number; method: string; sold: string; shop: string | null; cashier: string | null }>;
};
const EVERY_SECONDS = 15;

export function LiveSales({ sessionId, onChanged }: { sessionId?: number; onChanged?: () => void }) {
  const [open, setOpen] = useState(0);
  const [live, setLive] = useState<Live | null>(null);
  const [branch, setBranch] = useState("");
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    const { data, error: problem } = await ask<Live>(`/api/reports/live${branch ? `?branchId=${branch}` : ""}`);
    if (data) setLive(data);
    setError(problem);
  }, [branch]);
  useEffect(() => {
    let timer = 0; let stopped = false;
    // Nobody is looking at a hidden page, so it asks again only when it is shown.
    const next = async () => { window.clearTimeout(timer); if (document.visibilityState === "visible") await load(); if (!stopped) timer = window.setTimeout(next, EVERY_SECONDS * 1000); };
    const shown = () => { if (document.visibilityState === "visible") void next(); };
    timer = window.setTimeout(next, 0);
    document.addEventListener("visibilitychange", shown);
    return () => { stopped = true; window.clearTimeout(timer); document.removeEventListener("visibilitychange", shown); };
  }, [load]);
  if (open) return <SaleDetails id={open} sessionId={sessionId} back={() => { setOpen(0); void load(); }} onChanged={onChanged}/>;
  if (!live) return <p className={error ? styles.error : styles.quiet} role="status">{error || "Loading today's sales…"}</p>;
  const { total } = live;
  const ahead = total.sales - live.yesterdayByNow;
  return <div className={styles.stack}>
    <div className={styles.filters}>
      {live.shops.length > 1 ? <label>Shop<select value={branch} onChange={(event) => setBranch(event.target.value)}><option value="">All shops</option>{live.shops.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}</select></label> : null}
      <p className={styles.fresh} role="status"><i className={error ? styles.stale : undefined}/>{error ? `Not updating: ${error}` : `Live. Updated ${new Date(live.at).toLocaleTimeString("en-GB", { timeZone: "Africa/Nairobi" })}`}</p>
    </div>
    <div className={styles.tiles}>
      <article className={styles.hero}><small>Sold so far today</small><strong>{money(total.sales)}</strong><span>{live.yesterdayByNow ? `${money(Math.abs(ahead))} ${ahead >= 0 ? "more" : "less"} than yesterday by this time` : "Nothing was sold yesterday by this time"}</span></article>
      <article><small>Sales made</small><strong>{total.orders}</strong><span>{total.orders ? `${money(Math.round((total.sales + total.returns) / total.orders))} each on average` : "None yet"}</span></article>
      {total.grossProfit !== null ? <article><small>Profit on goods</small><strong>{money(total.grossProfit)}</strong><span>{total.marginPercent === null ? "No margin yet" : `${total.marginPercent}% margin`}</span></article> : null}
      <article><small>Expenses</small><strong>{money(total.expenses)}</strong><span>Recorded at the tills</span></article>
      <article><small>Given back</small><strong>{money(total.returns)}</strong><span>Returns and reversals</span></article>
      <article><small>Tills / website</small><strong>{money(live.tillSales)}</strong><span>{money(live.websiteSales)} on the website</span></article>
    </div>
    <Columns title="Sales by hour today" unit="KES, less returns" labels={live.hours.map((entry) => entry.hour)} series={[{ name: "Sales", colour: COLOURS.sales, values: live.hours.map((entry) => entry.sales) }]} format={money}/>
    <div className={styles.pair}>
      <section className={styles.card}><h2>Tills open now</h2>{live.sessions.length ? <table><thead><tr><th>Cashier</th><th>Till</th><th>Sales</th><th>Sold</th></tr></thead><tbody>{live.sessions.map((entry) => <tr key={entry.id}><td>{entry.cashier}<small>since {when(entry.opened)}</small></td><td>{entry.till}<small>{entry.shop}</small></td><td>{entry.orders}</td><td>{money(entry.sales)}</td></tr>)}</tbody></table> : <p className={styles.quiet}>No till is open.</p>}</section>
      <section className={styles.card}><h2>How customers paid</h2>{live.methods.length ? <table><tbody>{live.methods.map((entry) => <tr key={entry.method}><td>{method(entry.method)}</td><td>{money(entry.amount)}</td></tr>)}</tbody></table> : <p className={styles.quiet}>No payments yet today.</p>}
        {live.byShop.length > 1 ? <><h2>By shop</h2><table><tbody>{live.byShop.map((entry) => <tr key={entry.shop}><td>{entry.shop}<small>{entry.orders} sales</small></td><td>{money(entry.sales)}</td></tr>)}</tbody></table></> : null}</section>
    </div>
    <section className={styles.card}><h2>Latest sales</h2>{live.latest.length ? <div className={styles.wide}><table><thead><tr><th>Sale</th><th>Time</th><th>Sold by</th><th>Payment</th><th>Total</th></tr></thead><tbody>{live.latest.map((entry) => <tr key={entry.id} className={styles.opens} onClick={() => setOpen(entry.id)}><td><button type="button" className={styles.link} aria-label={`Open sale ${entry.number}`}>{entry.number}</button></td><td>{when(entry.sold)}</td><td>{entry.cashier || "Website"}<small>{entry.shop}</small></td><td>{method(entry.method)}</td><td>{money(entry.total)}{entry.returned ? <small>{money(entry.returned)} given back</small> : null}</td></tr>)}</tbody></table></div> : <p className={styles.quiet}>Nothing sold yet today.</p>}</section>
  </div>;
}
