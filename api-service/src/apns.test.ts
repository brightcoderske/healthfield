import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { createServer, type IncomingHttpHeaders } from "node:http2";
import type { AddressInfo } from "node:net";
import test, { after } from "node:test";
import { jwtVerify } from "jose";
import { apnsConfiguration, appleEndpoint, appleOutcome, closeAppleConnections, isAppleEndpoint, sendToApple } from "./apns.ts";
import { isPushEndpoint } from "../../lib/push-messages.ts";

const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const env = { APPLE_TEAM_ID: "TEAM123456", APNS_KEY_ID: "KEY1234567", APNS_PRIVATE_KEY: pem };
const token = "ab".repeat(32);
const note = { title: "Order confirmed", body: "HF-1 has been confirmed.", path: "/account/orders/7", tag: "/account/orders/7" };

after(closeAppleConnections);

test("stays off until every Apple setting is there", () => {
  assert.equal(apnsConfiguration({}), null);
  for (const name of Object.keys(env)) assert.equal(apnsConfiguration({ ...env, [name]: "" }), null);
  assert.equal(apnsConfiguration(env)?.topic, "ke.co.healthfieldpharmacy.app");
});

test("reads the key as one line or as base64", () => {
  assert.equal(apnsConfiguration({ ...env, APNS_PRIVATE_KEY: pem.trim().replace(/\n/g, "\\n") })?.privateKey, pem.trim());
  assert.equal(apnsConfiguration({ ...env, APNS_PRIVATE_KEY: Buffer.from(pem).toString("base64") })?.privateKey, pem);
});

test("an iPhone's address is told apart from a browser's", () => {
  assert.ok(isAppleEndpoint(appleEndpoint(token, false)));
  assert.ok(isAppleEndpoint(appleEndpoint(token, true)));
  assert.ok(!isPushEndpoint(appleEndpoint(token, false)));
  assert.ok(!isPushEndpoint(appleEndpoint(token, true)));
  assert.ok(isPushEndpoint("https://web.push.apple.com/abc"));
  assert.ok(!isAppleEndpoint("https://web.push.apple.com/abc"));
  assert.ok(!isAppleEndpoint(`https://api.push.apple.com.evil.example/3/device/${token}`));
});

test("only a phone that is really gone is forgotten", () => {
  assert.equal(appleOutcome(410, "Unregistered"), "gone");
  assert.equal(appleOutcome(400, "BadDeviceToken"), "gone");
  for (const [status, reason] of [[403, "InvalidProviderToken"], [400, "DeviceTokenNotForTopic"], [429, "TooManyRequests"], [503, "Shutdown"]] as const) {
    assert.deepEqual(appleOutcome(status, reason), { result: "retry", reason: `Apple answered ${status} ${reason}` });
  }
});

test("sends what Apple expects over HTTP/2, on one connection", async () => {
  const seen: Array<{ headers: IncomingHttpHeaders; body: string }> = [];
  let answer: [number, string] = [200, ""], connections = 0;
  const server = createServer();
  server.on("session", () => { connections += 1; });
  server.on("stream", (stream, headers) => {
    let body = "";
    stream.setEncoding("utf8");
    stream.on("data", (chunk) => { body += chunk; });
    stream.on("end", () => { seen.push({ headers, body }); stream.respond({ ":status": answer[0] }); stream.end(answer[1]); });
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const settings = apnsConfiguration(env)!;
  try {
    assert.deepEqual(await sendToApple(settings, appleEndpoint(token, false), note, origin), { result: "delivered" });
    const [{ headers, body }] = seen;
    assert.equal(headers[":path"], `/3/device/${token}`);
    assert.equal(headers["apns-topic"], "ke.co.healthfieldpharmacy.app");
    assert.equal(headers["apns-push-type"], "alert");
    assert.equal(headers["apns-collapse-id"], note.tag);
    assert.deepEqual(JSON.parse(body), { aps: { alert: { title: note.title, body: note.body }, sound: "default", "thread-id": note.tag }, path: note.path });
    const { payload, protectedHeader } = await jwtVerify(String(headers.authorization).replace("bearer ", ""), publicKey);
    assert.equal(payload.iss, "TEAM123456");
    assert.deepEqual(protectedHeader, { alg: "ES256", kid: "KEY1234567" });

    answer = [410, JSON.stringify({ reason: "Unregistered" })];
    assert.equal(await sendToApple(settings, appleEndpoint(token, false), note, origin), "gone");
    assert.equal(seen[1].headers.authorization, headers.authorization);
    assert.equal(connections, 1);
  } finally {
    closeAppleConnections();
    await new Promise((closed) => server.close(closed));
  }
});

test("an unreachable or badly set up service is tried again, never thrown", async () => {
  const settings = apnsConfiguration(env)!;
  const unreachable = await sendToApple(settings, appleEndpoint(token, false), note, "http://127.0.0.1:9");
  assert.ok(unreachable !== "gone" && unreachable.result === "retry");
  const badKey = await sendToApple({ ...settings, privateKey: "nonsense" }, appleEndpoint(token, false), note, "http://127.0.0.1:9");
  assert.ok(badKey !== "gone" && badKey.result === "retry");
});
