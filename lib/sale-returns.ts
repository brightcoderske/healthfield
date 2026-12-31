/**
 * What is given back when goods are returned or a sale is undone. Shared by the screen, the API and the
 * tests, so the amount the cashier sees is the amount that is recorded.
 *
 * A line gives back what the customer really paid for it (after discount), with its share of the VAT.
 * Whatever is returned last takes the remaining cents, so a sale returned bit by bit gives back exactly
 * what was paid and never a shilling more.
 */
const cents = (value: number) => Math.round(value * 100) / 100;

export type ReturnableLine = { id: number; quantity: number; lineTotal: number; returnedQuantity: number; returnedAmount: number };
export type ReturnableSale = { total: number; vat: number; deliveryFee: number; returnedTotal: number; returnedVat: number; returnedDelivery: number; lines: ReturnableLine[] };
export type ReturnPick = { id: number; quantity: number };
export type RefundAmounts = { lines: Array<{ id: number; quantity: number; amount: number }>; goods: number; vat: number; delivery: number; total: number };

export const remainingQuantity = (line: ReturnableLine) => Math.max(0, line.quantity - line.returnedQuantity);
export const everythingLeft = (sale: ReturnableSale): ReturnPick[] => sale.lines.filter((line) => remainingQuantity(line) > 0).map((line) => ({ id: line.id, quantity: remainingQuantity(line) }));

/** Why these goods cannot be taken back, or null. */
export function returnProblem(sale: ReturnableSale, picks: ReturnPick[]): string | null {
  if (!picks.length) return "Choose what is being returned.";
  if (new Set(picks.map((pick) => pick.id)).size !== picks.length) return "The same product is listed twice.";
  for (const pick of picks) {
    const line = sale.lines.find((entry) => entry.id === pick.id);
    if (!line) return "One of these products is not part of this sale.";
    if (!Number.isInteger(pick.quantity) || pick.quantity < 1) return "Enter how many are being returned.";
    if (pick.quantity > remainingQuantity(line)) return `Only ${remainingQuantity(line)} can still be returned.`;
  }
  return null;
}

/** `withDelivery` is for undoing a whole sale: a delivery that was made is not given back on a return. */
export function refundAmounts(sale: ReturnableSale, picks: ReturnPick[], withDelivery: boolean): RefundAmounts {
  const lines = picks.map((pick) => {
    const line = sale.lines.find((entry) => entry.id === pick.id)!;
    const left = cents(line.lineTotal - line.returnedAmount);
    return { ...pick, amount: pick.quantity >= remainingQuantity(line) ? left : Math.min(left, cents(line.lineTotal * pick.quantity / line.quantity)) };
  });
  const goods = cents(lines.reduce((sum, line) => sum + line.amount, 0));
  const allGoods = sale.lines.reduce((sum, line) => sum + line.lineTotal, 0);
  const last = sale.lines.every((line) => remainingQuantity(line) === (picks.find((pick) => pick.id === line.id)?.quantity ?? 0));
  const vatLeft = cents(sale.vat - sale.returnedVat);
  const vat = last ? vatLeft : allGoods > 0 ? Math.min(vatLeft, cents(sale.vat * goods / allGoods)) : 0;
  const delivery = withDelivery ? cents(sale.deliveryFee - sale.returnedDelivery) : 0;
  const total = Math.max(0, Math.min(cents(goods + vat + delivery), cents(sale.total - sale.returnedTotal)));
  return { lines, goods, vat, delivery, total };
}
