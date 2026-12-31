import assert from "node:assert/strict";
import test from "node:test";
import {
  mayForget, MAX_SERVER_FAILURES, mpesaCode, offlineReceiptNumber, offlineSaleProblem, offlineSaleTime, offlineTotals,
  salesToSend, sendOutcome, stockAfterOfflineSale, unitsNotInStock, withoutCustomer, type OfflineSale, type StoredSale,
} from "./pos-offline.ts";

const ID = "3f2a91c4-1111-4222-8333-444455556666";
const sale = (change: Partial<OfflineSale> = {}): OfflineSale => ({
  id: ID, sessionId: 1, cashierId: 7, soldAt: "2026-12-31T09:00:00.000Z", receiptNumber: "OFF-T1-1231-3F2A91", discountAmount: 0, vatRate: 0, prescriptionSeen: false,
  items: [{ productId: 1, name: "Panadol", quantity: 2, unitPrice: 120, shelfPrice: 120 }], payments: [{ method: "CASH", amount: 240, cashReceived: 500 }], total: 240, ...change,
});
const stored = (change: Partial<StoredSale> = {}, made: Partial<OfflineSale> = {}): StoredSale => ({ id: ID, seq: 1, status: "WAITING", sale: sale(made), branchId: 1, cashierName: "Amina", failures: 0, ...change });

test("adds up discount, VAT and delivery as the online till does", () => {
  const made = sale({ discountAmount: 40, vatRate: 16, delivery: { fee: 100, address: "Juja" } });
  assert.deepEqual(offlineTotals(made), { subtotal: 240, net: 200, vat: 32, deliveryFee: 100, total: 332 });
});

test("accepts a good sale and names what is wrong with a bad one", () => {
  assert.equal(offlineSaleProblem(sale()), null);
  assert.match(offlineSaleProblem(sale({ items: [] }))!, /at least one product/);
  assert.match(offlineSaleProblem(sale({ total: 200 }))!, /total does not match/);
  assert.match(offlineSaleProblem(sale({ payments: [{ method: "CASH", amount: 200 }] }))!, /add up/);
  assert.match(offlineSaleProblem(sale({ payments: [{ method: "CASH", amount: 240, cashReceived: 200 }] }))!, /less than/);
  assert.match(offlineSaleProblem(sale({ discountAmount: 300 }))!, /discount/);
  assert.match(offlineSaleProblem(sale({ items: [...sale().items, ...sale().items], total: 480 }))!, /twice/);
});

test("a prescription-only medicine needs the cashier's confirmation", () => {
  const items = [{ ...sale().items[0], prescriptionRequired: true }];
  assert.match(offlineSaleProblem(sale({ items }))!, /prescription/);
  assert.equal(offlineSaleProblem(sale({ items, prescriptionSeen: true })), null);
});

test("an M-PESA part needs a real code", () => {
  assert.match(offlineSaleProblem(sale({ payments: [{ method: "MANUAL_MPESA", amount: 240, code: "HELLO" }] }))!, /10-character/);
  assert.equal(offlineSaleProblem(sale({ payments: [{ method: "MANUAL_MPESA", amount: 240, code: "TLV4K7M2QX" }] })), null);
  assert.equal(mpesaCode("tlv4k7m2qx"), "TLV4K7M2QX");
  assert.equal(mpesaCode("TLV4K7M2QX Confirmed. Ksh240.00 sent to HEALTHFIELD on 31/12/26"), "TLV4K7M2QX");
  assert.equal(mpesaCode("0712345678"), null);
  assert.equal(mpesaCode("HEALTHFIEL"), null);
});

test("the offline receipt number uses the Kenyan day", () => {
  assert.equal(offlineReceiptNumber("juja-1", ID, new Date("2026-12-30T22:30:00Z")), "OFF-JUJA1-1231-3F2A91");
  assert.equal(offlineReceiptNumber("", ID, new Date("2026-12-31T09:00:00Z")), "OFF-TILL-1231-3F2A91");
});

test("a wrong computer clock cannot date a sale in the future or before its session", () => {
  const opened = 1_000_000, now = 2_000_000;
  assert.equal(offlineSaleTime(new Date(1_500_000).toISOString(), opened, now).getTime(), 1_500_000);
  assert.equal(offlineSaleTime(new Date(9_000_000).toISOString(), opened, now).getTime(), now);
  assert.equal(offlineSaleTime(new Date(1).toISOString(), opened, now).getTime(), opened);
  assert.equal(offlineSaleTime("rubbish", opened, now).getTime(), now);
});

test("stock never goes below zero and the shortage is reported", () => {
  assert.deepEqual(stockAfterOfflineSale(5, 0, 2), { available: 3, short: 0 });
  assert.deepEqual(stockAfterOfflineSale(1, 0, 3), { available: 0, short: 2 });
  assert.deepEqual(stockAfterOfflineSale(5, 4, 2), { available: 3, short: 1 });
});

test("only a clear answer from the server settles a sale", () => {
  assert.equal(sendOutcome(201, true, 0), "SENT");
  assert.equal(sendOutcome(200, false, 0), "RETRY", "a Wi-Fi login page is not a yes");
  assert.equal(sendOutcome(0, false, 0), "RETRY");
  assert.equal(sendOutcome(503, true, 99), "RETRY");
  assert.equal(sendOutcome(500, false, 99), "RETRY");
  assert.equal(sendOutcome(401, true, 0), "SIGN_IN");
  assert.equal(sendOutcome(403, true, 0), "NOT_ALLOWED");
  assert.equal(sendOutcome(409, true, 0), "REFUSED");
  assert.equal(sendOutcome(500, true, 0), "RETRY");
  assert.equal(sendOutcome(500, true, MAX_SERVER_FAILURES - 1), "REFUSED");
});

test("sends oldest first, and another cashier's sales only when asked", () => {
  const list = [stored({ id: "c", seq: 3 }), stored({ id: "a", seq: 1 }), stored({ id: "b", seq: 2 }, { cashierId: 8 }), stored({ id: "d", seq: 0, status: "REFUSED" })];
  assert.deepEqual(salesToSend(list, 7).map((entry) => entry.id), ["a", "c"]);
  assert.deepEqual(salesToSend(list, 7, true).map((entry) => entry.id), ["a", "b", "c"]);
});

test("takes off stock only what the figures do not include yet", () => {
  const list = [stored(), stored({ status: "SENT", sentAt: 100 }), stored({ status: "SENT", sentAt: 300 }), stored({ branchId: 2 })];
  assert.equal(unitsNotInStock(list, 1, 200).get(1), 4);
});

test("nothing about the customer is kept once a sale is sent", () => {
  const kept = JSON.stringify(withoutCustomer(sale({ customerName: "Amina", phone: "0700000001", email: "a@example.test", delivery: { fee: 0, address: "House 4", latitude: -1, longitude: 37 } })));
  assert.doesNotMatch(kept, /Amina|0700000001|example|House|latitude/);
});

test("only sent sales are ever forgotten", () => {
  const day = 24 * 60 * 60_000;
  assert.equal(mayForget(stored(), 1000 * day), false);
  assert.equal(mayForget(stored({ status: "REFUSED" }), 1000 * day), false);
  assert.equal(mayForget(stored({ status: "SENT", sentAt: 0, paid: true }), 8 * day), true);
  assert.equal(mayForget(stored({ status: "SENT", sentAt: 0, paid: false }), 8 * day), false);
});
