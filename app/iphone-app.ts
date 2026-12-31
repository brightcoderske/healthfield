/** Talking to the iPhone app (ios-app/) from its pages. In every other browser none of this does anything. */

type Requests = {
  "notifications.state": NotificationAnswer;
  "notifications.enable": NotificationAnswer;
  "notifications.disable": NotificationAnswer;
  "lock.state": LockAnswer;
  "lock.change": LockAnswer;
};
export type NotificationAnswer = { permission: "undetermined" | "denied" | "granted"; on: boolean; token: string | null; sandbox: boolean };
export type LockAnswer = { available: boolean; on: boolean; name: string };

declare global {
  interface Window {
    webkit?: { messageHandlers?: { healthfield?: { postMessage(message: { action: string }): Promise<unknown> } } };
    /** Set by AppShell for the app's own bottom menu, so a tap changes page without loading everything again. */
    healthfieldGo?: (path: string) => void;
  }
}

/** The app adds this to the browser name it sends (ios-app/Healthfield/Site.swift). */
export const isIphoneApp = () => /\bHealthfieldApp-iOS\//.test(navigator.userAgent);

export async function askIphone<Action extends keyof Requests>(action: Action): Promise<Requests[Action]> {
  const app = window.webkit?.messageHandlers?.healthfield;
  if (!app) throw new Error("The app did not answer. Please close it and open it again.");
  return (await app.postMessage({ action })) as Requests[Action];
}
