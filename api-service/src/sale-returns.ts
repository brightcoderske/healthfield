import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { activityLogs, branches, branchInventory, orderItemFulfilments, orderItems, orders, posBackdatedSales, posSessions, posTills, products, productBatches, saleReturnItems, saleReturns, users } from "../../db/schema";
import { everythingLeft, refundAmounts, returnProblem, type ReturnableSale } from "../../lib/sale-returns";
import type { Session } from "./auth";
import { getDb } from "./db";
import { json } from "./http";
import { isDuplicateKey } from "./pos-sale";
import { AT_TILL, rows, SALE_DATE, shopScope, SOLD } from "./sales-reports";
import { requireAnyTeamPermission, requireTeamPermission, sessionHasPermission } from "./staff-permissions";

type Database = ReturnType<typeof getDb>;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
const cents = (value: number) => Math.round(value * 100) / 100;
/** `%` and `_` typed by someone mean themselves. */
export const like = (text: string) => `%${text.replace(/[\\%_]/g, "\\$&")}%`;

/** The latest sales, or the ones that match an order number, M-PESA code, name or phone. */
export async function handleSalesList(request: Request) {
  const auth = await requireAnyTeamPermission(request, ["SALES_RETURN", "SALES_REVERSE"]);
  if ("response" in auth) return auth.response;
  const scope = shopScope(auth.session, request);
  if ("response" in scope) return scope.response;
  // Asked in the body, so names and phone numbers never end up in the host's address logs.
  if (request.method !== "POST") return json({ error: "Method not allowed." }, { status: 405 });
  const asked = await request.json().catch(() => null) as { q?: unknown } | null;
  const search = typeof asked?.q === "string" ? asked.q.trim().slice(0, 100) : "";
  const values: unknown[] = [];
  let match = "";
  if (search) {
    const text = like(search);
    match = ` and (o.order_number like ? or o.customer_name like ? or o.payment_reference like ? or exists (select 1 from payment_transactions t where t.order_id = o.id and t.receipt_number like ?)`;
    values.push(text, text, text, text);
    const digits = search.replace(/\D/g, "").replace(/^(254|0)/, "");
    if (digits.length >= 4 && /^[\d\s+-]+$/.test(search)) { match += " or replace(replace(o.phone, ' ', ''), '-', '') like ?"; values.push(like(digits)); }
    match += ")";
  }
  const list = await rows<{ id: number; number: string; customer: string; total: string; method: string; reference: string | null; sold: number; entered: number | null; shop: string | null; cashier: string | null; till: number; returned: string }>(`select o.id, o.order_number number, o.customer_name customer, o.total, o.payment_method method, o.payment_reference reference, unix_timestamp(${SALE_DATE}) sold, unix_timestamp(p.entered_at) entered, b.name shop, u.first_name cashier, ${AT_TILL} till, (select coalesce(sum(r.total_amount), 0) from sale_returns r where r.order_id = o.id) returned from orders o left join branches b on b.id = o.suggested_branch_id left join users u on u.id = o.cashier_id left join pos_backdated_sales p on p.order_id = o.id where ${SOLD} and o.status = 'COMPLETED'${scope.branchId ? ` and o.suggested_branch_id = ${Number(scope.branchId)}` : ""}${match} order by ${search ? SALE_DATE : "o.id"} desc limit 60`, values);
  return json({ sales: list.map((row) => ({ ...row, till: Boolean(row.till), total: Number(row.total), returned: Number(row.returned), sold: new Date(Number(row.sold) * 1000).toISOString(), entered: row.entered ? new Date(Number(row.entered) * 1000).toISOString() : null })) });
}

async function loadSale(db: Database | Transaction, id: number, lock = false) {
  const find = db.select().from(orders).where(eq(orders.id, id)).limit(1);
  const [order] = lock ? await find.for("update") : await find;
  if (!order) return null;
  const [lines, returns, returnedLines] = await Promise.all([
    db.select({ id: orderItems.id, productId: orderItems.productId, name: orderItems.productName, quantity: orderItems.quantity, lineTotal: orderItems.lineTotal, unitCost: orderItems.unitCost, productCost: products.costPrice }).from(orderItems).leftJoin(products, eq(products.id, orderItems.productId)).where(eq(orderItems.orderId, id)).orderBy(asc(orderItems.id)),
    db.select().from(saleReturns).where(eq(saleReturns.orderId, id)).orderBy(asc(saleReturns.id)),
    db.select({ itemId: saleReturnItems.orderItemId, returnId: saleReturnItems.returnId, name: saleReturnItems.productName, quantity: saleReturnItems.quantity, amount: saleReturnItems.amount, restocked: saleReturnItems.restocked }).from(saleReturnItems).innerJoin(saleReturns, eq(saleReturns.id, saleReturnItems.returnId)).where(eq(saleReturns.orderId, id)),
  ]);
  const sum = (key: "totalAmount" | "vatAmount" | "deliveryAmount") => cents(returns.reduce((total, row) => total + Number(row[key]), 0));
  const sale: ReturnableSale = {
    total: Number(order.total), vat: Number(order.vat), deliveryFee: Number(order.deliveryFee), returnedTotal: sum("totalAmount"), returnedVat: sum("vatAmount"), returnedDelivery: sum("deliveryAmount"),
    lines: lines.map((line) => { const back = returnedLines.filter((row) => row.itemId === line.id); return { id: line.id, quantity: line.quantity, lineTotal: Number(line.lineTotal), returnedQuantity: back.reduce((total, row) => total + row.quantity, 0), returnedAmount: cents(back.reduce((total, row) => total + Number(row.amount), 0)) }; }),
  };
  return { order, lines, returns, returnedLines, sale };
}

/** Drawers a cash refund can come out of: this person's open tills in the shop, and the till that made the sale. */
const openDrawers = (db: Database | Transaction, session: Session, order: { suggestedBranchId: number | null; posSessionId: number | null }) => order.suggestedBranchId === null ? Promise.resolve([]) : db.select({ id: posSessions.id, till: posTills.name, cashier: users.firstName, userId: posSessions.userId }).from(posSessions).innerJoin(posTills, eq(posTills.id, posSessions.tillId)).innerJoin(users, eq(users.id, posSessions.userId))
  .where(and(eq(posSessions.status, "OPEN"), eq(posSessions.branchId, order.suggestedBranchId), sql`(${posSessions.userId} = ${session.userId} or ${posSessions.id} = ${order.posSessionId ?? 0})`)).orderBy(asc(posSessions.id));

const mayOpen = (session: Session, branchId: number | null) => session.role !== "STAFF" || (session.homeBranchId !== null && session.homeBranchId === branchId);

export async function handleSaleDetail(request: Request, id: number) {
  const auth = await requireAnyTeamPermission(request, ["SALES_LIVE_VIEW", "SALES_RETURN", "SALES_REVERSE"]);
  if ("response" in auth) return auth.response;
  const db = getDb();
  const found = await loadSale(db, id);
  if (!found || !mayOpen(auth.session, found.order.suggestedBranchId)) return json({ error: "Sale not found." }, { status: 404 });
  const { order, lines, sale } = found;
  const [drawers, [place], people] = await Promise.all([
    openDrawers(db, auth.session, order),
    rows<{ shop: string | null; cashier: string | null; sold: number; entered: number | null; reason: string | null }>(`select b.name shop, concat_ws(' ', u.first_name, u.last_name) cashier, unix_timestamp(${SALE_DATE}) sold, unix_timestamp(p.entered_at) entered, p.reason from orders o left join branches b on b.id = o.suggested_branch_id left join users u on u.id = o.cashier_id left join pos_backdated_sales p on p.order_id = o.id where o.id = ?`, [id]),
    rows<{ id: number; who: string; at: number }>("select r.id, concat_ws(' ', u.first_name, u.last_name) who, unix_timestamp(r.created_at) at from sale_returns r join users u on u.id = r.processed_by where r.order_id = ?", [id]),
  ]);
  // Watching the sales is not a reason to see a customer's number.
  const seesPhone = (["SALES_RETURN", "SALES_REVERSE", "CUSTOMER_HISTORY_VIEW"] as const).some((permission) => sessionHasPermission(auth.session, permission));
  return json({
    id: order.id, number: order.orderNumber, customer: order.customerName, phone: seesPhone ? order.phone : "", method: order.paymentMethod, reference: order.paymentReference, status: order.status, paid: order.paymentStatus === "PAID",
    shop: place.shop, cashier: place.cashier || null, sold: new Date(Number(place.sold) * 1000).toISOString(), entered: place.entered ? new Date(Number(place.entered) * 1000).toISOString() : null, enteredBecause: place.reason, discount: Number(order.discount),
    sale: { ...sale, lines: sale.lines.map((line) => ({ ...line, name: lines.find((entry) => entry.id === line.id)!.name })) },
    returns: found.returns.map((row) => { const by = people.find((entry) => entry.id === row.id); return { id: row.id, number: row.returnNumber, kind: row.kind, reason: row.reason, method: row.refundMethod, reference: row.refundReference, total: Number(row.totalAmount), who: by?.who ?? "", at: new Date(Number(by?.at ?? 0) * 1000).toISOString(), lines: found.returnedLines.filter((line) => line.returnId === row.id).map((line) => ({ name: line.name, quantity: line.quantity, restocked: line.restocked })) }; }),
    drawers: drawers.map((drawer) => ({ id: drawer.id, name: `${drawer.till} · ${drawer.cashier}`, mine: drawer.userId === auth.session.userId })),
    mayReturn: sessionHasPermission(auth.session, "SALES_RETURN"), mayReverse: sessionHasPermission(auth.session, "SALES_REVERSE"),
  });
}

/** Puts units back into the supplier batches they were sold from: the last batch that was sold from first. */
async function restoreBatches(tx: Transaction, branchId: number, productId: number, quantity: number) {
  let left = quantity;
  const batches = await tx.select().from(productBatches).where(and(eq(productBatches.branchId, branchId), eq(productBatches.productId, productId), sql`${productBatches.quantityRemaining} < ${productBatches.quantityReceived}`)).orderBy(sql`${productBatches.expiryDate} is null desc`, sql`${productBatches.expiryDate} desc`, sql`${productBatches.id} desc`).for("update");
  for (const batch of batches) {
    if (left <= 0) break;
    const back = Math.min(left, batch.quantityReceived - batch.quantityRemaining);
    await tx.update(productBatches).set({ quantityRemaining: batch.quantityRemaining + back }).where(eq(productBatches.id, batch.id));
    left -= back;
  }
}

class Refused extends Error {}

/** Takes goods back, or undoes a whole sale. The sale itself is never changed. */
export async function handleSaleReturn(request: Request, id: number) {
  if (request.method !== "POST") return json({ error: "Method not allowed." }, { status: 405 });
  const parsed = z.object({
    kind: z.enum(["RETURN", "REVERSAL"]), token: z.string().uuid(), reason: z.string().trim().min(3).max(500),
    refundMethod: z.enum(["CASH", "MPESA", "OTHER", "NONE"]), refundReference: z.string().trim().max(120).optional(), drawerId: z.coerce.number().int().positive().optional(),
    // For a reversal only `restock` is read: everything that is left goes back.
    items: z.array(z.object({ id: z.coerce.number().int().positive(), quantity: z.coerce.number().int().min(0).max(100_000), restock: z.boolean() })).max(250),
    // What the screen promised the customer; if the sale changed meanwhile the two differ and nothing is recorded.
    expectedTotal: z.coerce.number().finite().nonnegative(),
  }).safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "Choose what is returned, how the money is given back, and write the reason." }, { status: 400 });
  const input = parsed.data;
  const auth = await requireTeamPermission(request, input.kind === "RETURN" ? "SALES_RETURN" : "SALES_REVERSE");
  if ("response" in auth) return auth.response;
  if (input.refundMethod === "NONE" && input.kind === "RETURN") return json({ error: "Choose how the money was given back." }, { status: 400 });
  if (input.refundMethod === "MPESA" && !input.refundReference) return json({ error: "Enter the M-PESA code of the money you sent back." }, { status: 400 });
  const db = getDb();
  const already = async () => {
    const [row] = await db.select({ orderId: saleReturns.orderId, number: saleReturns.returnNumber, total: saleReturns.totalAmount }).from(saleReturns).where(eq(saleReturns.requestToken, input.token)).limit(1);
    return row && row.orderId === id ? json({ ok: true, duplicate: true, number: row.number, total: Number(row.total) }) : null;
  };
  const recorded = await already();
  if (recorded) return recorded;
  try {
    const done = await db.transaction(async (tx) => {
      // Same order of locks as a sale: the drawer, the sale, then the stock.
      let drawer: number | null = null;
      if (input.refundMethod === "CASH") {
        if (!input.drawerId) throw new Refused("Choose the open till the cash comes out of. Without an open till, choose Other.");
        const [open] = await tx.select({ id: posSessions.id, status: posSessions.status }).from(posSessions).where(eq(posSessions.id, input.drawerId)).limit(1).for("update");
        if (open?.status !== "OPEN") throw new Refused("That till is no longer open. Choose another one.");
        drawer = open.id;
      }
      const found = await loadSale(tx, id, true);
      if (!found || !mayOpen(auth.session, found.order.suggestedBranchId)) throw new Refused("Sale not found.");
      const { order, sale, lines } = found;
      if (order.paymentStatus !== "PAID" || order.status !== "COMPLETED") throw new Refused("Only a paid and completed sale can be returned or reversed. Cancel this one from Orders instead.");
      if (drawer && !(await openDrawers(tx, auth.session, order)).some((entry) => entry.id === drawer)) throw new Refused("Cash can only come out of your own open till, or the till that made the sale.");
      const picks = input.kind === "REVERSAL" ? everythingLeft(sale) : input.items.filter((item) => item.quantity > 0).map(({ id: itemId, quantity }) => ({ id: itemId, quantity }));
      if (input.kind === "REVERSAL" && !picks.length) throw new Refused("Everything in this sale has already been returned.");
      const problem = returnProblem(sale, picks);
      if (problem) throw new Refused(problem);
      const refund = refundAmounts(sale, picks, input.kind === "REVERSAL");
      if (Math.abs(refund.total - input.expectedTotal) > 0.004) throw new Refused("This sale has changed since you opened it. Open it again.");
      const [branch] = order.suggestedBranchId ? await tx.select({ code: branches.code }).from(branches).where(eq(branches.id, order.suggestedBranchId)).limit(1) : [];
      const [created] = await tx.insert(saleReturns).values({
        returnNumber: "", requestToken: input.token, orderId: id, kind: input.kind, branchId: order.suggestedBranchId, sessionId: drawer, processedBy: auth.session.userId, reason: input.reason,
        refundMethod: input.refundMethod, refundReference: input.refundReference || null, goodsAmount: refund.goods.toFixed(2), vatAmount: refund.vat.toFixed(2), deliveryAmount: refund.delivery.toFixed(2), totalAmount: refund.total.toFixed(2),
      });
      const number = `${input.kind === "RETURN" ? "RET" : "REV"}-${branch?.code ?? "WEB"}-${String(created.insertId).padStart(5, "0")}`;
      await tx.update(saleReturns).set({ returnNumber: number }).where(eq(saleReturns.id, created.insertId));
      const places = await tx.select({ itemId: orderItemFulfilments.orderItemId, branchId: orderItemFulfilments.branchId }).from(orderItemFulfilments).where(inArray(orderItemFulfilments.orderItemId, refund.lines.map((line) => line.id)));
      const goods = refund.lines.map((line) => ({ ...line, source: lines.find((entry) => entry.id === line.id)! })).sort((a, b) => (a.source.productId ?? 0) - (b.source.productId ?? 0));
      for (const line of goods) {
        const branchId = places.find((place) => place.itemId === line.id)?.branchId ?? order.suggestedBranchId;
        const wanted = input.items.find((item) => item.id === line.id)?.restock ?? false;
        const restocked = Boolean(wanted && line.source.productId && branchId);
        if (restocked) {
          await tx.insert(branchInventory).values({ branchId: branchId!, productId: line.source.productId!, quantityAvailable: line.quantity, quantityReserved: 0, updatedBy: auth.session.userId }).onDuplicateKeyUpdate({ set: { quantityAvailable: sql`${branchInventory.quantityAvailable} + ${line.quantity}`, updatedBy: auth.session.userId } });
          await restoreBatches(tx, branchId!, line.source.productId!, line.quantity);
        }
        const cost = [line.source.unitCost, line.source.productCost].find((value) => Number(value) > 0) ?? null;
        await tx.insert(saleReturnItems).values({ returnId: created.insertId, orderItemId: line.id, productId: line.source.productId, productName: line.source.name, quantity: line.quantity, amount: line.amount.toFixed(2), unitCost: cost, restocked });
      }
      await tx.insert(activityLogs).values({ actorId: auth.session.userId, action: input.kind === "RETURN" ? "SALE_RETURNED" : "SALE_REVERSED", entityType: "order", entityId: String(id), metadata: { returnNumber: number, orderNumber: order.orderNumber, reason: input.reason, total: refund.total, refundMethod: input.refundMethod, refundReference: input.refundReference || null, sessionId: drawer, items: goods.map((line) => ({ name: line.source.name, quantity: line.quantity })) } });
      return { number, total: refund.total };
    });
    return json({ ok: true, ...done }, { status: 201 });
  } catch (error) {
    if (error instanceof Refused) return json({ error: error.message }, { status: 409 });
    const recordedNow = isDuplicateKey(error) ? await already() : null;
    if (recordedNow) return recordedNow;
    console.error("A return could not be recorded", { orderId: id, error });
    return json({ error: "The return could not be recorded. Nothing was changed; try again." }, { status: 500 });
  }
}

/** Everything besides ordinary sales that moved a session's figures: returns it paid, and past sales whose cash it took. */
export async function sessionExtras(db: Database | Transaction, sessionId: number) {
  const [returned, items, past] = await Promise.all([
    db.select({ method: saleReturns.refundMethod, total: saleReturns.totalAmount }).from(saleReturns).where(eq(saleReturns.sessionId, sessionId)),
    db.select({ amount: saleReturnItems.amount, quantity: saleReturnItems.quantity, unitCost: saleReturnItems.unitCost, restocked: saleReturnItems.restocked }).from(saleReturnItems).innerJoin(saleReturns, eq(saleReturns.id, saleReturnItems.returnId)).where(eq(saleReturns.sessionId, sessionId)),
    db.select({ cash: posBackdatedSales.cashAmount }).from(posBackdatedSales).where(eq(posBackdatedSales.cashSessionId, sessionId)),
  ]);
  return {
    returns: cents(returned.reduce((sum, row) => sum + Number(row.total), 0)),
    cashReturns: cents(returned.filter((row) => row.method === "CASH").reduce((sum, row) => sum + Number(row.total), 0)),
    returnedProfit: cents(items.reduce((sum, row) => sum + (row.unitCost === null ? 0 : Number(row.amount) - (row.restocked ? Number(row.unitCost) * row.quantity : 0)), 0)),
    pastCash: cents(past.reduce((sum, row) => sum + Number(row.cash), 0)),
  };
}

/** Order lines less what came back, for figures that are worked out line by line. */
export async function withoutReturned<T extends { orderId: number; itemId: number; quantity: number; lineTotal: string; total: string }>(list: T[]): Promise<T[]> {
  if (!list.length) return list;
  const [goods, totals] = await Promise.all([
    rows<{ id: number; quantity: string; amount: string }>("select order_item_id id, sum(quantity) quantity, sum(amount) amount from sale_return_items group by order_item_id"),
    rows<{ id: number; total: string }>("select order_id id, sum(total_amount) total from sale_returns group by order_id"),
  ]);
  if (!totals.length) return list;
  const items = new Map(goods.map((row) => [row.id, row]));
  const sales = new Map(totals.map((row) => [row.id, Number(row.total)]));
  return list.map((row) => {
    const back = items.get(row.itemId);
    const total = sales.get(row.orderId);
    return total === undefined ? row : { ...row, total: (Number(row.total) - total).toFixed(2), ...(back ? { quantity: row.quantity - Number(back.quantity), lineTotal: (Number(row.lineTotal) - Number(back.amount)).toFixed(2) } : {}) };
  });
}
