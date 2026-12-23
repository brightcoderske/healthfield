import assert from "node:assert/strict";
import test from "node:test";
import { isPlaceholderEmail, localKenyanPhone, phoneVariants, placeholderEmail, realEmail, splitFullName } from "./customer-contacts.ts";

test("a stand-in address is recognised and never treated as a real one", () => {
  const email = placeholderEmail("8f0c2b1e-77aa-4d1b-9c3e-0d9b1f2a3c4d");
  assert.match(email, /^customer-[a-z0-9]{1,24}@no-email\.invalid$/);
  assert.equal(isPlaceholderEmail(email), true);
  assert.equal(isPlaceholderEmail(email.toUpperCase()), true);
  assert.equal(realEmail(email), null);
  assert.equal(realEmail(" jane@example.com "), "jane@example.com");
  assert.equal(realEmail(null), null);
  assert.equal(isPlaceholderEmail("jane@example.com"), false);
});

test("a full name splits into first and last names", () => {
  assert.deepEqual(splitFullName("  Jane   Wanjiru Kamau "), { firstName: "Jane", lastName: "Wanjiru Kamau" });
  assert.deepEqual(splitFullName("Otieno"), { firstName: "Otieno", lastName: "" });
});

test("Kenyan mobile numbers are read in every common form", () => {
  for (const input of ["0712345678", "0712 345 678", "+254712345678", "254 712 345 678", "712345678", "0112-345-678"]) {
    assert.match(localKenyanPhone(input) ?? "", /^0[17]\d{8}$/, input);
  }
  assert.equal(localKenyanPhone("+254 712 345 678"), "0712345678");
  for (const input of ["", "12345", "0812345678", "071234567", "07123456789"]) assert.equal(localKenyanPhone(input), null, input);
});

test("a number is matched however it was stored", () => {
  assert.deepEqual(phoneVariants("0712345678").slice(0, 3), ["0712345678", "254712345678", "+254712345678"]);
  assert.ok(phoneVariants("0712345678").includes("0712 345 678"));
});

test("sign-up takes over an entry the pharmacy added, and nothing else", async () => {
  const { signUpPlan } = await import("./customer-contacts.ts");
  const added = (id: number, extra: Partial<Parameters<typeof signUpPlan>[0] & object> = {}) => ({ id, role: "CUSTOMER", lastLoginAt: null, emailVerifiedAt: null, termsAcceptedAt: null, hasOrders: false, ...extra });
  const registered = (id: number) => added(id, { termsAcceptedAt: new Date(), emailVerifiedAt: new Date() });
  assert.deepEqual(signUpPlan(null, []), { kind: "create" });
  // Added with the same email: taken over, even with orders (signing in still needs the email verified).
  assert.deepEqual(signUpPlan(added(5, { hasOrders: true }), []), { kind: "claim", id: 5, removeIds: [] });
  // Added with the same phone and no orders: taken over, whatever email the pharmacy typed.
  assert.deepEqual(signUpPlan(null, [added(6)]), { kind: "claim", id: 6, removeIds: [] });
  // Same phone but orders on it: the number alone does not hand them over.
  assert.deepEqual(signUpPlan(null, [added(6, { hasOrders: true })]), { kind: "conflict", field: "phone" });
  // Added twice (once by email, once by phone): one account, the spare entry folded in.
  assert.deepEqual(signUpPlan(added(5), [added(6)]), { kind: "claim", id: 5, removeIds: [6] });
  assert.deepEqual(signUpPlan(added(5), [added(5)]), { kind: "claim", id: 5, removeIds: [] });
  // Real accounts are never taken over.
  assert.deepEqual(signUpPlan(registered(7), []), { kind: "conflict", field: "email" });
  assert.deepEqual(signUpPlan(null, [registered(7)]), { kind: "conflict", field: "phone" });
  assert.deepEqual(signUpPlan(added(5), [registered(7)]), { kind: "conflict", field: "phone" });
  assert.deepEqual(signUpPlan(null, [added(8, { role: "STAFF" })]), { kind: "conflict", field: "phone" });
  // Someone who registered online but never verified their email is a real account, not a pharmacy entry.
  assert.deepEqual(signUpPlan(added(9, { termsAcceptedAt: new Date() }), []), { kind: "conflict", field: "email" });
  // The production database: "no date" read back as an invalid Date or a zero-date string, and a last
  // sign-in date the database filled in by itself. Still an unused pharmacy entry.
  const zero = new Date("0000-00-00 00:00:00");
  assert.deepEqual(signUpPlan(null, [added(10, { termsAcceptedAt: zero, emailVerifiedAt: "0000-00-00 00:00:00", lastLoginAt: new Date() })]), { kind: "claim", id: 10, removeIds: [] });
});

test("a stored date is a real date, not an empty or zero one", async () => {
  const { hasStoredDate } = await import("./customer-contacts.ts");
  for (const value of [null, undefined, "", new Date("0000-00-00 00:00:00"), new Date(Number.NaN), "0000-00-00 00:00:00", new Date(0)]) assert.equal(hasStoredDate(value), false, String(value));
  for (const value of [new Date(), "2026-12-23 10:00:00"]) assert.equal(hasStoredDate(value), true, String(value));
});
