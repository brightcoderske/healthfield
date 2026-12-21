import assert from "node:assert/strict";
import test from "node:test";
import { campaignContacts, realName, salesContacts, tidyPayerName } from "./sales-contacts.ts";

test("one row per number, however it was written, with the latest typed name", () => {
  const list = salesContacts([
    { orderId: 1, at: "2026-11-01T08:00:00Z", phone: "0712 345 678", name: "Jane", email: null },
    { orderId: 2, at: "2026-12-20T08:00:00Z", phone: "254712345678", name: "Jane Wanjiru", email: "JANE@example.com" },
    { orderId: 2, at: "2026-12-20T08:00:00Z", phone: "+254712345678", name: "Jane Wanjiru", email: null },
    { orderId: 3, at: "2026-12-01T08:00:00Z", phone: "0712345678", name: "Walk-in customer", email: null },
  ]);
  assert.equal(list.length, 1);
  assert.deepEqual(list[0], { phone: "0712345678", name: "Jane Wanjiru", nameFrom: "sale", email: "jane@example.com", orders: 3, lastOrderAt: "2026-12-20T08:00:00.000Z", lastOrderId: 2 });
});

test("sales with no number, or a number that is not a Kenyan mobile, add nobody", () => {
  const list = salesContacts([
    { orderId: 1, at: "2026-12-01T08:00:00Z", phone: "Walk-in", name: "Walk-in customer", email: null },
    { orderId: 2, at: "2026-12-01T08:00:00Z", phone: null, name: null, email: null },
    { orderId: 3, at: "2026-12-01T08:00:00Z", phone: "a1b2c3d4e5f6", name: null, email: null },
  ]);
  assert.deepEqual(list, []);
});

test("no typed name: Safaricom's name for the payment, tidied; otherwise blank", () => {
  const [fromSafaricom] = salesContacts([{ orderId: 1, at: "2026-12-01T08:00:00Z", phone: "0722000111", name: "Walk-in customer", email: null, payerName: "JOHN O'BRIEN OTIENO" }]);
  assert.equal(fromSafaricom.name, "John O'Brien Otieno");
  assert.equal(fromSafaricom.nameFrom, "safaricom");
  const [typedWins] = salesContacts([
    { orderId: 1, at: "2026-12-01T08:00:00Z", phone: "0722000111", name: null, email: null, payerName: "JOHN OTIENO" },
    { orderId: 2, at: "2026-11-01T08:00:00Z", phone: "0722000111", name: "Johnny", email: null },
  ]);
  assert.equal(typedWins.name, "Johnny");
  const [blank] = salesContacts([{ orderId: 1, at: "2026-12-01T08:00:00Z", phone: "0722000111", name: "", email: null, payerName: "J*** O***" }]);
  assert.equal(blank.name, "");
  assert.equal(blank.nameFrom, null);
});

test("newest buyers first", () => {
  const list = salesContacts([
    { orderId: 1, at: "2026-10-01T08:00:00Z", phone: "0711000001", name: "Old", email: null },
    { orderId: 2, at: "2026-12-01T08:00:00Z", phone: "0711000002", name: "New", email: null },
  ]);
  assert.deepEqual(list.map((c) => c.name), ["New", "Old"]);
});

test("stand-in names are not names", () => {
  for (const name of ["Walk-in customer", "walk-in", "Guest", " ", "A"]) assert.equal(realName(name), "", name);
  assert.equal(realName("  Amina   Hassan "), "Amina Hassan");
  assert.equal(tidyPayerName("Mary Njeri"), "Mary Njeri");
});

test("a campaign reaches each person once, and never 'Walk-in'", () => {
  const people = campaignContacts([
    { email: "jane@example.com", phone: "0712345678", firstName: "Jane", lastName: "W", fullName: null },
    { email: null, phone: "254712345678", firstName: null, lastName: null, fullName: "Jane Wanjiru" },
    { email: "JANE@example.com", phone: null, firstName: null, lastName: null, fullName: null },
    { email: null, phone: "Walk-in", firstName: null, lastName: null, fullName: "Walk-in customer" },
    { email: "customer-abc@no-email.invalid", phone: "0799000111", firstName: "Otieno", lastName: "", fullName: null },
    { email: "pay@example.com", phone: "Walk-in", firstName: null, lastName: null, fullName: null },
  ]);
  assert.equal(people.length, 3);
  assert.deepEqual(people[0], { email: "jane@example.com", phone: "0712345678", firstName: "Jane", lastName: "W", fullName: "Jane Wanjiru" });
  assert.deepEqual(people[1], { email: null, phone: "0799000111", firstName: "Otieno", lastName: "", fullName: null });
  assert.deepEqual(people[2], { email: "pay@example.com", phone: null, firstName: null, lastName: null, fullName: null });
});
