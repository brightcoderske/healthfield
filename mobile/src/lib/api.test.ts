import assert from "node:assert/strict";
import test from "node:test";
import { api, ApiError } from "./api.ts";

const answers = (...list: Array<() => Response>) => {
  let calls = 0;
  globalThis.fetch = (async () => list[Math.min(calls++, list.length - 1)]()) as typeof fetch;
  return () => calls;
};
const offline = () => { throw new TypeError("Network request failed"); };

test("a dropped connection is retried once when reading", async () => {
  const calls = answers(offline, () => Response.json({ ok: true }));
  assert.deepEqual(await api("home"), { ok: true });
  assert.equal(calls(), 2);
});
test("sending is never repeated", async () => {
  const calls = answers(offline);
  await assert.rejects(api("auth/login", { method: "POST", body: {} }), (error: ApiError) => error.status === 0 && /connection/i.test(error.message));
  assert.equal(calls(), 1);
});
test("a web page instead of data becomes a readable error", async () => {
  answers(() => new Response("<html>One moment, please...</html>", { status: 200 }));
  await assert.rejects(api("home"), (error: ApiError) => error instanceof ApiError && error.status === 502);
});
test("the server's own message is kept", async () => {
  const calls = answers(() => Response.json({ error: "Incorrect email or password." }, { status: 401 }));
  await assert.rejects(api("account"), (error: ApiError) => error.status === 401 && error.message === "Incorrect email or password.");
  assert.equal(calls(), 1);
});
