import { eq, gte } from "drizzle-orm";
import { mpesaIncomingPayments, orders, paymentTransactions } from "../../db/schema";
import { localKenyanPhone } from "../../lib/customer-contacts.ts";
import type { SaleContactRow } from "../../lib/sales-contacts.ts";
import { getDb } from "./db";

/**
 * The phone numbers seen on sales, for lib/sales-contacts.ts to turn into one row per person: the
 * number typed on each order (online, till and walk-in sales are all orders), and the M-Pesa number
 * that paid it with the name Safaricom sent, when the payment was matched to the sale.
 */
export async function loadSaleContactRows(since?: Date | null): Promise<SaleContactRow[]> {
  const db = getDb();
  const [orderRows, paymentRows] = await Promise.all([
    db.select({ orderId: orders.id, at: orders.createdAt, phone: orders.phone, name: orders.customerName, email: orders.email })
      .from(orders)
      .where(since ? gte(orders.createdAt, since) : undefined),
    db.select({ orderId: orders.id, at: orders.createdAt, orderPhone: orders.phone, name: orders.customerName, paymentPhone: paymentTransactions.phone, payerName: mpesaIncomingPayments.payerName })
      .from(paymentTransactions)
      .innerJoin(orders, eq(orders.id, paymentTransactions.orderId))
      .leftJoin(mpesaIncomingPayments, eq(mpesaIncomingPayments.matchedTransactionId, paymentTransactions.id))
      .where(since ? gte(orders.createdAt, since) : undefined),
  ]);
  const rows: SaleContactRow[] = orderRows.map((row) => ({ ...row, payerName: null }));
  for (const payment of paymentRows) {
    if (!payment.paymentPhone && !payment.payerName) continue;
    const payer = payment.paymentPhone ? localKenyanPhone(payment.paymentPhone) : null;
    const typed = localKenyanPhone(payment.orderPhone);
    // Someone else's phone may have paid (a relative, a friend): the name typed on the sale is not theirs.
    const samePerson = !payer || payer === typed;
    rows.push({ orderId: payment.orderId, at: payment.at, phone: payer ?? payment.orderPhone, name: samePerson ? payment.name : null, email: null, payerName: payment.payerName });
  }
  return rows;
}
