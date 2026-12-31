/**
 * The rules of selling without internet, shared by the till (browser), the API and the tests.
 *
 * A sale made offline has already happened: the goods and the money have changed hands. So the server
 * records it as it was made and reports anything unusual, instead of refusing it. The one thing it must
 * never do is record it twice, which is what the ID made on the device is for.
 */
import { vatOnNet } from "./vat.ts";
import { cashChange, saleTotal, splitPaymentBalances } from "./pos.ts";

const cents = (value: number) => Math.round(value * 100) / 100;

export type OfflineSaleItem = {
  productId: number;
  name: string;
  packSize?: string | null;
  quantity: number;
  /** What the customer was charged for one. */
  unitPrice: number;
  /** The shelf price this till knew when it sold. */
  shelfPrice: number;
  prescriptionRequired?: boolean;
};

export type OfflinePayment = { method: "CASH" | "MANUAL_MPESA"; amount: number; cashReceived?: number; code?: string };

export type OfflineDelivery = { fee: number; address: string; area?: string; latitude?: number; longitude?: number };

export type OfflineSale = {
  /** Made on the device; the server records one sale per ID, ever. */
  id: string;
  sessionId: number;
  cashierId: number;
  soldAt: string;
  /** Printed on the customer's receipt until the server gives the sale its order number. */
  receiptNumber: string;
  heldSaleId?: number;
  customerName?: string;
  phone?: string;
  email?: string;
  discountAmount: number;
  vatRate: number;
  prescriptionSeen: boolean;
  items: OfflineSaleItem[];
  delivery?: OfflineDelivery;
  payments: OfflinePayment[];
  total: number;
};

export function offlineTotals(sale: Pick<OfflineSale, "items" | "discountAmount" | "vatRate" | "delivery">) {
  const subtotal = cents(sale.items.reduce((sum, item) => sum + cents(item.unitPrice * item.quantity), 0));
  const net = saleTotal(subtotal, sale.discountAmount);
  const vat = sale.vatRate > 0 ? vatOnNet(net, sale.vatRate) ?? 0 : 0;
  const deliveryFee = sale.delivery ? cents(sale.delivery.fee) : 0;
  return { subtotal, net, vat, deliveryFee, total: cents(net + vat + deliveryFee) };
}

/** Why a sale does not add up, or null when it does. Checked on the till before saving and again by the server. */
export function offlineSaleProblem(sale: OfflineSale): string | null {
  if (!sale.items.length) return "Add at least one product.";
  if (new Set(sale.items.map((item) => item.productId)).size !== sale.items.length) return "The same product is in the sale twice.";
  const totals = offlineTotals(sale);
  if (sale.discountAmount > totals.subtotal) return "The discount cannot be higher than the sale subtotal.";
  if (totals.net <= 0) return "A completed sale must have a positive total.";
  if (Math.abs(totals.total - sale.total) > 0.004) return "The total does not match the products, discount, VAT and delivery.";
  if (sale.payments.length > 1 && new Set(sale.payments.map((part) => part.method)).size !== sale.payments.length) return "Use each payment method only once in a split sale.";
  if (!splitPaymentBalances(sale.total, sale.payments)) return "The payment amounts do not add up to the total.";
  for (const part of sale.payments) {
    if (part.method === "CASH" && cashChange(part.amount, part.cashReceived ?? part.amount) === null) return "Cash received is less than the cash amount due.";
    if (part.method === "MANUAL_MPESA" && mpesaCode(part.code || "") !== part.code) return "Enter the 10-character M-PESA code from the customer's message.";
  }
  if (sale.items.some((item) => item.prescriptionRequired) && !sale.prescriptionSeen) return "Confirm that you have seen the prescription.";
  return null;
}

/** The M-PESA code in what the cashier typed: the code itself, or the whole message. Null when there is none. */
export function mpesaCode(text: string): string | null {
  const words = text.toUpperCase().match(/\b[A-Z0-9]{10}\b/g) || [];
  return words.find((word) => /[A-Z]/.test(word) && /\d/.test(word)) ?? null;
}

/** Short enough to read out, and unlike an official receipt number: OFF-JUJA-1231-A3F9C. */
export function offlineReceiptNumber(tillCode: string, id: string, soldAt: Date) {
  const till = tillCode.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 10) || "TILL";
  const day = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Nairobi", month: "2-digit", day: "2-digit" }).formatToParts(soldAt);
  const part = (type: string) => day.find((entry) => entry.type === type)?.value ?? "00";
  return `OFF-${till}-${part("month")}${part("day")}-${id.replaceAll("-", "").slice(0, 6).toUpperCase()}`;
}

/** The time to record. A till with a wrong clock must not put a sale in the future or before its session. */
export function offlineSaleTime(soldAt: string, sessionOpenedAt: number, now: number) {
  const time = new Date(soldAt).getTime();
  if (!Number.isFinite(time) || time > now) return new Date(now);
  return new Date(Math.min(now, Math.max(time, sessionOpenedAt)));
}

/**
 * Stock after goods that have already left the shop. The count never goes below zero: if more were sold
 * than the system knew of, the count was wrong, and the missing number is reported so someone recounts.
 */
export function stockAfterOfflineSale(available: number, reserved: number, quantity: number) {
  return { available: Math.max(0, available - quantity), short: Math.max(0, quantity - Math.max(0, available - reserved)) };
}

export type SendOutcome = "SENT" | "RETRY" | "SIGN_IN" | "NOT_ALLOWED" | "REFUSED";

/** How often the server may fail on one sale before it is put aside so that the sales behind it can go. */
export const MAX_SERVER_FAILURES = 5;

/**
 * What an answer to a sent sale means. `status` is 0 when no answer came. Only a clear "no" from our own
 * API (JSON) refuses a sale: an error page from the host, a login page of a Wi-Fi network or a restart is
 * "try again", because the sale may even have been recorded.
 */
export function sendOutcome(status: number, isJson: boolean, failuresBefore: number): SendOutcome {
  if (!status || !isJson || [408, 425, 429, 502, 503, 504].includes(status)) return "RETRY";
  if (status >= 200 && status < 300) return "SENT";
  if (status === 401) return "SIGN_IN";
  if (status === 403) return "NOT_ALLOWED";
  if (status >= 500) return failuresBefore + 1 >= MAX_SERVER_FAILURES ? "REFUSED" : "RETRY";
  return "REFUSED";
}

export type StoredSaleStatus = "WAITING" | "REFUSED" | "SENT";
export type StoredSale = {
  id: string;
  seq: number;
  status: StoredSaleStatus;
  sale: OfflineSale;
  branchId: number;
  cashierName: string;
  failures: number;
  error?: string;
  /** An M-PESA attempt for this same sale whose answer never arrived; it is cancelled once this one is recorded. */
  replaces?: string;
  /** When the server had it, by the server's clock, like the time of the stock figures it is compared with. */
  sentAt?: number;
  orderId?: number;
  orderNumber?: string;
  /** False while an M-PESA code typed by hand has not been confirmed by Safaricom or the office. */
  paid?: boolean;
  notes?: string[];
};

/** Oldest first, only this cashier's own; an administrator may also send for someone else, when asked to. */
export function salesToSend(stored: StoredSale[], userId: number, includeOthers = false) {
  return stored.filter((entry) => entry.status === "WAITING" && (includeOthers || entry.sale.cashierId === userId)).sort((a, b) => a.seq - b.seq);
}

/** Units sold on this device that the saved stock figures do not include yet. */
export function unitsNotInStock(stored: StoredSale[], branchId: number, stockReadAt: number) {
  const units = new Map<number, number>();
  for (const entry of stored) {
    if (entry.branchId !== branchId || (entry.status === "SENT" && (entry.sentAt ?? 0) < stockReadAt)) continue;
    for (const item of entry.sale.items) units.set(item.productId, (units.get(item.productId) || 0) + item.quantity);
  }
  return units;
}

/** What is kept after the server has the sale: enough to find it again, nothing about the customer. */
export function withoutCustomer(sale: OfflineSale): OfflineSale {
  return {
    id: sale.id, sessionId: sale.sessionId, cashierId: sale.cashierId, soldAt: sale.soldAt, receiptNumber: sale.receiptNumber,
    discountAmount: sale.discountAmount, vatRate: sale.vatRate, prescriptionSeen: sale.prescriptionSeen, items: sale.items, total: sale.total,
    payments: sale.payments, ...(sale.delivery ? { delivery: { fee: sale.delivery.fee, address: "" } } : {}),
  };
}

const DAY = 24 * 60 * 60_000;
/** Sent sales are listed for a week, or for a month while their M-PESA code is still unconfirmed. */
export function mayForget(entry: StoredSale, now: number) {
  return entry.status === "SENT" && now - (entry.sentAt ?? 0) > (entry.paid === false ? 30 : 7) * DAY;
}
