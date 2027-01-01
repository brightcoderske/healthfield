import assert from "node:assert/strict";
import test from "node:test";
import { cashChange, expectedSessionCash, saleTotal, sessionCashDifference, splitPaymentBalances, stockReceivedAt, tillSessionName } from "./pos.ts";

test("a sale discount cannot make a negative total", () => {
  assert.equal(saleTotal(1_000, 125), 875);
  assert.equal(saleTotal(1_000, 2_000), 0);
});

test("cash change is only available after enough cash is tendered", () => {
  assert.equal(cashChange(875, 1_000), 125);
  assert.equal(cashChange(875, 800), null);
});

test("split payments must equal the total to the cent", () => {
  assert.equal(splitPaymentBalances(1_850, [{ amount: 850 }, { amount: 1_000 }]), true);
  assert.equal(splitPaymentBalances(1_850, [{ amount: 850 }, { amount: 999 }]), false);
});

test("closing cash uses counted opening cash, cash sales and cash expenses", () => {
  const expected = expectedSessionCash({ openingCash: 4_000, cashSales: 12_500, cashExpenses: 750 });
  assert.equal(expected, 15_750);
  assert.equal(sessionCashDifference(15_700, expected), -50);
  assert.equal(sessionCashDifference(15_800, expected), 50);
});

test("a till session is named after the cashier, the Kenyan day and a code", () => {
  const late = new Date("2026-12-31T22:30:00Z");
  assert.equal(tillSessionName("Amina", late, "7f3a-91bc"), "POS-AMINA-20270101-7F3A9");
  assert.equal(tillSessionName("Zoë Anne", late, "abcdef"), "POS-ZOEANNE-20270101-ABCDE");
  assert.equal(tillSessionName("李", late, "abcdef"), "POS-CASHIER-20270101-ABCDE");
  assert.ok(tillSessionName("x".repeat(100), late, "abcdef").length <= 50);
});

test("stock can be received for an earlier day, never for a later one", () => {
  const now = new Date("2026-12-31T22:30:00Z");
  assert.equal(stockReceivedAt(undefined, now), now);
  assert.equal(stockReceivedAt("2027-01-01", now), now);
  assert.equal(stockReceivedAt("2026-12-31", now)?.toISOString(), "2026-12-31T09:00:00.000Z");
  for (const day of ["2027-01-02", "2026-02-30", "2020-01-01", "soon"]) assert.equal(stockReceivedAt(day, now), null, day);
});
