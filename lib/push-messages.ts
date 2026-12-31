import type { CustomerNotificationEventId } from "./notification-events";

export type PushNote = { title: string; body: string; path: string; tag: string };

/** Services that browsers really use. The address comes from the browser, so nothing else is ever contacted. */
const PUSH_HOSTS = ["fcm.googleapis.com", ".push.services.mozilla.com", ".push.apple.com", ".notify.windows.com"];

export function isPushEndpoint(value: string) {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.port || url.username || url.password) return false;
    // The iPhone app's own service, which has its own sender (api-service/src/apns.ts).
    if (/^api\.(sandbox\.)?push\.apple\.com$/.test(url.hostname)) return false;
    return PUSH_HOSTS.some((host) => (host.startsWith(".") ? url.hostname.endsWith(host) : url.hostname === host));
  } catch {
    return false;
  }
}

/**
 * What the phone shows. A notification can be read on a locked screen by anyone, so these never
 * name a medicine, a condition or what a professional wrote; the page it opens does.
 * Moments the customer has just caused themselves (placing the order) are not listed.
 */
const TEXTS: Partial<Record<CustomerNotificationEventId, [title: string, body: string]>> = {
  ORDER_PAYMENT_CONFIRMED: ["Payment received", "We have received your payment for {ref}."],
  ORDER_AWAITING_PAYMENT: ["Order waiting for payment", "{ref} is waiting for payment."],
  ORDER_CONFIRMED: ["Order confirmed", "{ref} has been confirmed."],
  ORDER_UNDER_REVIEW: ["Order being checked", "A pharmacist is checking {ref}."],
  ORDER_BEING_FULFILLED: ["Order being prepared", "We are preparing {ref}."],
  ORDER_PARTIALLY_READY: ["Order partly ready", "Part of {ref} is ready."],
  ORDER_READY_FOR_DISPATCH: ["Order packed", "{ref} is packed and waiting for a rider."],
  ORDER_OUT_FOR_DELIVERY: ["Out for delivery", "{ref} is on its way to you."],
  ORDER_READY_FOR_PICKUP: ["Ready for pickup", "{ref} is ready to collect."],
  ORDER_COMPLETED: ["Order completed", "{ref} is complete. Thank you for choosing Healthfield."],
  ORDER_CANCELLED: ["Order cancelled", "{ref} has been cancelled. Tap for details."],
  PRESCRIPTION_APPROVED: ["Your request is ready", "The pharmacist has finished. Tap to review and pay."],
  PRESCRIPTION_CLARIFICATION: ["The pharmacist has a question", "Tap to read it and reply."],
  PRESCRIPTION_DECLINED: ["Update from the pharmacist", "There is an update on your request."],
  PRESCRIPTION_ISSUED: ["Update from Healthfield", "Your consultation has a new update."],
  CONSULTATION_REPLY: ["New message", "You have a reply from Healthfield."],
  CONSULTATION_UPDATE: ["Update from Healthfield", "Your consultation has a new update."],
};

export function pushNote(event: CustomerNotificationEventId, path: string, reference = "your order"): PushNote | null {
  const text = TEXTS[event];
  if (!text) return null;
  // The tag makes a newer update about the same thing replace the older one.
  return { title: text[0], body: text[1].replace("{ref}", reference).replace(/^./, (letter) => letter.toUpperCase()), path, tag: path };
}
