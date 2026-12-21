/**
 * Everyone who has bought, one row per phone number: from online orders, till (POS) sales and walk-in
 * sales, and from the M-Pesa number that paid when it differs from the one typed on the sale. Kept
 * pure so it can be tested; api-service/src/sales-contacts.ts loads the rows.
 *
 * A number is the same person however it was written (0712…, 0712 345 678, 254…, +254…). A sale with
 * no number ("Walk-in") or one that is not a Kenyan mobile number adds nobody. The name is the latest
 * one typed on a sale; when none was typed, the name Safaricom gave with the M-Pesa payment; otherwise
 * blank.
 */
import { localKenyanPhone, realEmail } from "./customer-contacts.ts";

/** One phone number seen on a sale: the number typed on it, or the M-Pesa number that paid it. */
export type SaleContactRow = {
  orderId: number;
  at: Date | string;
  phone: string | null;
  /** The name typed on the sale. */
  name: string | null;
  email: string | null;
  /** The name Safaricom sent with the M-Pesa payment, when the payment was matched to this sale. */
  payerName?: string | null;
};

export type SalesContact = {
  phone: string;
  name: string;
  /** Where the name came from: typed on a sale, from Safaricom, or none. */
  nameFrom: "sale" | "safaricom" | null;
  email: string | null;
  orders: number;
  lastOrderAt: string;
  lastOrderId: number;
};

/** Names the till and walk-in screens save when the cashier types none. */
const STAND_IN_NAMES = new Set(["walk-in customer", "walk-in", "walk in customer", "walkin", "guest", "customer", "cash customer"]);

export function realName(name: string | null | undefined) {
  const value = (name ?? "").replace(/\s+/g, " ").trim();
  return value.length >= 2 && !STAND_IN_NAMES.has(value.toLowerCase()) ? value : "";
}

/** Safaricom sends names in capitals ("JANE W KAMAU"); shown as "Jane W Kamau". */
export function tidyPayerName(name: string | null | undefined) {
  const value = realName(name);
  if (!value || value.includes("*")) return "";
  return value === value.toUpperCase() ? value.toLowerCase().replace(/(^|[\s'-])(\p{L})/gu, (_, gap: string, letter: string) => gap + letter.toUpperCase()) : value;
}

export function salesContacts(rows: SaleContactRow[]): SalesContact[] {
  type Building = { phone: string; saleName: { name: string; at: number } | null; payerName: { name: string; at: number } | null; email: { email: string; at: number } | null; orders: Set<number>; last: { at: number; orderId: number } };
  const byPhone = new Map<string, Building>();
  for (const row of rows) {
    const phone = row.phone ? localKenyanPhone(row.phone) : null;
    if (!phone) continue;
    const at = new Date(row.at).getTime() || 0;
    const entry = byPhone.get(phone) ?? { phone, saleName: null, payerName: null, email: null, orders: new Set<number>(), last: { at, orderId: row.orderId } };
    entry.orders.add(row.orderId);
    if (at >= entry.last.at) entry.last = { at, orderId: row.orderId };
    const typed = realName(row.name);
    if (typed && (!entry.saleName || at >= entry.saleName.at)) entry.saleName = { name: typed, at };
    const paid = tidyPayerName(row.payerName);
    if (paid && (!entry.payerName || at >= entry.payerName.at)) entry.payerName = { name: paid, at };
    const email = realEmail(row.email)?.toLowerCase();
    if (email && (!entry.email || at >= entry.email.at)) entry.email = { email, at };
    byPhone.set(phone, entry);
  }
  return [...byPhone.values()]
    .map((entry) => ({
      phone: entry.phone,
      name: entry.saleName?.name ?? entry.payerName?.name ?? "",
      nameFrom: entry.saleName ? "sale" as const : entry.payerName ? "safaricom" as const : null,
      email: entry.email?.email ?? null,
      orders: entry.orders.size,
      lastOrderAt: new Date(entry.last.at).toISOString(),
      lastOrderId: entry.last.orderId,
    }))
    .sort((a, b) => b.lastOrderAt.localeCompare(a.lastOrderAt));
}

export type CampaignContact = { email: string | null; phone: string | null; firstName: string | null; lastName: string | null; fullName: string | null };

/**
 * One entry per person for a campaign: the same phone number (however written) or the same email is the
 * same person, so nobody gets the message twice. Numbers that are not Kenyan mobiles are dropped, so
 * "Walk-in" never becomes a failed SMS; an entry left with neither a number nor an email is dropped.
 */
export function campaignContacts(rows: CampaignContact[]): CampaignContact[] {
  const people: CampaignContact[] = [];
  const byPhone = new Map<string, CampaignContact>();
  const byEmail = new Map<string, CampaignContact>();
  for (const row of rows) {
    const phone = row.phone ? localKenyanPhone(row.phone) : null;
    const email = realEmail(row.email)?.toLowerCase() ?? null;
    if (!phone && !email) continue;
    const found = (phone ? byPhone.get(phone) : undefined) ?? (email ? byEmail.get(email) : undefined);
    if (found) {
      found.phone ??= phone;
      found.email ??= email;
      found.firstName ??= row.firstName;
      found.lastName ??= row.lastName;
      if (!realName(found.fullName)) found.fullName = realName(row.fullName) || found.fullName;
      if (found.phone) byPhone.set(found.phone, found);
      if (found.email) byEmail.set(found.email, found);
      continue;
    }
    const person: CampaignContact = { email, phone, firstName: row.firstName, lastName: row.lastName, fullName: realName(row.fullName) || null };
    people.push(person);
    if (phone) byPhone.set(phone, person);
    if (email) byEmail.set(email, person);
  }
  return people;
}
