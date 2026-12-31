import assert from "node:assert/strict";
import test from "node:test";
import { everythingLeft, refundAmounts, returnProblem, type ReturnableSale } from "./sale-returns.ts";

const sale = (change: Partial<ReturnableSale> = {}): ReturnableSale => ({
  total: 1360, vat: 160, deliveryFee: 200, returnedTotal: 0, returnedVat: 0, returnedDelivery: 0,
  lines: [{ id: 1, quantity: 3, lineTotal: 100, returnedQuantity: 0, returnedAmount: 0 }, { id: 2, quantity: 1, lineTotal: 900, returnedQuantity: 0, returnedAmount: 0 }], ...change,
});

test("a part return gives back what was paid for it and its VAT, not the delivery", () => {
  assert.deepEqual(refundAmounts(sale(), [{ id: 2, quantity: 1 }], false), { lines: [{ id: 2, quantity: 1, amount: 900 }], goods: 900, vat: 144, delivery: 0, total: 1044 });
});

test("undoing a sale gives back everything that was paid", () => {
  assert.equal(refundAmounts(sale(), everythingLeft(sale()), true).total, 1360);
});

test("returning one by one adds up to exactly the price paid", () => {
  const current = sale(); let goods = 0; let vat = 0;
  for (let step = 0; step < 3; step += 1) {
    const given = refundAmounts(current, [{ id: 1, quantity: 1 }], false);
    goods += given.goods; vat += given.vat;
    current.lines[0].returnedQuantity += 1; current.lines[0].returnedAmount += given.goods;
    current.returnedVat += given.vat; current.returnedTotal += given.total;
  }
  assert.equal(Math.round(goods * 100) / 100, 100);
  const rest = refundAmounts(current, everythingLeft(current), true);
  assert.equal(Math.round((vat + rest.vat) * 100) / 100, 160);
  assert.equal(Math.round((current.returnedTotal + rest.total) * 100) / 100, 1360);
});

test("more than was bought, nothing, or another sale's product is refused", () => {
  assert.equal(returnProblem(sale(), [{ id: 1, quantity: 3 }]), null);
  assert.match(returnProblem(sale(), [{ id: 1, quantity: 4 }])!, /Only 3/);
  assert.match(returnProblem(sale(), [])!, /Choose/);
  assert.match(returnProblem(sale(), [{ id: 9, quantity: 1 }])!, /not part/);
  assert.match(returnProblem(sale(), [{ id: 1, quantity: 1 }, { id: 1, quantity: 1 }])!, /twice/);
  const done = sale(); done.lines[1].returnedQuantity = 1;
  assert.match(returnProblem(done, [{ id: 2, quantity: 1 }])!, /Only 0/);
});
