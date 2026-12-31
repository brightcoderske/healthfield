/** This phone's notifications, in one place for the card on the account page and the quiet refresh in AppShell. */

import { askIphone, isIphoneApp, type NotificationAnswer } from "./iphone-app";

export const INSTALLED_COOKIE = "hf_app";
const SYNCED = "healthfield.push.synced";

/** The Android app, a website added to the home screen, or the iPhone app. */
export const isInstalledApp = () => isIphoneApp() || window.matchMedia("(display-mode: standalone)").matches;
export const canNotify = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

const send = (method: "POST" | "DELETE", body: unknown) => fetch("/api/push/devices", { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

function keyBytes(value: string) {
  const text = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(text, (letter) => letter.charCodeAt(0));
}

export type NotificationState = "unavailable" | "off" | "on" | "blocked";

/** The iPhone app has no browser subscription: the app asks Apple for a token, and the website keeps it. */
async function saveIphone(answer: NotificationAnswer) {
  if (!answer.token) throw new Error("Notifications could not be switched on. Please try again.");
  const saved = await send("POST", { apple: { token: answer.token, sandbox: answer.sandbox } });
  if (!saved.ok) throw new Error("Notifications could not be switched on. Please try again.");
  sessionStorage.setItem(SYNCED, "1");
}

export async function notificationState(): Promise<NotificationState> {
  if (isIphoneApp()) {
    const [key, phone] = await Promise.all([fetch("/api/push/key"), askIphone("notifications.state")]);
    if (!key.ok || !(await key.json() as { apple?: boolean }).apple) return "unavailable";
    return phone.permission === "denied" ? "blocked" : phone.permission === "granted" && phone.on ? "on" : "off";
  }
  if (!canNotify()) return "unavailable";
  if (Notification.permission === "denied") return "blocked";
  return Notification.permission === "granted" && (await currentSubscription()) ? "on" : "off";
}

/** Asks for permission and registers this phone. "off" means the question was closed without an answer. */
export async function allowNotifications(): Promise<NotificationState> {
  if (isIphoneApp()) {
    const answer = await askIphone("notifications.enable");
    if (answer.permission !== "granted") return "blocked";
    await saveIphone(answer);
    return "on";
  }
  const answer = await Notification.requestPermission();
  if (answer === "granted") await registerPhone();
  return answer === "granted" ? "on" : answer === "denied" ? "blocked" : "off";
}

export async function currentSubscription() {
  if (!canNotify()) return null;
  const registration = await navigator.serviceWorker.getRegistration("/");
  return (await registration?.pushManager.getSubscription()) ?? null;
}

/** Registers this phone for the signed-in customer. Permission must already have been given. */
export async function registerPhone() {
  const registration = await navigator.serviceWorker.ready;
  let subscription = await registration.pushManager.getSubscription();
  if (!subscription) {
    const answer = await fetch("/api/push/key");
    if (!answer.ok) throw new Error("Notifications are not available right now.");
    const { publicKey } = await answer.json() as { publicKey: string };
    // A phone that cannot reach Google would otherwise wait for ever.
    subscription = await Promise.race([
      registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) }),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Notifications took too long to switch on. Please try again.")), 30_000)),
    ]);
  }
  const saved = await send("POST", subscription.toJSON());
  if (!saved.ok) throw new Error("Notifications could not be switched on. Please try again.");
  sessionStorage.setItem(SYNCED, "1");
}

export async function forgetPhone() {
  if (isIphoneApp()) {
    const { token, sandbox } = await askIphone("notifications.disable");
    if (token) await send("DELETE", { apple: { token, sandbox } });
    sessionStorage.removeItem(SYNCED);
    return;
  }
  const subscription = await currentSubscription();
  if (!subscription) return;
  await send("DELETE", { endpoint: subscription.endpoint });
  await subscription.unsubscribe();
  sessionStorage.removeItem(SYNCED);
}

/** After signing in again the phone has to be tied to the new session; once per visit is enough. */
export async function refreshPhone() {
  if (isIphoneApp()) {
    if (sessionStorage.getItem(SYNCED) || (await notificationState()) !== "on") return;
    await saveIphone(await askIphone("notifications.enable"));
    return;
  }
  if (!canNotify() || Notification.permission !== "granted" || sessionStorage.getItem(SYNCED) || !(await currentSubscription())) return;
  await registerPhone();
}

/** The iPhone app stays open for days, so a new sign-in there has to tie the phone to its new session again. */
export const forgetRefresh = () => sessionStorage.removeItem(SYNCED);
