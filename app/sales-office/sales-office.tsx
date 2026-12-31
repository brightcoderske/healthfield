"use client";

import { useState } from "react";
import { hasAnyStaffPermission, type StaffPermission } from "@/lib/staff-permissions";
import { CustomerHistory } from "./customer-history";
import { LiveSales } from "./live-sales";
import { SalesReport } from "./sales-report";
import { SalesReturns } from "./sales-returns";
import styles from "./sales-office.module.css";

const TABS: Array<{ id: string; label: string; needs: StaffPermission[] }> = [
  { id: "today", label: "Today, live", needs: ["SALES_LIVE_VIEW"] },
  { id: "reports", label: "Reports", needs: ["SALES_REPORTS_VIEW"] },
  { id: "returns", label: "Returns and reversals", needs: ["SALES_RETURN", "SALES_REVERSE"] },
  { id: "customers", label: "Customer history", needs: ["CUSTOMER_HISTORY_VIEW"] },
];

export function SalesOffice({ role, permissions, tab, person }: { role: string; permissions: readonly string[]; tab?: string; person?: string }) {
  const tabs = TABS.filter((entry) => hasAnyStaffPermission(role, permissions, entry.needs));
  const [chosen, setChosen] = useState(tab);
  const active = (tabs.find(({ id }) => id === chosen) ?? tabs[0])?.id;
  function open(id: string) { setChosen(id); window.history.replaceState(null, "", `?tab=${id}`); }
  return <main className={styles.office}>
    <header><h1>Sales &amp; reports</h1><nav aria-label="Sales and reports">{tabs.map((entry) => <button key={entry.id} type="button" aria-current={active === entry.id ? "page" : undefined} onClick={() => open(entry.id)}>{entry.label}</button>)}</nav></header>
    {active === "today" ? <LiveSales/> : active === "reports" ? <SalesReport/> : active === "returns" ? <SalesReturns/> : active === "customers" ? <CustomerHistory person={person}/> : null}
  </main>;
}
