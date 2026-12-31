import { connect, type ClientHttp2Session } from "node:http2";
import { importPKCS8, SignJWT } from "jose";
import type { PushNote } from "../../lib/push-messages";
import type { DeliveryOutcome } from "./outbox";

/**
 * Notifications for the iPhone app (ios-app/), sent straight to Apple. Web push does not exist inside
 * an iPhone app, so these phones have an Apple device token instead of a browser subscription.
 *
 * Everything here stays off until APPLE_TEAM_ID, APNS_KEY_ID and APNS_PRIVATE_KEY are all set.
 */

const HOSTS = { production: "api.push.apple.com", sandbox: "api.sandbox.push.apple.com" } as const;
/** Apple refuses a signature older than an hour, and one that is renewed more often than every 20 minutes. */
const SIGNATURE_LIFETIME_MS = 45 * 60 * 1000;

export const appleTokenPattern = /^[0-9a-f]{64,200}$/;

export type ApnsConfiguration = { teamId: string; keyId: string; privateKey: string; topic: string };

export function apnsConfiguration(env: Record<string, string | undefined> = process.env): ApnsConfiguration | null {
  const teamId = env.APPLE_TEAM_ID?.trim(), keyId = env.APNS_KEY_ID?.trim(), key = env.APNS_PRIVATE_KEY?.trim();
  if (!teamId || !keyId || !key) return null;
  // An .env file holds one line per setting, so the .p8 file may be given with \n in it, or as base64.
  const privateKey = key.includes("PRIVATE KEY") ? key.replace(/\\n/g, "\n") : Buffer.from(key, "base64").toString("utf8");
  return { teamId, keyId, privateKey, topic: env.APNS_TOPIC?.trim() || "ke.co.healthfieldpharmacy.app" };
}

/** The address a phone is stored under in push_devices, beside the browsers' own addresses. */
export const appleEndpoint = (token: string, sandbox: boolean) => `https://${sandbox ? HOSTS.sandbox : HOSTS.production}/3/device/${token}`;

export function isAppleEndpoint(endpoint: string) {
  const match = endpoint.match(/^https:\/\/([^/]+)\/3\/device\/([0-9a-f]+)$/);
  return Boolean(match && (match[1] === HOSTS.production || match[1] === HOSTS.sandbox) && appleTokenPattern.test(match[2]));
}

export function applePayload(note: PushNote) {
  return { aps: { alert: { title: note.title, body: note.body }, sound: "default", "thread-id": note.tag }, path: note.path };
}

/** What Apple's answer means for the outbox. `gone` devices are forgotten. */
export function appleOutcome(status: number, reason: string): DeliveryOutcome | "gone" {
  if (status === 200) return { result: "delivered" };
  // The app was removed, or the token was never a real one. Any other refusal could be our own settings, so the phone is kept.
  if (status === 410 || reason === "BadDeviceToken") return "gone";
  return { result: "retry", reason: `Apple answered ${status}${reason ? ` ${reason}` : ""}` };
}

let signature: { value: string; key: string; madeAt: number } | null = null;

async function signatureFor(settings: ApnsConfiguration) {
  const key = `${settings.teamId}:${settings.keyId}:${settings.privateKey}`;
  if (signature?.key === key && Date.now() - signature.madeAt < SIGNATURE_LIFETIME_MS) return signature.value;
  const value = await new SignJWT({}).setProtectedHeader({ alg: "ES256", kid: settings.keyId }).setIssuer(settings.teamId).setIssuedAt().sign(await importPKCS8(settings.privateKey, "ES256"));
  signature = { value, key, madeAt: Date.now() };
  return value;
}

const connections = new Map<string, ClientHttp2Session>();

/** Apple asks for one connection that is kept, not a new one for each message. An idle one is closed after five minutes. */
function connection(origin: string) {
  const open = connections.get(origin);
  if (open && !open.closed && !open.destroyed) return open;
  const session = connect(origin);
  const forget = () => { if (connections.get(origin) === session) connections.delete(origin); };
  session.on("error", forget);
  session.on("close", forget);
  session.on("goaway", () => { forget(); session.close(); });
  session.setTimeout(5 * 60 * 1000, () => { forget(); session.close(); });
  // Never keeps the app from shutting down.
  session.unref();
  connections.set(origin, session);
  return session;
}

export function closeAppleConnections() {
  for (const session of connections.values()) session.close();
  connections.clear();
}

/** `origin` is replaced only in the tests. */
export async function sendToApple(settings: ApnsConfiguration, endpoint: string, note: PushNote, origin = new URL(endpoint).origin): Promise<DeliveryOutcome | "gone"> {
  try {
    const authorization = `bearer ${await signatureFor(settings)}`;
    const { status, reason } = await new Promise<{ status: number; reason: string }>((resolve, reject) => {
      const session = connection(origin);
      // A connection that fails before the request is sent reports it only here.
      session.once("error", reject);
      const request = session.request({
        ":method": "POST",
        ":path": new URL(endpoint).pathname,
        authorization,
        "apns-topic": settings.topic,
        "apns-push-type": "alert",
        "apns-priority": "10",
        "apns-expiration": String(Math.floor(Date.now() / 1000) + 24 * 60 * 60),
        // A newer update about the same thing replaces the older one.
        "apns-collapse-id": note.tag.slice(0, 64),
      });
      let status = 0, answer = "";
      request.setEncoding("utf8");
      request.setTimeout(10_000, () => {
        // The connection may be dead without either side having noticed, so the next try starts a new one.
        connections.delete(origin);
        session.destroy();
        reject(new Error("timeout"));
      });
      request.on("response", (headers) => { status = Number(headers[":status"]); });
      request.on("data", (chunk: string) => { answer += chunk; });
      request.on("error", reject);
      request.on("close", () => session.off("error", reject));
      request.on("end", () => {
        let reason = "";
        try { reason = String((JSON.parse(answer || "{}") as { reason?: unknown }).reason ?? ""); } catch { /* the status is enough */ }
        if (status) resolve({ status, reason });
        else reject(new Error("no answer"));
      });
      request.end(JSON.stringify(applePayload(note)));
    });
    if (reason === "ExpiredProviderToken") signature = null;
    return appleOutcome(status, reason);
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? ` (${String(error.code)})` : "";
    return { result: "retry", reason: `Apple's notification service could not be reached${code}` };
  }
}
