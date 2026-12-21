"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { Download, Search, UserPlus } from "lucide-react";
import { AddCustomerDialog, type CustomerDraft } from "../add-customer";

export type SalesContactRow = {
  phone: string;
  name: string;
  nameFrom: "sale" | "safaricom" | null;
  email: string | null;
  orders: number;
  lastOrderAt: string;
  lastOrderId: number;
  customerId: number | null;
};

const PAGE = 100;
const shownPhone = (phone: string) => `${phone.slice(0, 4)} ${phone.slice(4, 7)} ${phone.slice(7)}`;
const csvCell = (value: string | number) => /[",\n]/.test(String(value)) ? `"${String(value).replace(/"/g, '""')}"` : String(value);

/** Downloads the rows shown as a spreadsheet file, one row per person. */
function download(rows: SalesContactRow[]) {
  const lines = [
    ["Name", "Phone", "Phone (international)", "Email", "Purchases", "Last purchase", "On customer list"],
    ...rows.map((row) => [row.name, shownPhone(row.phone), `254${row.phone.slice(1)}`, row.email ?? "", row.orders, new Date(row.lastOrderAt).toLocaleDateString("en-KE"), row.customerId ? "Yes" : "No"]),
  ].map((line) => line.map(csvCell).join(","));
  // The byte-order mark makes Excel read names with accents correctly.
  const blob = new Blob(["\ufeff" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  const today = new Date();
  link.download = `healthfield-customers-from-sales-${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}.csv`;
  link.click();
  URL.revokeObjectURL(link.href);
}

export function SalesContactList({ contacts }: { contacts: SalesContactRow[] }) {
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const [adding, setAdding] = useState<CustomerDraft | null>(null);
  const matches = useMemo(() => {
    const term = query.trim().toLowerCase();
    const digits = term.replace(/\D/g, "").replace(/^254/, "0");
    if (!term) return contacts;
    return contacts.filter((row) => row.name.toLowerCase().includes(term) || (row.email ?? "").includes(term) || (digits.length >= 3 && row.phone.includes(digits)));
  }, [contacts, query]);
  const withoutName = contacts.filter((row) => !row.name).length;

  return <>
    <div className="compact-table-tools admin-data-tools sales-contacts-tools">
      <label><Search/><input value={query} onChange={(event) => { setQuery(event.target.value); setLimit(PAGE); }} placeholder="Search name, phone or email"/></label>
      <span>{matches.length} of {contacts.length} people{withoutName ? ` · ${withoutName} without a name` : ""}</span>
      <button type="button" className="add-customer-button" onClick={() => download(matches)} disabled={!matches.length}><Download/> Download list (CSV)</button>
    </div>
    <section className="admin-search-table sales-contacts-table">
      <div className="admin-search-head"><span>Name</span><span>Phone</span><span>Purchases</span><span>Last purchase</span><span>Customer list</span></div>
      {matches.length ? matches.slice(0, limit).map((row) => <article key={row.phone}>
        <div>{row.name ? <strong>{row.name}</strong> : <strong className="sales-contact-blank">—</strong>}{row.nameFrom === "safaricom" ? <small>Name from M-Pesa</small> : row.email ? <small>{row.email}</small> : null}</div>
        <div><strong>{shownPhone(row.phone)}</strong></div>
        <div><strong>{row.orders}</strong></div>
        <div><Link className="row-link" href={`/admin/orders/${row.lastOrderId}`}>{new Date(row.lastOrderAt).toLocaleDateString("en-KE")}</Link></div>
        <div>{row.customerId
          ? <Link className="row-link" href={`/admin/customers/${row.customerId}`}>On the list</Link>
          : <button type="button" className="sales-contact-add" onClick={() => setAdding({ name: row.name, phone: row.phone, email: row.email ?? "" })}><UserPlus/> Add</button>}</div>
      </article>) : <div className="database-empty">{query ? <><strong>Nobody matches</strong><span>Try another name or number.</span></> : <><strong>No sales with a phone number yet</strong><span>Numbers typed on sales, or used to pay by M-Pesa, appear here.</span></>}</div>}
    </section>
    {matches.length > limit ? <button type="button" className="sales-contacts-more" onClick={() => setLimit((current) => current + PAGE)}>Show {Math.min(PAGE, matches.length - limit)} more of {matches.length - limit}</button> : null}
    {adding ? <AddCustomerDialog draft={adding} onClose={() => setAdding(null)}/> : null}
  </>;
}
