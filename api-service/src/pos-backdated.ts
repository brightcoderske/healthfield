import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { activityLogs, branches, branchInventory, orderItemFulfilments, orderItems, orders, paymentTransactions, posBackdatedSales, posSessions, products } from "../../db/schema";
import { healthfieldOrderNumber } from "../../lib/order-number";
import { cashChange, nairobiDateTime } from "../../lib/pos";
import { offlineSaleProblem, offlineTotals, stockAfterOfflineSale } from "../../lib/pos-offline";
import { getDb } from "./db";
import { json } from "./http";
import { settlePaymentByExactReceipt } from "./payment-handlers";
import { consumePosBatches } from "./pos-inventory";
import { alreadyRecorded, offlineSaleSchema } from "./pos-offline-sale";
import { allocateDiscount, isDuplicateKey } from "./pos-sale";
import { requireTeamPermission, sessionHasPermission } from "./staff-permissions";

const OLDEST_DAYS = 366;
const schema = offlineSaleSchema.omit({ receiptNumber: true, delivery: true, cashierId: true, heldSaleId: true }).extend({
  reason: z.string().trim().min(3).max(300),
  /** The cash of this sale was put in the open drawer now, so the count at closing must include it. */
  cashInDrawer: z.boolean(),
});

/**
 * A sale made earlier, for example by hand during a power cut. It counts on the day it was made; the day
 * it was typed in, by whom and why are kept beside it. It belongs to no till session, so today's session
 * sales stay today's; only cash really put in the open drawer is added to what that drawer should hold.
 */
export async function handleBackdatedSale(request: Request) {
  const auth = await requireTeamPermission(request, "POS_USE");
  if ("response" in auth) return auth.response;
  if (!sessionHasPermission(auth.session, "SALES_BACKDATE")) return json({ error: "You do not have permission to enter past sales." }, { status: 403 });
  if (request.method !== "POST") return json({ error: "Method not allowed." }, { status: 405 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "Check the date, the reason, the products and the payment." }, { status: 400 });
  const sale = parsed.data;
  const soldAt = new Date(sale.soldAt);
  if (Number.isNaN(soldAt.getTime()) || soldAt.getTime() > Date.now()) return json({ error: "The sale must have been made before now." }, { status: 400 });
  if (soldAt.getTime() < Date.now() - OLDEST_DAYS * 86_400_000) return json({ error: "A past sale can be at most one year old." }, { status: 400 });
  const problem = offlineSaleProblem({ ...sale, cashierId: auth.session.userId, receiptNumber: "" });
  if (problem) return json({ error: problem }, { status: 400 });
  const recorded = await alreadyRecorded(sale.id, sale.total);
  if (recorded) return recorded;
  const db = getDb();
  const productIds = sale.items.map((item) => item.productId).sort((a, b) => a - b);
  const catalog = await db.select().from(products).where(inArray(products.id, productIds));
  if (catalog.length !== productIds.length) return json({ error: "One or more products no longer exist." }, { status: 409 });
  const priceChanges = sale.items.flatMap((item) => { const product = catalog.find((entry) => entry.id === item.productId)!; const shelf = Number(product.discountPrice ?? product.price); return Math.abs(item.unitPrice - shelf) > 0.004 ? [{ productId: item.productId, name: item.name, soldAt: item.unitPrice, shelfNow: shelf }] : []; });
  if (priceChanges.length && !sessionHasPermission(auth.session, "POS_PRICE_EDIT")) return json({ error: "You do not have permission to change prices at the till." }, { status: 403 });
  const totals = offlineTotals(sale);
  const cash = sale.payments.find((part) => part.method === "CASH");
  const mpesa = sale.payments.find((part) => part.method === "MANUAL_MPESA");
  const notes: string[] = [];
  try {
    const created = await db.transaction(async (tx) => {
      const [session] = await tx.select().from(posSessions).where(and(eq(posSessions.id, sale.sessionId), eq(posSessions.userId, auth.session.userId))).limit(1).for("update");
      if (session?.status !== "OPEN") throw new Error("SESSION");
      const [branch] = await tx.select({ id: branches.id, code: branches.code }).from(branches).where(eq(branches.id, session.branchId)).limit(1);
      for (const productId of productIds) await tx.insert(branchInventory).values({ branchId: branch.id, productId, quantityAvailable: 0, quantityReserved: 0, updatedBy: auth.session.userId }).onDuplicateKeyUpdate({ set: { productId: sql`${branchInventory.productId}` } });
      const stockRows = await tx.select().from(branchInventory).where(and(eq(branchInventory.branchId, branch.id), inArray(branchInventory.productId, productIds))).orderBy(branchInventory.productId).for("update");
      const [order] = await tx.insert(orders).values({
        orderNumber: `TMP-${randomUUID().replaceAll("-", "").slice(0, 20).toUpperCase()}`, checkoutToken: sale.id,
        customerName: sale.customerName || "Walk-in customer", phone: sale.phone || "Walk-in", email: z.string().email().safeParse(sale.email).data ?? null,
        fulfilmentMethod: "PICKUP", status: mpesa ? "AWAITING_PAYMENT" : "COMPLETED", paymentStatus: mpesa ? "PENDING" : "PAID", paymentMethod: sale.payments.length > 1 ? "SPLIT" : sale.payments[0].method,
        amountPaid: (cash?.amount ?? 0).toFixed(2), subtotal: totals.subtotal.toFixed(2), discount: sale.discountAmount.toFixed(2), vat: totals.vat.toFixed(2), vatRate: sale.vatRate.toFixed(2), total: totals.total.toFixed(2),
        suggestedBranchId: branch.id, cashierId: auth.session.userId, tillId: session.tillId, transactedAt: soldAt,
      });
      const orderId = order.insertId;
      const orderNumber = healthfieldOrderNumber(branch.code, orderId);
      const lines = allocateDiscount(sale.items.map((item) => ({ item, base: Math.round(item.unitPrice * item.quantity * 100) / 100 })), sale.discountAmount);
      for (const { item, total } of lines) {
        const product = catalog.find((entry) => entry.id === item.productId)!;
        const [line] = await tx.insert(orderItems).values({ orderId, productId: product.id, productName: product.name, quantity: item.quantity, unitPrice: (total / item.quantity).toFixed(2), lineTotal: total.toFixed(2), unitCost: product.costPrice ?? null });
        const stock = stockRows.find((row) => row.productId === item.productId)!;
        const after = stockAfterOfflineSale(stock.quantityAvailable, stock.quantityReserved, item.quantity);
        await tx.update(branchInventory).set(mpesa ? { quantityReserved: stock.quantityReserved + item.quantity, updatedBy: auth.session.userId } : { quantityAvailable: after.available, updatedBy: auth.session.userId }).where(eq(branchInventory.id, stock.id));
        if (!mpesa) await consumePosBatches(tx, branch.id, item.productId, item.quantity);
        if (after.short > 0) notes.push(`${product.name}: ${item.quantity} sold, but the system had only ${item.quantity - after.short} left. Count this product.`);
        await tx.insert(orderItemFulfilments).values({ orderItemId: line.insertId, branchId: branch.id, handledBy: auth.session.userId, quantityReserved: mpesa ? item.quantity : 0, quantityPacked: mpesa ? 0 : item.quantity, status: mpesa ? "RESERVED" : "READY" });
      }
      const cashReference = cash ? `CASH-${orderNumber}${mpesa ? "-PART" : ""}` : null;
      if (cash) await tx.insert(paymentTransactions).values({ orderId, method: "CASH", channel: "POS", status: "PAID", amount: cash.amount.toFixed(2), tenderedAmount: (cash.cashReceived ?? cash.amount).toFixed(2), changeGiven: (cashChange(cash.amount, cash.cashReceived ?? cash.amount) || 0).toFixed(2), phone: sale.phone || null, receiptNumber: cashReference, verifiedAt: soldAt, reviewedBy: auth.session.userId, reviewedAt: soldAt });
      let mpesaPaymentId: number | null = null;
      if (mpesa) {
        const [used] = await tx.select({ id: paymentTransactions.id }).from(paymentTransactions).where(eq(paymentTransactions.receiptNumber, mpesa.code!)).limit(1);
        // Unlike a sale the till already made, this one can still be corrected: the paper is in the cashier's hand.
        if (used) throw new Error("CODE");
        const [payment] = await tx.insert(paymentTransactions).values({ orderId, method: "MANUAL_MPESA", channel: "POS", status: "REQUIRES_REVIEW", amount: mpesa.amount.toFixed(2), phone: sale.phone || null, receiptNumber: mpesa.code, manualMessage: `Typed with a past sale: ${mpesa.code}`, resultDescription: "Code typed with a past sale; not yet confirmed by Safaricom." });
        mpesaPaymentId = payment.insertId;
      }
      await tx.update(orders).set({ orderNumber, paymentReference: mpesa ? mpesa.code : cashReference }).where(eq(orders.id, orderId));
      const inDrawer = Boolean(cash && sale.cashInDrawer);
      await tx.insert(posBackdatedSales).values({ orderId, enteredBy: auth.session.userId, reason: sale.reason, cashSessionId: inDrawer ? session.id : null, cashAmount: (inDrawer ? cash!.amount : 0).toFixed(2) });
      await tx.insert(activityLogs).values({ actorId: auth.session.userId, action: "POS_PAST_SALE_ENTERED", entityType: "order", entityId: String(orderId), metadata: { orderNumber, soldAt: soldAt.toISOString(), soldAtKenya: nairobiDateTime(soldAt), reason: sale.reason, branchId: branch.id, sessionId: session.id, cashInDrawer: inDrawer, total: totals.total, discount: sale.discountAmount, paymentMethods: sale.payments.map((part) => part.method), ...(priceChanges.length ? { priceChanges } : {}) } });
      return { orderId, orderNumber, mpesaPaymentId };
    });
    // No receipt message goes out: the customer bought this days ago.
    let paid = !mpesa;
    if (mpesa) {
      const settled = await settlePaymentByExactReceipt(created.mpesaPaymentId!);
      paid = settled.paid;
      if (settled.problem) notes.push(settled.problem);
      else if (!paid) notes.push(`M-PESA code ${mpesa.code} is not confirmed yet. The sale counts once Safaricom or the office confirms it.`);
    }
    return json({ ok: true, id: created.orderId, orderNumber: created.orderNumber, total: totals.total, paid, notes }, { status: 201 });
  } catch (error) {
    if (isDuplicateKey(error)) { const now = await alreadyRecorded(sale.id, sale.total); if (now) return now; }
    if (error instanceof Error && error.message === "SESSION") return json({ error: "Open your till session before entering past sales." }, { status: 409 });
    if ((error instanceof Error && error.message === "CODE") || (mpesa && isDuplicateKey(error))) return json({ error: `M-PESA code ${mpesa!.code} is already on another sale. This sale may have been entered before.` }, { status: 409 });
    console.error("A past sale could not be recorded", error);
    return json({ error: "The past sale could not be recorded. Nothing was changed; try again." }, { status: 500 });
  }
}
