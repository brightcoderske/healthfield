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
