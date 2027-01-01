"use client";

import { AlertTriangle, CloudUpload, WifiOff, X } from "lucide-react";
import { useState } from "react";
import { nairobiDateTime } from "@/lib/pos";
import type { StoredSale } from "@/lib/pos-offline";
import { money } from "./pos-panels";
import { checkConnection, clearNotes, correctCode, sendWaiting, setAside, tryAgain } from "./till-connection";
import type { PosCashier } from "./types";
import { useTill } from "./use-till";
import { SizeButton, useBig } from "./size";
import styles from "./pos.module.css";

const sales = (count: number) => `${count} sale${count === 1 ? "" : "s"}`;
/** Sales someone has to look at: refused, or sent with something to check. */
export const needsAttention = (entry: StoredSale) => entry.status === "REFUSED" || Boolean(entry.notes?.length);

/** What the cashier must know about the connection. Nothing is shown when all is well. */
export function TillStrip({ onOpen, fixed = false }: { onOpen: () => void; fixed?: boolean }) {
  const till = useTill();
  const waiting = till.sales.filter((entry) => entry.status === "WAITING").length;
  const refused = till.sales.filter((entry) => entry.status === "REFUSED").length;
  const checks = till.sales.filter((entry) => entry.status === "SENT" && entry.notes?.length).length;
  const place = fixed ? styles.stripFixed : styles.stripArea;
  const see = <button type="button" onClick={onOpen}>See sales</button>;
  const queued = waiting ? ` ${sales(waiting)} waiting to be sent.` : "";
  return <div className={place} role="status">
    {till.signedOut ? <div className={`${styles.strip} ${styles.stripBad}`}><AlertTriangle/><span><b>Your sign-in has ended.</b> You can finish this sale; it is kept on this computer. Sign in again to send it.{queued}</span><button type="button" onClick={() => window.location.assign(`/login?next=${window.location.pathname}`)}>Sign in again</button>{waiting ? see : null}</div>
      : !till.online ? <div className={styles.strip}><WifiOff/><span><b>No internet. You can keep selling</b> for cash, or M-PESA with the customer&apos;s code. Sales are kept on this computer and sent by themselves.{queued}</span><button type="button" onClick={() => void checkConnection()}>Check now</button>{waiting ? see : null}</div>
      : waiting ? <div className={`${styles.strip} ${styles.stripQuiet}`}><CloudUpload/><span>{till.sending ? `Sending ${sales(waiting)}…` : `${sales(waiting)} waiting to be sent.`}{till.notice ? ` ${till.notice}` : ""}</span>{see}</div> : null}
    {refused ? <div className={`${styles.strip} ${styles.stripBad}`}><AlertTriangle/><span><b>{sales(refused)} could not be recorded</b> and need{refused === 1 ? "s" : ""} your attention.</span>{see}</div> : null}
    {!refused && checks ? <div className={styles.strip}><AlertTriangle/><span>{sales(checks)} made without internet {checks === 1 ? "has" : "have"} something to check.</span>{see}</div> : null}
  </div>;
}

/** Every sale this computer made without internet, with what can be done about each. */
export function TillSales({ cashier, backHref, close }: { cashier: PosCashier; backHref: string; close: () => void }) {
  const till = useTill();
  const big = useBig();
  const refused = till.sales.filter((entry) => entry.status === "REFUSED");
  const waiting = till.sales.filter((entry) => entry.status === "WAITING");
  const checks = till.sales.filter((entry) => entry.status === "SENT" && (entry.notes?.length || entry.paid === false));
  const sent = till.sales.filter((entry) => entry.status === "SENT" && !checks.includes(entry)).reverse();
  const others = waiting.filter((entry) => entry.sale.cashierId !== cashier.id);
  const offline = !till.online || till.signedOut;
  return <div className={styles.overlay} role="dialog" aria-modal="true" aria-label="Sales on this computer"><section className={`${styles.drawer} ${big ? styles.big : ""}`}>
    <header><h2>Sales on this computer</h2><SizeButton/><button type="button" aria-label="Close" onClick={close}><X/></button></header>
    <div className={styles.panelBody}>
      {!till.sales.length ? <p>No sales have been made without internet on this computer lately. When the internet drops, go on selling: the sales appear here until they have been sent.</p> : null}
      {refused.length ? <section className={styles.keptGroup}><h3>Needs your attention</h3><p>The server did not accept these sales. They stay here until they are settled.</p>{refused.map((entry) => <Refused key={entry.id} entry={entry} offline={offline}/>)}</section> : null}
      {waiting.length ? <section className={styles.keptGroup}><h3>Waiting to be sent</h3><p>{offline ? "They are sent by themselves, in this order, when the internet is back." : "They are being sent by themselves, in this order."}</p>
        {waiting.map((entry) => <Kept key={entry.id} entry={entry}>{entry.sale.cashierId !== cashier.id ? <p>Sent when {entry.cashierName} signs in on this computer.</p> : entry.failures ? <p>The server had trouble with this sale and it is being tried again.</p> : null}</Kept>)}
        <div className={styles.keptActions}><button type="button" disabled={till.sending} onClick={() => void checkConnection()}>Send now</button>{others.length && cashier.role !== "STAFF" ? <button type="button" disabled={till.sending || offline} onClick={() => void sendWaiting(true)}>Also send other cashiers&apos; sales</button> : null}</div>
      </section> : null}
      {checks.length ? <section className={styles.keptGroup}><h3>Sent, please check</h3>{checks.map((entry) => <Check key={entry.id} entry={entry} offline={offline}/>)}</section> : null}
      {sent.length ? <section className={styles.keptGroup}><h3>Sent</h3><p>Kept in this list for a week.</p>{sent.map((entry) => <Kept key={entry.id} entry={entry}><div className={styles.keptActions}><a href={`${backHref}/receipts/orders/${entry.orderId}`} target="_blank" rel="noopener noreferrer">Official receipt</a></div></Kept>)}</section> : null}
    </div>
  </section></div>;
}

function Kept({ entry, children }: { entry: StoredSale; children?: React.ReactNode }) {
  const { sale } = entry;
  return <article className={styles.keptSale}>
    <header><b>{entry.orderNumber || sale.receiptNumber}</b><b>{money(sale.total)}</b></header>
    <p>{nairobiDateTime(sale.soldAt)} · {entry.cashierName}{entry.orderNumber ? ` · receipt ${sale.receiptNumber}` : ""}</p>
    <p>{sale.items.map((item) => `${item.quantity} × ${item.name}`).join(", ")}</p>
    <p>{sale.payments.map((part) => part.method === "CASH" ? `Cash ${money(part.amount)}` : `M-PESA code ${part.code}, ${money(part.amount)}${entry.paid ? " (confirmed)" : " (not yet verified)"}`).join(" + ")}</p>
    {children}
  </article>;
}

function Refused({ entry, offline }: { entry: StoredSale; offline: boolean }) {
  const [settling, setSettling] = useState(false);
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  async function settle() {
    setBusy(true);
    const problem = await setAside(entry, reason.trim());
    setMessage(problem); setBusy(false);
  }
  return <Kept entry={entry}>
    <p className={styles.error}>{entry.error}</p>
    <div className={styles.keptActions}><button type="button" disabled={busy || offline} onClick={() => void tryAgain(entry.id)}>Try again</button><button type="button" onClick={() => setSettling((value) => !value)}>Settle by hand</button></div>
    {settling ? <><p>Use this only after the sale has been entered another way or refunded. The full sale and your reason are kept in the activity log, and it leaves this computer.</p>
      <div className={styles.keptActions}><input value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} placeholder="What was done about this sale?" aria-label="What was done about this sale?"/><button type="button" disabled={busy || offline || reason.trim().length < 5} onClick={() => void settle()}>Take off this computer</button></div></> : null}
    {offline ? <p>This needs internet.</p> : null}
    {message ? <p className={styles.error}>{message}</p> : null}
  </Kept>;
}

function Check({ entry, offline }: { entry: StoredSale; offline: boolean }) {
  const [code, setCode] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true); setMessage((await correctCode(entry.id, code)).message); setBusy(false);
  }
  return <Kept entry={entry}>
    {entry.notes?.length ? <><ul>{entry.notes.map((note) => <li key={note}>{note}</li>)}</ul><div className={styles.keptActions}><button type="button" onClick={() => void clearNotes(entry.id)}>I have checked this</button></div></> : null}
    {entry.paid === false ? <><p className={styles.unverified}>This M-PESA payment is <b>not yet verified</b>. It confirms itself when Safaricom reports the code. If the code was typed wrongly, correct it here.</p>
      <div className={styles.keptActions}><input value={code} onChange={(event) => setCode(event.target.value)} placeholder="Correct M-PESA code" aria-label="Correct M-PESA code" autoComplete="off"/><button type="button" disabled={busy || offline || code.trim().length < 10} onClick={() => void save()}>Save code</button></div></> : null}
    {message ? <p role="status">{message}</p> : null}
  </Kept>;
}
