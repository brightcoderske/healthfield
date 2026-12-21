"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { UserPlus, X } from "lucide-react";

export type CustomerDraft = { name: string; phone: string; email: string };

/** Adds a customer to the list by hand: a name, and a phone number or an email to reach them by. */
export function AddCustomer() {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="add-customer-button" onClick={() => setOpen(true)}><UserPlus/> Add customer</button>
    {open ? <AddCustomerDialog onClose={() => setOpen(false)}/> : null}
  </>;
}

/**
 * The form itself, also opened from the list of people who have bought, filled in from their sale.
 * With a draft it closes after saving (that person is done); without one it stays open for the next.
 */
export function AddCustomerDialog({ draft, onClose }: { draft?: CustomerDraft; onClose: () => void }) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<{ text: string; existingId?: number | null } | null>(null);
  const [added, setAdded] = useState("");

  function close() {
    setError(null);
    onClose();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const name = String(data.get("name") || "").trim();
    const phone = String(data.get("phone") || "").trim();
    const email = String(data.get("email") || "").trim();
    if (name.length < 2) return setError({ text: "Enter the customer's name." });
    if (!phone && !email) return setError({ text: "Add a phone number or an email address, so the customer can be reached." });
    setSaving(true);
    setError(null);
    const response = await fetch("/api/customers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, phone, email, marketingConsent: data.get("marketingConsent") === "on" }),
    }).catch(() => null);
    const body = await response?.json().catch(() => ({}));
    setSaving(false);
    if (!response?.ok) return setError({ text: body?.error || "The customer could not be added. Try again.", existingId: body?.existingId ?? null });
    router.refresh();
    if (draft) return close();
    form.reset();
    setAdded(name);
    // The form stays open for the next customer; the list behind it already shows this one.
    (form.elements.namedItem("name") as HTMLInputElement | null)?.focus();
  }

  return <div className="add-customer-overlay" role="dialog" aria-modal="true" aria-labelledby="add-customer-title" onKeyDown={(event) => { if (event.key === "Escape") close(); }}>
      <form className="add-customer-dialog" onSubmit={submit} noValidate>
        <header>
          <h2 id="add-customer-title">Add customer</h2>
          <button type="button" aria-label="Close" onClick={close}><X/></button>
        </header>
        {added ? <p className="add-customer-added" role="status">{added} was added. Add another, or close.</p> : null}
        <label><span>Name</span><input name="name" autoComplete="off" autoFocus maxLength={200} placeholder="Full name" defaultValue={draft?.name}/></label>
        <label><span>Phone number <small>(optional)</small></span><input name="phone" type="tel" inputMode="tel" autoComplete="off" maxLength={30} placeholder="0712 345 678" defaultValue={draft?.phone}/></label>
        <label><span>Email address <small>(optional)</small></span><input name="email" type="email" autoComplete="off" maxLength={190} placeholder="name@example.com" defaultValue={draft?.email}/></label>
        <label className="add-customer-consent"><input name="marketingConsent" type="checkbox"/><span>The customer agreed to receive offers by SMS or email</span></label>
        <p className="add-customer-note">Give a phone number or an email, or both. Nothing is sent to the customer. They can register online later with the same phone number or email.</p>
        {error ? <p className="add-customer-error" role="alert">{error.text}{error.existingId ? <> <Link href={`/admin/customers/${error.existingId}`}>Open their profile</Link></> : null}</p> : null}
        <footer>
          <button type="button" onClick={close}>Close</button>
          <button type="submit" disabled={saving}>{saving ? "Adding…" : "Add customer"}</button>
        </footer>
      </form>
    </div>;
}
