"use client";

import { ArrowRight, ArrowUp, Download, Printer } from "lucide-react";
import { useEffect, useState } from "react";
import { bucketLabel, isDay, kenyaDay, PERIODS, periodDays, type Figures, type Period, type ReportGroup } from "@/lib/sales-report";
import { ask, method, money } from "./ask";
import { COLOURS, Columns, type Series } from "./chart";
import styles from "./sales-office.module.css";

type Step = Figures & { key: string };
type Report = {
  from: string; to: string; group: ReportGroup; branchId: number | null; shops: Array<{ id: number; name: string }>; showsProfit: boolean; total: Figures; unpricedSales: number | null; steps: Step[];
  methods: Array<{ method: string; amount: number }>; byShop: Array<{ shop: string; orders: number; sales: number }>; products: Array<{ product: string; units: number; sales: number }>; expenses: Array<{ category: string; amount: number }>;
  tillSales: number; websiteSales: number; discounts: number; vat: number; delivery: number;
};
type Compare = "sales-expenses" | "profit-expenses" | "sales-profit";
const COMPARE: Array<{ id: Compare; label: string }> = [{ id: "sales-expenses", label: "Sales and expenses" }, { id: "profit-expenses", label: "Profit and expenses" }, { id: "sales-profit", label: "Sales and profit" }];
const GROUPS: Array<{ id: ReportGroup; label: string }> = [{ id: "day", label: "Day" }, { id: "month", label: "Month" }, { id: "year", label: "Year" }];
const percent = (value: number) => `${value}%`;
const share = (part: number, whole: number) => whole > 0 ? `${Math.round(part / whole * 1000) / 10}% of sales` : "";

/** A cell of a CSV file; one that starts like a formula must not become one in Excel. */
const cell = (value: string | number | null) => { const text = value === null ? "" : String(value); return typeof value === "string" ? `"${(/^[=+\-@\t]/.test(text) ? `'${text}` : text).replaceAll("\"", "\"\"")}"` : text; };

export function SalesReport({ inTill = false }: { inTill?: boolean }) {
  const today = kenyaDay(new Date());
  const [period, setPeriod] = useState<Period>("month");
  const [custom, setCustom] = useState(() => periodDays("month", today));
  const [group, setGroup] = useState<ReportGroup | "">("");
  const [branch, setBranch] = useState("");
  const [chosen, setCompare] = useState<Compare>("sales-expenses");
  const [answer, setAnswer] = useState<{ asked: string; report: Report | null; error: string }>({ asked: "", report: null, error: "" });
  const { from, to } = period === "custom" ? custom : periodDays(period, today);
  const ready = isDay(to) && (period === "all" || isDay(from));
  const query = new URLSearchParams({ from, to, ...(group ? { group } : {}), ...(branch ? { branchId: branch } : {}) }).toString();
  useEffect(() => {
    if (!ready) return;
    let old = false;
    void ask<Report>(`/api/reports/sales?${query}`).then(({ data, error }) => { if (!old) setAnswer((now) => ({ asked: query, report: data ?? now.report, error })); });
    return () => { old = true; };
  }, [query, ready]);
  const { report, error } = answer;
  const loading = answer.asked !== query;
  const compare = report?.showsProfit ? chosen : "sales-expenses";

  function download() {
    if (!report) return;
    const head = [GROUPS.find(({ id }) => id === report.group)!.label, "Sales (KES)", "Number of sales", "Given back (KES)", "Expenses (KES)", ...(report.showsProfit ? ["Profit on goods (KES)", "Margin %", "Profit after expenses (KES)"] : [])];
    const line = (label: string, row: Figures) => [label, row.sales, row.orders, row.returns, row.expenses, ...(report.showsProfit ? [row.grossProfit, row.marginPercent, row.netProfit] : [])];
    const text = [head, ...report.steps.map((row) => line(row.key, row)), line("Total", report.total)].map((row) => row.map(cell).join(",")).join("\r\n");
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob(["\ufeff", text], { type: "text/csv" }));
    link.download = `healthfield-sales-${report.from}-to-${report.to}.csv`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
  }

  const values = (key: "sales" | "expenses" | "grossProfit") => report!.steps.map((row) => row[key] ?? 0);
  const lines: Record<Compare, () => Series[]> = {
    "sales-expenses": () => [{ name: "Sales", colour: COLOURS.sales, values: values("sales") }, { name: "Expenses", colour: COLOURS.expenses, values: values("expenses") }],
    "profit-expenses": () => [{ name: "Profit on goods", colour: COLOURS.profit, values: values("grossProfit") }, { name: "Expenses", colour: COLOURS.expenses, values: values("expenses") }],
    "sales-profit": () => [{ name: "Sales", colour: COLOURS.sales, values: values("sales") }, { name: "Profit on goods", colour: COLOURS.profit, values: values("grossProfit") }],
  };
  const labels = report?.steps.map((row) => bucketLabel(row.key, report.group)) ?? [];
  return <div className={styles.stack}>
    <div className={styles.filters}>
      <label>Period<select value={period} onChange={(event) => { const next = event.target.value as Period; if (next === "custom" && report) setCustom({ from: report.from, to: report.to }); setPeriod(next); setGroup(""); }}>{PERIODS.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}</select></label>
      {period === "custom" ? <><label>From<input type="date" value={custom.from} max={custom.to} onChange={(event) => setCustom({ ...custom, from: event.target.value })}/></label><label>To<input type="date" value={custom.to} max={today} onChange={(event) => setCustom({ ...custom, to: event.target.value })}/></label></> : null}
      <label>Show by<select value={group} onChange={(event) => setGroup(event.target.value as ReportGroup | "")}><option value="">Best fit</option>{GROUPS.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}</select></label>
      {report && report.shops.length > 1 ? <label>Shop<select value={branch} onChange={(event) => setBranch(event.target.value)}><option value="">All shops</option>{report.shops.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}</select></label> : null}
      <div className={styles.actions}><button type="button" disabled={!report} onClick={download}><Download/> Excel file</button>{inTill ? null : <button type="button" disabled={!report} onClick={() => window.print()}><Printer/> Print</button>}</div>
    </div>
    {error ? <p className={styles.error} role="alert">{error}</p> : null}
    {!report ? error ? null : <p className={styles.quiet} role="status">Preparing the report…</p> : <div className={`${styles.stack} ${loading ? styles.old : ""}`} aria-busy={loading}>
      <h2 className={styles.range}>{report.from === report.to ? report.from : `${report.from} to ${report.to}`}{report.branchId ? ` · ${report.shops.find((entry) => entry.id === report.branchId)?.name ?? ""}` : ""}</h2>
      <div className={styles.tiles}>
        <article className={styles.hero}><small>Sales</small><strong>{money(report.total.sales)}</strong><span>{report.total.orders} sales, after {money(report.total.returns)} given back</span></article>
        <article><small>Expenses</small><strong>{money(report.total.expenses)}</strong><span>{share(report.total.expenses, report.total.sales)}</span></article>
        {report.showsProfit ? <><article><small>Profit on goods</small><strong>{money(report.total.grossProfit!)}</strong><span>{report.total.marginPercent === null ? "No margin yet" : `${report.total.marginPercent}% margin`}</span></article>
          <article><small>Profit after expenses</small><strong>{money(report.total.netProfit!)}</strong><span>{share(report.total.netProfit!, report.total.sales)}</span></article></> : null}
      </div>
      {report.showsProfit ? <div className={styles.compare} role="group" aria-label="Compare">{COMPARE.map((entry) => <button key={entry.id} type="button" aria-pressed={compare === entry.id} onClick={() => setCompare(entry.id)}>{entry.label}</button>)}</div> : null}
      <Columns title={COMPARE.find(({ id }) => id === compare)!.label} unit="KES" labels={labels} series={lines[compare]()} format={money}/>
      {report.showsProfit && compare !== "sales-expenses" ? <Columns title="Profit margin" unit="Profit on goods as a share of their price" labels={labels} series={[{ name: "Margin", colour: COLOURS.profit, values: report.steps.map((row) => row.marginPercent ?? 0) }]} format={percent}/> : null}
      <section className={styles.card}><h2>The numbers</h2><div className={styles.wide}><table>
        <thead><tr><th>{GROUPS.find(({ id }) => id === report.group)!.label}</th><th>Sales</th><th>Number</th><th>Given back</th><th>Expenses</th>{report.showsProfit ? <><th>Profit on goods</th><th>Margin</th><th>After expenses</th></> : null}</tr></thead>
        <tbody>{report.steps.map((row, index) => <tr key={row.key}><td>{labels[index]}</td><Numbers row={row}/></tr>)}</tbody>
        <tfoot><tr><td>Total</td><Numbers row={report.total}/></tr></tfoot>
      </table></div>
        <p className={styles.note}>Sales are what customers paid (with VAT and delivery) at the tills and on the website, less what was given back. {report.showsProfit ? <>Profit on goods is their price less their buying price, without VAT and delivery. {report.unpricedSales ? <b>{money(report.unpricedSales)} of goods have no buying price, so they are left out of the profit. </b> : null}</> : null}Expenses are the ones recorded at the tills. Rent or salaries count only if someone records them there.</p>
      </section>
      <div className={styles.pair}>
        <BestSelling key={`${report.from}-${report.to}-${report.branchId}`} products={report.products}/>
        <section className={styles.card}><h2>Where it was sold</h2><List rows={[["At the tills", "", report.tillSales], ["On the website", "", report.websiteSales]]}/>{report.byShop.length > 1 ? <><h2>By shop</h2><List rows={report.byShop.map((row) => [row.shop, `${row.orders} sales`, row.sales])}/></> : null}<h2>How customers paid</h2><List rows={report.methods.map((row) => [method(row.method), "", row.amount])}/></section>
        <section className={styles.card}><h2>Expenses</h2><List rows={report.expenses.map((row) => [row.category, "", row.amount])}/></section>
        <section className={styles.card}><h2>Also in this period</h2><List rows={[["Discounts given", "", report.discounts], ["VAT charged", "", report.vat], ["Delivery fees", "", report.delivery]]}/></section>
      </div>
    </div>}
  </div>;
}
/** The ten best, or with the arrow every product that sold. */
function BestSelling({ products }: { products: Report["products"] }) {
  const [all, setAll] = useState(false);
  return <section className={`${styles.card} ${all ? styles.whole : ""}`}>
    <h2>{all ? `All ${products.length} products sold` : "Best-selling products"}</h2>
    <List rows={(all ? products : products.slice(0, 10)).map((row, index) => [all ? `${index + 1}. ${row.product}` : row.product, `${row.units} sold`, row.sales])}/>
    {products.length > 10 ? <button type="button" className={styles.seeAll} aria-expanded={all} onClick={() => setAll(!all)}>{all ? <>Show the best 10 <ArrowUp/></> : <>See all {products.length} <ArrowRight/></>}</button> : null}
  </section>;
}
function Numbers({ row }: { row: Figures }) {
  return <><td>{money(row.sales)}</td><td>{row.orders}</td><td>{row.returns ? money(row.returns) : "–"}</td><td>{row.expenses ? money(row.expenses) : "–"}</td>{row.grossProfit !== null ? <><td>{money(row.grossProfit)}</td><td>{row.marginPercent === null ? "–" : `${row.marginPercent}%`}</td><td>{money(row.netProfit!)}</td></> : null}</>;
}
function List({ rows }: { rows: Array<[string, string, number]> }) {
  return rows.length ? <table><tbody>{rows.map(([name, detail, value]) => <tr key={name}><td>{name}{detail ? <small>{detail}</small> : null}</td><td>{money(value)}</td></tr>)}</tbody></table> : <p className={styles.quiet}>Nothing in this period.</p>;
}
