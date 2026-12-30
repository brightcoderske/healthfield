/** This phone's notifications, in one place for the card on the account page and the quiet refresh in AppShell. */

export const INSTALLED_COOKIE = "hf_app";
const SYNCED = "healthfield.push.synced";

export const isInstalledApp = () => window.matchMedia("(display-mode: standalone)").matches;
export const canNotify = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

const send = (method: "POST" | "DELETE", body: unknown) => fetch("/api/push/devices", { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

function keyBytes(value: string) {
  const text = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(text, (letter) => letter.charCodeAt(0));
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
  const subscription = await currentSubscription();
  if (!subscription) return;
  await send("DELETE", { endpoint: subscription.endpoint });
  await subscription.unsubscribe();
  sessionStorage.removeItem(SYNCED);
}

/** After signing in again the phone has to be tied to the new session; once per visit is enough. */
export async function refreshPhone() {
  if (!canNotify() || Notification.permission !== "granted" || sessionStorage.getItem(SYNCED) || !(await currentSubscription())) return;
  await registerPhone();
}
