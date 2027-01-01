/** Pure POS arithmetic shared by the cashier screen, API and regression tests. */

import { daysBetween, isDay, kenyaDay } from "./sales-report.ts";

const cents = (value: number) => Math.round(value * 100) / 100;

export function saleTotal(subtotal: number, discount: number) {
  if (!Number.isFinite(subtotal) || !Number.isFinite(discount)) return 0;
  return cents(Math.max(0, subtotal - Math.max(0, discount)));
}

export function cashChange(amountDue: number, cashReceived: number) {
  if (!Number.isFinite(amountDue) || !Number.isFinite(cashReceived)) return null;
  if (cashReceived + 0.001 < amountDue) return null;
  return cents(cashReceived - amountDue);
}

export function splitPaymentTotal(parts: Array<{ amount: number }>) {
  return cents(parts.reduce((sum, part) => sum + (Number.isFinite(part.amount) ? Math.max(0, part.amount) : 0), 0));
}

export function splitPaymentBalances(total: number, parts: Array<{ amount: number }>) {
  return Math.abs(splitPaymentTotal(parts) - cents(total)) < 0.001;
}

/** Opening cash is what is physically counted; float is displayed separately. */
/** POS-AMINA-20270101-7K2QD: whose till session it is, the Kenyan day it was opened, and a code of its own. */
export function tillSessionName(firstName: string, openedAt: Date, code: string) {
  const name = firstName.normalize("NFKD").replace(/[^a-z0-9]/gi, "").slice(0, 20).toUpperCase() || "CASHIER";
  return `POS-${name}-${kenyaDay(openedAt).replaceAll("-", "")}-${code.replace(/[^a-z0-9]/gi, "").slice(0, 5).toUpperCase()}`;
}

/**
 * When goods were received, from the day on the form. Today means now; an earlier day is kept as its noon,
 * because nobody knows the hour. Null when the day is not a real one, lies ahead, or is over two years ago.
 */
export function stockReceivedAt(day: string | null | undefined, now = new Date()) {
  const today = kenyaDay(now);
  if (!day || day === today) return now;
  if (!isDay(day) || day > today || daysBetween(day, today) > 731) return null;
  return new Date(`${day}T12:00:00+03:00`);
}

export function expectedSessionCash(input: { openingCash: number; cashSales: number; cashExpenses: number; cashReturns?: number; pastCash?: number }) {
  return cents(input.openingCash + input.cashSales + (input.pastCash ?? 0) - input.cashExpenses - (input.cashReturns ?? 0));
}

export function sessionCashDifference(actualCash: number, expectedCash: number) {
  return cents(actualCash - expectedCash);
}

export const NAIROBI_TIME_ZONE = "Africa/Nairobi";

export function nairobiDateTime(value: string | number | Date) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-KE", {
    timeZone: NAIROBI_TIME_ZONE,
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(date);
}
