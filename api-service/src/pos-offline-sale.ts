import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import {
  activityLogs, branchInventory, branches, orderItemFulfilments, orderItems, orders,
  paymentTransactions, posHeldSales, posSessions, products,
} from "../../db/schema";
import { healthfieldOrderNumber } from "../../lib/order-number";
import { cashChange, sessionCashDifference } from "../../lib/pos";
import { mpesaCode, offlineSaleProblem, offlineSaleTime, offlineTotals, stockAfterOfflineSale } from "../../lib/pos-offline";
import type { Session } from "./auth";
import { getDb } from "./db";
import { json } from "./http";
import { queueOrderSms, queuePaidOrderNotification } from "./order-notifications";
import { settlePaymentByExactReceipt } from "./payment-handlers";
import { consumePosBatches } from "./pos-inventory";
import { allocateDiscount, isDuplicateKey } from "./pos-sale";
import { requireTeamPermission, sessionHasPermission } from "./staff-permissions";

const amount = z.coerce.number().finite().nonnegative().max(100_000_000);
export const offlineSaleSchema = z.object({
  id: z.string().uuid(),
  sessionId: z.coerce.number().int().positive(),
  cashierId: z.coerce.number().int().positive(),
  soldAt: z.string().max(40),
  receiptNumber: z.string().regex(/^OFF-[A-Z0-9-]{4,40}$/),
  heldSaleId: z.coerce.number().int().positive().optional(),
  customerName: z.string().trim().max(200).optional(),
  phone: z.string().trim().max(30).optional(),
  // A mistyped address must not stop a sale that has already been made; it is dropped below.
  email: z.string().trim().max(190).optional(),
  discountAmount: amount,
  vatRate: z.coerce.number().finite().min(0).max(100),
  prescriptionSeen: z.boolean(),
  items: z.array(z.object({
    productId: z.coerce.number().int().positive(), name: z.string().trim().min(1).max(220), packSize: z.string().max(100).nullish(),
    quantity: z.coerce.number().int().min(1).max(999), unitPrice: amount.positive(), shelfPrice: amount.positive(), prescriptionRequired: z.boolean().optional(),
  })).min(1).max(250),
  delivery: z.object({
    fee: z.coerce.number().finite().nonnegative().max(100_000), address: z.string().trim().min(3).max(1000), area: z.string().trim().max(160).optional(),
    latitude: z.coerce.number().min(-90).max(90).optional(), longitude: z.coerce.number().min(-180).max(180).optional(),
  }).optional(),
  payments: z.array(z.object({ method: z.enum(["CASH", "MANUAL_MPESA"]), amount: amount.positive(), cashReceived: amount.optional(), code: z.string().max(20).optional() })).min(1).max(2),
  total: amount.positive(),
});

const isAdmin = (session: Session) => session.role === "ADMIN" || session.role === "SUPER_ADMIN";

/** The answer for a sale that is already recorded, or null. The same ID with another total is not the same sale. */
export async function alreadyRecorded(id: string, total: number) {
  const [order] = await getDb().select({ id: orders.id, orderNumber: orders.orderNumber, total: orders.total, paymentStatus: orders.paymentStatus }).from(orders).where(eq(orders.checkoutToken, id)).limit(1);
  if (!order) return null;
  if (Math.abs(Number(order.total) - total) > 0.004) return json({ error: `This sale's ID already belongs to ${order.orderNumber}, which has a different total. Ask an administrator to compare the two.` }, { status: 409 });
  return json({ ok: true, duplicate: true, id: order.id, orderNumber: order.orderNumber, total: Number(order.total), paid: order.paymentStatus === "PAID", notes: [], recordedAt: Date.now() });
}

/**
 * Records a sale the till made without internet. It has already happened, so short stock, a price that
 * changed meanwhile, a product taken off sale or a session closed elsewhere do not refuse it: they are
 * recorded beside it and told to the cashier. The ID made on the device keeps it from being recorded twice.
 */
export async function handlePosOfflineSale(request: Request) {
  const auth = await requireTeamPermission(request, "POS_USE");
  if ("response" in auth) return auth.response;
  if (request.method === "PATCH") return correctCode(request, auth.session);
  if (request.method !== "POST") return json({ error: "Method not allowed." }, { status: 405 });
  const parsed = offlineSaleSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: `This sale is incomplete (${parsed.error.issues[0]?.path.join(".") || "unreadable"}).` }, { status: 400 });
  const sale = parsed.data;
  const problem = offlineSaleProblem(sale);
  if (problem) return json({ error: problem }, { status: 400 });

  const db = getDb();
  const [owner] = await db.select({ userId: posSessions.userId }).from(posSessions).where(eq(posSessions.id, sale.sessionId)).limit(1);
  if (!owner || owner.userId !== sale.cashierId) return json({ error: "The cashier session of this sale was not found." }, { status: 409 });
  if (owner.userId !== auth.session.userId && !isAdmin(auth.session)) return json({ error: "This sale was made by another cashier, who has to sign in to send it." }, { status: 403 });
  const recorded = await alreadyRecorded(sale.id, sale.total);
  if (recorded) return recorded;

  const edited = sale.items.filter((item) => Math.abs(item.unitPrice - item.shelfPrice) > 0.004);
  if (edited.length && !sessionHasPermission(auth.session, "POS_PRICE_EDIT")) return json({ error: "You do not have permission to change prices at the till." }, { status: 409 });

  const totals = offlineTotals(sale);
  const cash = sale.payments.find((part) => part.method === "CASH");
  const mpesa = sale.payments.find((part) => part.method === "MANUAL_MPESA");
  const email = z.string().email().safeParse(sale.email).data ?? null;
  const notes: string[] = [];

  try {
    const created = await db.transaction(async (tx) => {
      const [session] = await tx.select().from(posSessions).where(eq(posSessions.id, sale.sessionId)).limit(1).for("update");
      const [opened] = await tx.select({ unix: sql<number>`unix_timestamp(${posSessions.openedAt})` }).from(posSessions).where(eq(posSessions.id, session.id)).limit(1);
      const [branch] = await tx.select({ id: branches.id, code: branches.code }).from(branches).where(eq(branches.id, session.branchId)).limit(1);
      const soldAt = offlineSaleTime(sale.soldAt, Number(opened.unix) * 1000, Date.now());
      const productIds = sale.items.map((item) => item.productId).sort((a, b) => a - b);
      const catalog = await tx.select().from(products).where(inArray(products.id, productIds));
      const known = productIds.filter((id) => catalog.some((product) => product.id === id));
      // A product this shop has no stock line for gets an empty one, so the sale has something to count against.
      for (const productId of known) await tx.insert(branchInventory).values({ branchId: branch.id, productId, quantityAvailable: 0, quantityReserved: 0, updatedBy: session.userId }).onDuplicateKeyUpdate({ set: { productId: sql`${branchInventory.productId}` } });
      const stockRows = known.length ? await tx.select().from(branchInventory).where(and(eq(branchInventory.branchId, branch.id), inArray(branchInventory.productId, known))).orderBy(branchInventory.productId).for("update") : [];

      const cashOnly = !mpesa;
      const [order] = await tx.insert(orders).values({
        orderNumber: `TMP-${randomUUID().replaceAll("-", "").slice(0, 20).toUpperCase()}`, checkoutToken: sale.id,
        customerName: sale.customerName || "Walk-in customer", phone: sale.phone || "Walk-in", email,
        fulfilmentMethod: sale.delivery ? "DELIVERY" : "PICKUP", status: cashOnly ? "COMPLETED" : "AWAITING_PAYMENT", paymentStatus: cashOnly ? "PAID" : "PENDING",
        ...(sale.delivery ? {
          deliveryAddress: sale.delivery.address, deliveryArea: sale.delivery.area || null,
          deliveryLatitude: sale.delivery.latitude?.toFixed(7) ?? null, deliveryLongitude: sale.delivery.longitude?.toFixed(7) ?? null,
        } : {}),
        paymentMethod: sale.payments.length > 1 ? "SPLIT" : sale.payments[0].method,
        amountPaid: (cash?.amount ?? 0).toFixed(2), subtotal: totals.subtotal.toFixed(2), deliveryFee: totals.deliveryFee.toFixed(2), discount: sale.discountAmount.toFixed(2), vat: totals.vat.toFixed(2), vatRate: sale.vatRate.toFixed(2), total: totals.total.toFixed(2),
        suggestedBranchId: branch.id, posSessionId: session.id, cashierId: session.userId, tillId: session.tillId, transactedAt: soldAt,
      });
      const orderId = order.insertId;
      const orderNumber = healthfieldOrderNumber(branch.code, orderId);

      const shortStock: Array<{ productId: number; name: string; sold: number; short: number }> = [];
      const priceChanges: Array<{ productId: number; name: string; soldAt: number; shelfOnTill: number; shelfNow: number | null }> = [];
      const lines = allocateDiscount(sale.items.map((item) => ({ item, base: Math.round(item.unitPrice * item.quantity * 100) / 100 })), sale.discountAmount);
      for (const { item, total: lineTotal } of lines) {
        const product = catalog.find((entry) => entry.id === item.productId);
        const [line] = await tx.insert(orderItems).values({ orderId, productId: product?.id ?? null, productName: product?.name ?? item.name, quantity: item.quantity, unitPrice: (lineTotal / item.quantity).toFixed(2), lineTotal: lineTotal.toFixed(2), unitCost: product?.costPrice ?? null });
        const shelfNow = product ? Number(product.discountPrice ?? product.price) : null;
        if (Math.abs(item.unitPrice - item.shelfPrice) > 0.004 || (shelfNow !== null && Math.abs(shelfNow - item.shelfPrice) > 0.004)) priceChanges.push({ productId: item.productId, name: item.name, soldAt: item.unitPrice, shelfOnTill: item.shelfPrice, shelfNow });
        if (shelfNow !== null && Math.abs(shelfNow - item.shelfPrice) > 0.004) notes.push(`${item.name} was sold at KES ${item.unitPrice.toLocaleString("en-KE")}; its shelf price is now KES ${shelfNow.toLocaleString("en-KE")}.`);
        if (!product) notes.push(`${item.name} is no longer in the product list. The sale is recorded, but no stock was taken off.`);
        else if (!product.isActive) notes.push(`${item.name} has been taken off sale since. The sale is recorded.`);
        if (product?.prescriptionRequired && !item.prescriptionRequired) notes.push(`${item.name} now needs a prescription. Check that this customer had one.`);

        const stock = stockRows.find((row) => row.productId === item.productId);
        if (stock) {
          const after = stockAfterOfflineSale(stock.quantityAvailable, stock.quantityReserved, item.quantity);
          // An M-PESA sale is held as reserved until its payment is confirmed, like any other till payment.
          await tx.update(branchInventory).set(cashOnly ? { quantityAvailable: after.available, updatedBy: session.userId } : { quantityReserved: stock.quantityReserved + item.quantity, updatedBy: session.userId }).where(eq(branchInventory.id, stock.id));
          if (cashOnly) await consumePosBatches(tx, branch.id, item.productId, item.quantity);
          if (after.short > 0) {
            shortStock.push({ productId: item.productId, name: item.name, sold: item.quantity, short: after.short });
            notes.push(`${item.name}: ${item.quantity} sold, but the system had only ${item.quantity - after.short} left. Count this product.`);
          }
        }
        await tx.insert(orderItemFulfilments).values({ orderItemId: line.insertId, branchId: branch.id, handledBy: session.userId, quantityReserved: cashOnly || !stock ? 0 : item.quantity, quantityPacked: cashOnly ? item.quantity : 0, status: cashOnly ? "READY" : "RESERVED" });
      }

      // The number on the customer's paper stays findable: it is the reference of the payment.
      const taken = async (reference: string) => (await tx.select({ id: paymentTransactions.id }).from(paymentTransactions).where(eq(paymentTransactions.receiptNumber, reference)).limit(1)).length > 0;
      let cashReference: string | null = null;
      if (cash) {
        cashReference = `CASH-${sale.receiptNumber}`;
        if (await taken(cashReference)) cashReference = `${cashReference}-${orderId}`;
        await tx.insert(paymentTransactions).values({
          orderId, method: "CASH", channel: "POS", status: "PAID", amount: cash.amount.toFixed(2), tenderedAmount: (cash.cashReceived ?? cash.amount).toFixed(2),
          changeGiven: (cashChange(cash.amount, cash.cashReceived ?? cash.amount) || 0).toFixed(2), phone: sale.phone || null, receiptNumber: cashReference, verifiedAt: soldAt, reviewedBy: session.userId, reviewedAt: soldAt,
        });
      }
      let mpesaPaymentId: number | null = null;
      if (mpesa) {
        const codeUsed = await taken(mpesa.code!);
        if (codeUsed) notes.push(`M-PESA code ${mpesa.code} is already on another sale. Check the customer's message and correct the code.`);
        const [payment] = await tx.insert(paymentTransactions).values({
          orderId, method: "MANUAL_MPESA", channel: "POS", status: "REQUIRES_REVIEW", amount: mpesa.amount.toFixed(2), phone: sale.phone || null,
          receiptNumber: codeUsed ? null : mpesa.code, manualMessage: `Typed at the till without internet: ${mpesa.code}`,
          resultDescription: codeUsed ? `The code ${mpesa.code} typed at the till is already used by another payment.` : "Code typed at the till without internet; not yet confirmed by Safaricom.",
        });
        mpesaPaymentId = payment.insertId;
      }
      await tx.update(orders).set({ orderNumber, paymentReference: cashOnly ? cashReference : mpesa!.code }).where(eq(orders.id, orderId));

      if (sale.heldSaleId) await tx.update(posHeldSales).set({ status: "COMPLETED", completedOrderId: orderId }).where(and(eq(posHeldSales.id, sale.heldSaleId), eq(posHeldSales.sessionId, session.id), inArray(posHeldSales.status, ["HELD", "RESUMED"])));

      const late = session.status === "CLOSED";
      if (late) {
        // The money was in the drawer when it was counted, so it belongs in what the drawer should have held.
        const expected = Math.round((Number(session.expectedCash) + (cash?.amount ?? 0)) * 100) / 100;
        const difference = sessionCashDifference(Number(session.actualCash), expected);
        const remark = `${orderNumber} (KES ${totals.total.toLocaleString("en-KE")}, sold without internet) arrived after closing${cash ? "; expected cash corrected" : ""}.`;
        await tx.update(posSessions).set({ expectedCash: expected.toFixed(2), cashDifference: difference.toFixed(2), closingNotes: [session.closingNotes, remark].filter(Boolean).join("\n") }).where(eq(posSessions.id, session.id));
        notes.push(`Session ${session.sessionNumber} was already closed. The sale was added to it${cash ? ` and its expected cash is now KES ${expected.toLocaleString("en-KE")}` : ""}.`);
      }
      await tx.insert(activityLogs).values({
        actorId: auth.session.userId, action: "POS_OFFLINE_SALE_RECORDED", entityType: "order", entityId: String(orderId),
        metadata: {
          sessionId: session.id, branchId: branch.id, tillId: session.tillId, cashierId: session.userId, total: totals.total, discount: sale.discountAmount, offlineReceipt: sale.receiptNumber, soldAt: soldAt.toISOString(), soldAtOnTill: sale.soldAt, itemCount: lines.length,
          paymentMethods: sale.payments.map((part) => part.method), ...(late ? { sessionWasClosed: true } : {}), ...(shortStock.length ? { shortStock } : {}), ...(priceChanges.length ? { priceChanges } : {}),
          ...(sale.items.some((item) => item.prescriptionRequired) ? { prescriptionSeen: sale.prescriptionSeen, prescriptionProducts: sale.items.filter((item) => item.prescriptionRequired).map((item) => item.name) } : {}),
          ...(sale.delivery ? { delivery: { fee: totals.deliveryFee, setByCashier: true } } : {}),
        },
      });
      return { orderId, orderNumber, mpesaPaymentId };
    });

    let paid = !mpesa;
    if (paid) {
      queuePaidOrderNotification(created.orderId);
      queueOrderSms(created.orderId, "POS_SALE_COMPLETE");
    } else {
      const settled = await settlePaymentByExactReceipt(created.mpesaPaymentId!);
      paid = settled.paid;
      if (settled.problem) notes.push(settled.problem);
    }
    return json({ ok: true, id: created.orderId, orderNumber: created.orderNumber, total: totals.total, paid, notes, recordedAt: Date.now() }, { status: 201 });
  } catch (error) {
    // The same sale arriving twice at the same moment: the second one finds the first.
    if (isDuplicateKey(error)) {
      const recordedNow = await alreadyRecorded(sale.id, sale.total);
      if (recordedNow) return recordedNow;
    }
    console.error("An offline POS sale could not be recorded", { receiptNumber: sale.receiptNumber, error });
    return json({ error: "The server could not record this sale. It stays on the till and will be tried again." }, { status: 500 });
  }
}

/** Puts right an M-PESA code mistyped at an offline till, then looks for exactly that payment again. */
async function correctCode(request: Request, session: Session) {
  const input = await request.json().catch(() => null) as { id?: unknown; code?: unknown } | null;
  const code = mpesaCode(typeof input?.code === "string" ? input.code.slice(0, 2500) : "");
  if (typeof input?.id !== "string" || !z.string().uuid().safeParse(input.id).success) return json({ error: "Sale not found." }, { status: 400 });
  if (!code) return json({ error: "Enter the 10-character M-PESA code from the customer's message." }, { status: 400 });
  const db = getDb();
  const [row] = await db.select({ orderId: orders.id, paymentStatus: orders.paymentStatus, cashierId: orders.cashierId, paymentId: paymentTransactions.id, status: paymentTransactions.status })
    .from(orders).innerJoin(paymentTransactions, and(eq(paymentTransactions.orderId, orders.id), eq(paymentTransactions.method, "MANUAL_MPESA"), eq(paymentTransactions.channel, "POS"))).where(eq(orders.checkoutToken, input.id)).limit(1);
  if (!row || (row.cashierId !== session.userId && !isAdmin(session))) return json({ error: "Sale not found." }, { status: 404 });
  if (row.paymentStatus === "PAID") return json({ ok: true, paid: true });
  if (!["PENDING", "REQUIRES_REVIEW", "FAILED"].includes(row.status)) return json({ error: "This payment can no longer be changed." }, { status: 409 });
  try {
    await db.transaction(async (tx) => {
      await tx.update(paymentTransactions).set({ receiptNumber: code, status: "REQUIRES_REVIEW", manualMessage: `Corrected at the till: ${code}`, resultDescription: "Code corrected at the till; not yet confirmed by Safaricom." }).where(eq(paymentTransactions.id, row.paymentId));
      await tx.update(orders).set({ paymentReference: code, paymentStatus: "PENDING" }).where(eq(orders.id, row.orderId));
      await tx.insert(activityLogs).values({ actorId: session.userId, action: "POS_OFFLINE_CODE_CORRECTED", entityType: "order", entityId: String(row.orderId), metadata: { code } });
    });
  } catch (error) {
    if (isDuplicateKey(error)) return json({ error: `M-PESA code ${code} is already on another sale.` }, { status: 409 });
    throw error;
  }
  const settled = await settlePaymentByExactReceipt(row.paymentId);
  return json({ ok: true, paid: settled.paid, message: settled.paid ? "Payment confirmed." : settled.problem || "Code saved. Safaricom has not confirmed it yet." });
}

/**
 * Takes a sale the server refused off the till, after keeping a full copy in the activity log: whoever
 * settles it by hand still has every detail, and it can never disappear without a name and a reason.
 */
export async function handlePosOfflineSetAside(request: Request) {
  const auth = await requireTeamPermission(request, "POS_USE");
  if ("response" in auth) return auth.response;
  if (request.method !== "POST") return json({ error: "Method not allowed." }, { status: 405 });
  const text = await request.text().catch(() => "");
  if (text.length > 100_000) return json({ error: "This sale is too large to keep." }, { status: 413 });
  const parsed = z.object({ reason: z.string().trim().min(5).max(500), error: z.string().max(1000).default(""), sale: z.object({ id: z.string().uuid(), receiptNumber: z.string().max(60) }).loose() }).safeParse((() => { try { return JSON.parse(text); } catch { return null; } })());
  if (!parsed.success) return json({ error: "Write in a few words what was done about this sale." }, { status: 400 });
  await getDb().insert(activityLogs).values({ actorId: auth.session.userId, action: "POS_OFFLINE_SALE_SET_ASIDE", entityType: "pos_offline_sale", entityId: parsed.data.sale.id, metadata: { reason: parsed.data.reason, refusedBecause: parsed.data.error, sale: parsed.data.sale } });
  return json({ ok: true });
}
