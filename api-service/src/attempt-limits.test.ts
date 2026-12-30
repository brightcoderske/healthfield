import assert from "node:assert/strict";
import test from "node:test";
import { emailLimited, EMAILS_SENT, LOGIN_ATTEMPTS, loginLimited, orderLimited, ORDERS_PLACED, rememberLogin } from "./attempt-limits.ts";
import { MemoryBackend, SharedCache } from "./cache.ts";

const cache = () => new SharedCache(new MemoryBackend());

test("changing address does not give more password guesses", async () => {
  const limits = cache();
  for (let i = 0; i < LOGIN_ATTEMPTS; i += 1) assert.equal(await loginLimited(limits, "a@b.co", `1.1.1.${i}`), false);
  assert.equal(await loginLimited(limits, "a@b.co", "9.9.9.9"), true);
  assert.equal(await loginLimited(limits, "other@b.co", "9.9.9.9"), false);
});

for (const [name, make] of [["with", cache], ["without", () => new SharedCache(null)]] as const) test(`a stranger's guessing does not lock out someone at their usual address, ${name} Redis`, async () => {
  const limits = make();
  await rememberLogin(limits, "a@b.co", "5.5.5.5");
  for (let i = 0; i < LOGIN_ATTEMPTS + 5; i += 1) await loginLimited(limits, "a@b.co", `1.1.1.${i}`);
  assert.equal(await loginLimited(limits, "a@b.co", "5.5.5.5"), false);
  for (let i = 0; i < LOGIN_ATTEMPTS; i += 1) await loginLimited(limits, "a@b.co", "5.5.5.5");
  assert.equal(await loginLimited(limits, "a@b.co", "5.5.5.5"), true);
});

test("emails and orders are capped, and one number typed two ways is one number", async () => {
  const limits = cache();
  for (let i = 0; i < EMAILS_SENT; i += 1) assert.equal(await emailLimited(limits, "forgot-password", "a@b.co"), false);
  assert.equal(await emailLimited(limits, "forgot-password", "a@b.co"), true);
  for (let i = 0; i < ORDERS_PLACED; i += 1) assert.equal(await orderLimited(limits, i % 2 ? "0700 000 001" : "+254700000001"), false);
  assert.equal(await orderLimited(limits, "254700000001"), true);
});
