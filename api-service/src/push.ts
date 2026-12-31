import { createHash } from "node:crypto";
import { and, desc, eq, inArray } from "drizzle-orm";
import { generateVAPIDKeys, sendNotification, WebPushError } from "web-push";
import { z } from "zod";
import { pushDevices, pushKeys } from "../../db/schema";
import { isPushEndpoint, type PushNote } from "../../lib/push-messages";
import { apnsConfiguration, appleEndpoint, appleTokenPattern, isAppleEndpoint, sendToApple } from "./apns";
import { requireSession, sessionTokenHash } from "./auth";
import { getDb } from "./db";
import type { DeliveryOutcome } from "./outbox";

/**
 * Notifications on a customer's phone, sent through the browser's own service (web push).
 * The Android app shows them as its own, because it is the website running full screen.
 * The iPhone app is reached through Apple instead (./apns); its phones are kept in the same table,
 * so signing out, deleting the account and a removed app work the same for both.
 */

const MAX_DEVICES = 10;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

let keys: { publicKey: string; privateKey: string } | null = null;

/** The pharmacy's key pair. Changing it would silence every phone, so it is made once and kept. */
async function loadKeys() {
  if (keys) return keys;
  const db = getDb();
  const read = async () => (await db.select({ publicKey: pushKeys.publicKey, privateKey: pushKeys.privateKey }).from(pushKeys).where(eq(pushKeys.id, 1)).limit(1))[0];
  let found = await read();
  if (!found) {
    // Two workers may get here together: the first row wins and both use it.
    await db.insert(pushKeys).ignore().values({ id: 1, ...generateVAPIDKeys() });
    found = await read();
  }
  keys = found;
  return found;
}

const deviceSchema = z.object({
  endpoint: z.string().max(1000).refine(isPushEndpoint),
  keys: z.object({ p256dh: z.string().regex(/^[\w-]{80,100}={0,2}$/), auth: z.string().regex(/^[\w-]{20,30}={0,2}$/) }),
});

const iphoneSchema = z.object({ apple: z.object({ token: z.string().toLowerCase().regex(appleTokenPattern), sandbox: z.boolean() }) });

/** Browsers send their subscription, the iPhone app its Apple token. Apple devices have no browser keys. */
function readDevice(input: unknown) {
  const iphone = iphoneSchema.safeParse(input);
  if (iphone.success) return apnsConfiguration() ? { endpoint: appleEndpoint(iphone.data.apple.token, iphone.data.apple.sandbox), p256dh: "", auth: "" } : null;
  const browser = deviceSchema.safeParse(input);
  return browser.success ? { endpoint: browser.data.endpoint, ...browser.data.keys } : null;
}

export async function handlePush(request: Request, route: "key" | "devices") {
  if (route === "key") {
    if (request.method !== "GET") return Response.json({ error: "Method not allowed." }, { status: 405 });
    // `apple` tells the iPhone app whether to offer notifications at all.
    return Response.json({ publicKey: (await loadKeys()).publicKey, apple: Boolean(apnsConfiguration()) });
  }
  const auth = await requireSession(request, ["CUSTOMER"]);
  if ("response" in auth) return auth.response;
  const input = await request.json().catch(() => null);
  const db = getDb();
  if (request.method === "DELETE") {
    const iphone = iphoneSchema.safeParse(input);
    const parsed = z.object({ endpoint: z.string().max(1000) }).safeParse(iphone.success ? { endpoint: appleEndpoint(iphone.data.apple.token, iphone.data.apple.sandbox) } : input);
    if (!parsed.success) return Response.json({ error: "Unknown device." }, { status: 400 });
    const [device] = await db.select({ id: pushDevices.id, userId: pushDevices.userId }).from(pushDevices).where(eq(pushDevices.endpointHash, hash(parsed.data.endpoint))).limit(1);
    if (device && device.userId === auth.session.userId) await db.delete(pushDevices).where(eq(pushDevices.id, device.id));
    return Response.json({ ok: true });
  }
  if (request.method !== "POST") return Response.json({ error: "Method not allowed." }, { status: 405 });
  const device = readDevice(input);
  if (!device) return Response.json({ error: "This device cannot receive notifications." }, { status: 400 });
  const { endpoint, p256dh, auth: deviceAuth } = device;
  // Whoever signed in last on a phone owns it, so a shared phone never shows the previous person's orders.
  const owner = { userId: auth.session.userId, sessionHash: sessionTokenHash(request.headers.get("authorization")!.slice(7)), p256dh, auth: deviceAuth };
  await db.insert(pushDevices).values({ endpointHash: hash(endpoint), endpoint, ...owner }).onDuplicateKeyUpdate({ set: owner });
  // Signed out while this was being saved: the phone must not keep showing that person's orders.
  const still = await requireSession(request, ["CUSTOMER"]);
  if ("response" in still) {
    await db.delete(pushDevices).where(and(eq(pushDevices.endpointHash, hash(endpoint)), eq(pushDevices.sessionHash, owner.sessionHash)));
    return still.response;
  }
  const devices = await db.select({ id: pushDevices.id }).from(pushDevices).where(eq(pushDevices.userId, owner.userId)).orderBy(desc(pushDevices.id));
  const extra = devices.slice(MAX_DEVICES).map((device) => device.id);
  if (extra.length) await db.delete(pushDevices).where(inArray(pushDevices.id, extra));
  return Response.json({ ok: true });
}

export type PushJob = { deviceId: number; note: PushNote };

export async function pushJobs(userId: number, note: PushNote): Promise<PushJob[]> {
  const devices = await getDb().select({ id: pushDevices.id }).from(pushDevices).where(eq(pushDevices.userId, userId));
  return devices.map((device) => ({ deviceId: device.id, note }));
}

export async function sendPush({ deviceId, note }: PushJob): Promise<DeliveryOutcome> {
  const db = getDb();
  const [device] = await db.select().from(pushDevices).where(eq(pushDevices.id, deviceId)).limit(1);
  if (!device) return { result: "skipped", reason: "the device was removed" };
  const forget = async (): Promise<DeliveryOutcome> => {
    await db.delete(pushDevices).where(eq(pushDevices.id, deviceId));
    return { result: "skipped", reason: "the device no longer accepts notifications" };
  };
  if (isAppleEndpoint(device.endpoint)) {
    const settings = apnsConfiguration();
    if (!settings) return { result: "skipped", reason: "Apple notifications are not set up" };
    const outcome = await sendToApple(settings, device.endpoint, note);
    return outcome === "gone" ? forget() : outcome;
  }
  try {
    await sendNotification({ endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: device.auth } }, JSON.stringify(note), {
      vapidDetails: { subject: process.env.APP_URL?.startsWith("https://") ? process.env.APP_URL : "https://www.healthfieldpharmacy.co.ke", ...(await loadKeys()) },
      TTL: 24 * 60 * 60,
      urgency: "high",
      timeout: 10_000,
    });
    return { result: "delivered" };
  } catch (error) {
    const status = error instanceof WebPushError ? error.statusCode : 0;
    // The app was removed or notifications were switched off: forget the device.
    if (status === 404 || status === 410) return forget();
    return { result: "retry", reason: status ? `notification service answered ${status}` : "notification service unreachable" };
  }
}
