import { localKenyanPhone, realEmail } from "../../lib/customer-contacts";
import { mpesaCode } from "../../lib/pos-offline";
import { realName, tidyPayerName } from "../../lib/sales-contacts";
import { activityLogs } from "../../db/schema";
import { getDb } from "./db";
import { json } from "./http";
import { like } from "./sale-returns";
import { AT_TILL, rows, SALE_DATE, SOLD } from "./sales-reports";
import { requireTeamPermission } from "./staff-permissions";

/** The last nine digits, so 0712…, 254712… and +254 712… are the same number. */
const nine = (column: string) => `right(replace(replace(replace(${column}, ' ', ''), '-', ''), '+', ''), 9)`;
type Found = { id: number; number: string; customer_id: number | null; name: string; phone: string; email: string | null; total: string; sold: number; paid_phone: string | null; payer: string | null };

/**
 * What a customer bought before, at any till or on the website. People are told apart by phone number;
 * nothing is copied into anyone's online account, because a number typed at a till is not proof of whose it is.
 */
export async function handleCustomerHistory(request: Request) {
  const auth = await requireTeamPermission(request, "CUSTOMER_HISTORY_VIEW");
  if ("response" in auth) return auth.response;
  // Asked in the body, so names and phone numbers never end up in the host's address logs.
  if (request.method !== "POST") return json({ error: "Method not allowed." }, { status: 405 });
  const asked = await request.json().catch(() => null) as { person?: unknown; q?: unknown } | null;
  return typeof asked?.person === "string" ? purchases(auth.session.userId, asked.person) : search(typeof asked?.q === "string" ? asked.q.trim().slice(0, 2500) : "");
}

const select = `select o.id, o.order_number number, o.customer_id, o.customer_name name, o.phone, o.email, o.total, unix_timestamp(${SALE_DATE}) sold,
  (select max(t.phone) from payment_transactions t where t.order_id = o.id and t.status = 'PAID') paid_phone,
  (select max(m.payer_name) from mpesa_incoming_payments m join payment_transactions t on t.id = m.matched_transaction_id where t.order_id = o.id) payer from orders o`;

/** Whose sale it is: the number typed on it, else the account, else the M-PESA number that paid; else only the sale itself. */
function personOf(row: Found) {
  const phone = localKenyanPhone(row.phone) ?? (row.customer_id ? null : row.paid_phone ? localKenyanPhone(row.paid_phone) : null);
  return phone ? `p${phone}` : row.customer_id ? `c${row.customer_id}` : `o${row.id}`;
}

async function search(text: string) {
  if (text.length < 2) return json({ people: [] });
  const code = mpesaCode(text);
  const digits = text.replace(/\D/g, "");
  let where: string;
  let values: unknown[];
  if (code) {
    where = "(o.payment_reference = ? or exists (select 1 from payment_transactions t left join mpesa_incoming_payments m on m.matched_transaction_id = t.id where t.order_id = o.id and (t.receipt_number = ? or m.receipt_number = ?)))";
    values = [code, code, code];
  } else if (/^[\d\s+-]+$/.test(text)) {
    if (digits.length < 4) return json({ people: [], message: "Type at least 4 digits of the phone number." });
    const part = like(digits.replace(/^(254|0)/, ""));
    where = `(${nine("o.phone")} like ? or exists (select 1 from payment_transactions t where t.order_id = o.id and ${nine("t.phone")} like ?))`;
    values = [part, part];
  } else {
    where = "(o.customer_name like ? or o.order_number like ? or exists (select 1 from payment_transactions t join mpesa_incoming_payments m on m.matched_transaction_id = t.id where t.order_id = o.id and m.payer_name like ?))";
    values = [like(text), like(text), like(text)];
  }
  const found = await rows<Found>(`${select} where ${SOLD} and ${where} order by ${SALE_DATE} desc limit 400`, values);
  const people = new Map<string, { person: string; name: string; phone: string | null; email: string | null; sales: number; last: string }>();
  for (const row of found) {
    const key = personOf(row);
    const entry = people.get(key) ?? { person: key, name: "", phone: key.startsWith("p") ? key.slice(1) : null, email: null, sales: 0, last: new Date(Number(row.sold) * 1000).toISOString() };
    entry.name ||= realName(row.name) || tidyPayerName(row.payer);
    entry.email ??= realEmail(row.email);
    entry.sales += 1;
    people.set(key, entry);
  }
  return json({ people: [...people.values()].slice(0, 50), more: found.length === 400 });
}

async function purchases(userId: number, person: string) {
  const key = person.match(/^p(0[17]\d{8})$|^c(\d{1,9})$|^o(\d{1,9})$/);
  if (!key) return json({ error: "Customer not found." }, { status: 404 });
  const [where, values]: [string, unknown[]] = key[1]
    // The account with this number, sales it was typed on, and sales it paid where no other number was typed.
    ? [`(${nine("o.phone")} = ? or o.customer_id in (select u.id from users u where u.role = 'CUSTOMER' and ${nine("u.phone")} = ?) or (o.customer_id is null and ${nine("o.phone")} not regexp '^[17][0-9]{8}$' and exists (select 1 from payment_transactions t where t.order_id = o.id and t.status = 'PAID' and ${nine("t.phone")} = ?)))`, Array(3).fill(key[1].slice(1))]
    : key[2] ? ["o.customer_id = ?", [Number(key[2])]] : ["o.id = ?", [Number(key[3])]];
  const found = await rows<Found>(`${select} where ${SOLD} and ${where} order by ${SALE_DATE} desc limit 300`, values);
  if (!found.length) return json({ error: "No purchases found for this customer." }, { status: 404 });
  const ids = found.map((row) => row.id);
  const [items, details] = await Promise.all([
    rows<{ order_id: number; name: string; quantity: number; amount: string; returned: string | null }>("select i.order_id, i.product_name name, i.quantity, i.line_total amount, (select sum(r.quantity) from sale_return_items r where r.order_item_id = i.id) returned from order_items i where i.order_id in (?) order by i.id", [ids]),
    rows<{ id: number; shop: string | null; cashier: string | null; till: number; entered: number | null; codes: string | null }>(`select o.id, b.name shop, u.first_name cashier, ${AT_TILL} till, unix_timestamp(p.entered_at) entered, (select group_concat(t.receipt_number separator ', ') from payment_transactions t where t.order_id = o.id and t.status = 'PAID' and t.method in ('MPESA_EXPRESS', 'MANUAL_MPESA')) codes from orders o left join branches b on b.id = o.suggested_branch_id left join users u on u.id = o.cashier_id left join pos_backdated_sales p on p.order_id = o.id where o.id in (?)`, [ids]),
  ]);
  // Someone's medicines are private: who looked is kept.
  await getDb().insert(activityLogs).values({ actorId: userId, action: "CUSTOMER_HISTORY_VIEWED", entityType: "customer", entityId: person, metadata: { sales: found.length } });
  const first = <T>(pick: (row: Found) => T | null | "") => found.map(pick).find(Boolean) || null;
  return json({
    person, name: first((row) => realName(row.name)) || first((row) => tidyPayerName(row.payer)) || "", phone: key[1] ?? null, email: first((row) => realEmail(row.email)), accountId: first((row) => row.customer_id),
    purchases: found.map((row) => {
      const detail = details.find((entry) => entry.id === row.id);
      return { id: row.id, number: row.number, total: Number(row.total), sold: new Date(Number(row.sold) * 1000).toISOString(), entered: detail?.entered ? new Date(Number(detail.entered) * 1000).toISOString() : null, shop: detail?.shop ?? null, cashier: detail?.cashier ?? null, till: Boolean(detail?.till), codes: detail?.codes ?? null, items: items.filter((item) => item.order_id === row.id).map((item) => ({ name: item.name, quantity: item.quantity, amount: Number(item.amount), returned: Number(item.returned || 0) })) };
    }),
  });
}
