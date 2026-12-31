"use client";

import { ChevronLeft, Search } from "lucide-react";
import { useEffect, useState } from "react";
import { ask, money, when } from "./ask";
import styles from "./sales-office.module.css";

type Person = { person: string; name: string; phone: string | null; email: string | null; sales: number; last: string };
type History = { person: string; name: string; phone: string | null; email: string | null; purchases: Array<{ id: number; number: string; total: number; sold: string; entered: string | null; shop: string | null; cashier: string | null; till: boolean; codes: string | null; items: Array<{ name: string; quantity: number; amount: number; returned: number }> }> };

/** What a customer bought before. In the till, `onUse` puts the customer on the sale being made. */
export function CustomerHistory({ person = "", start = "", onUse }: { person?: string; start?: string; onUse?: (name: string, phone: string) => void }) {
  const [text, setText] = useState(start);
  const [people, setPeople] = useState<Person[] | null>(null);
  const [message, setMessage] = useState("");
  const [history, setHistory] = useState<History | null>(null);
  const [filter, setFilter] = useState("");
  async function find(q: string) {
    if (q.length < 2) return setMessage("Type a name, a phone number or an M-PESA code.");
    const { data, error } = await ask<{ people: Person[]; more?: boolean; message?: string }>("/api/customers/history", { q });
    if (data) setPeople(data.people);
    setMessage(error || data?.message || (data?.more ? "Many customers match. Type more of the name or number." : ""));
  }
  async function open(key: string) {
    const { data, error } = await ask<History>("/api/customers/history", { person: key });
    if (data) { setHistory(data); setFilter(""); }
    setMessage(error);
  }
  useEffect(() => {
    if (!person && start.length < 2) return;
    const first = window.setTimeout(() => void (person ? open(person) : find(start)), 0);
    return () => window.clearTimeout(first);
  }, [person, start]);
  if (history) {
    const term = filter.trim().toLowerCase();
    const shown = history.purchases.filter((entry) => !term || entry.items.some((item) => item.name.toLowerCase().includes(term)));
    return <div className={styles.stack}>
      <button type="button" className={styles.back} onClick={() => setHistory(null)}><ChevronLeft/> Find another customer</button>
      <section className={styles.card}><div className={styles.who}><div><h2>{history.name || history.phone || "Customer without a name"}</h2><p>{[history.phone, history.email].filter(Boolean).join(" · ") || "No phone number was typed on this sale, so only this sale is known."}</p></div>{onUse && (history.name || history.phone) ? <button type="button" onClick={() => onUse(history.name, history.phone ?? "")}>Use for this sale</button> : null}</div>
        <div className={styles.search}><label><Search/><input value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="Look for a medicine in these purchases" aria-label="Look for a medicine" autoComplete="off"/></label></div>
      </section>
      <section className={styles.card}><h2>{shown.length} purchase{shown.length === 1 ? "" : "s"}</h2>{shown.map((entry) => <article key={entry.id} className={styles.entry}><header><b>{when(entry.sold)}</b><b>{money(entry.total)}</b></header><ul>{entry.items.map((item, index) => <li key={index}>{item.quantity} × {item.name}{item.returned ? ` (${item.returned} returned)` : ""}</li>)}</ul><p>{[entry.number, entry.shop, entry.till ? entry.cashier && `sold by ${entry.cashier}` : "website order", entry.codes && `M-PESA ${entry.codes}`, entry.entered && `entered ${when(entry.entered)}`].filter(Boolean).join(" · ")}</p></article>)}</section>
    </div>;
  }
  return <div className={styles.stack}>
    <form className={styles.search} onSubmit={(event) => { event.preventDefault(); void find(text.trim()); }}><label><Search/><input value={text} onChange={(event) => setText(event.target.value)} placeholder="Name, phone number or M-PESA code / message" aria-label="Find a customer" autoComplete="off"/></label><button>Find customer</button></form>
    {message ? <p className={styles.note} role="status">{message}</p> : null}
    {people ? <section className={styles.card}><h2>Customers found</h2>{people.length ? <div className={styles.wide}><table><thead><tr><th>Name</th><th>Phone</th><th>Purchases found</th><th>Last one</th><th/></tr></thead><tbody>{people.map((entry) => <tr key={entry.person}><td>{entry.name || "No name"}</td><td>{entry.phone || "–"}</td><td>{entry.sales}</td><td>{when(entry.last)}</td><td><button type="button" onClick={() => void open(entry.person)}>See purchases</button></td></tr>)}</tbody></table></div> : <p className={styles.quiet}>Nobody found. A sale can be found again only if a name, a phone number or an M-PESA payment was recorded with it.</p>}</section>
      : <p className={styles.quiet}>Every sale with a phone number, name or M-PESA payment can be found here, from the tills and the website. Each look at a customer&apos;s medicines is recorded with your name.</p>}
  </div>;
}
