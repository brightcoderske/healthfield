import assert from "node:assert/strict";
import test from "node:test";
import { cartSignature, ksh, onePerGroup, plainText, readCart, sellingPrice, shortDate, smallImage, vatOn } from "./format.ts";

test("money never shows NaN", () => {
  assert.equal(ksh("1234567.50"), "KES 1,234,567.50");
  assert.equal(ksh(50), "KES 50");
  for (const bad of [null, undefined, "abc", NaN]) assert.equal(ksh(bad), "KES 0");
  assert.equal(sellingPrice({ price: "100.00", discountPrice: "80.00" }), 80);
  assert.equal(sellingPrice({ price: 100, discountPrice: null }), 100);
  assert.equal(sellingPrice({ price: 100, discountPrice: 120 }), 100);
});
test("a damaged basket is ignored, a good one is kept", () => {
  for (const bad of [null, "", "{", "[]", "null", "7", '{"a":1,"2":"x","3":-1,"0":4}']) assert.deepEqual(readCart(bad), {});
  assert.deepEqual(readCart('{"5":2,"6":500}'), { 5: 2, 6: 99 });
});
test("descriptions, dates, pictures and variants", () => {
  assert.equal(plainText("<p>One &amp; two</p><ul><li>A</li><li>B</li></ul>"), "One & two\n\n• A\n• B");
  assert.equal(plainText(null), "");
  assert.equal(shortDate("nonsense"), "");
  assert.equal(smallImage("https://x/uploads/products/ab-1.jpg"), "https://x/uploads/products/ab-1-400.webp");
  assert.equal(smallImage("https://other/pic.jpg"), "https://other/pic.jpg");
  assert.deepEqual(onePerGroup([{ id: 1 }, { id: 2, variantOf: 1 }, { id: 3, variantOf: null }]).map((p) => p.id), [1, 3]);
});
test("tax and the basket's signature", () => {
  assert.equal(vatOn(1200, { enabled: true, rate: 16 }), 192);
  assert.equal(vatOn(99.99, { enabled: true, rate: "16.00" }), 16);
  assert.equal(vatOn(1200, { enabled: false, rate: 16 }), 0);
  assert.equal(vatOn(1200, undefined), 0);
  assert.equal(cartSignature({ 5: 1, 40: 2 }), cartSignature({ 40: 2, 5: 1 }));
  assert.notEqual(cartSignature({ 5: 1 }), cartSignature({ 5: 2 }));
});
