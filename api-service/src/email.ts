import nodemailer from "nodemailer";
import { isPlaceholderEmail } from "../../lib/customer-contacts.ts";

export type EmailChannel = "general" | "orders" | "security";
export type EmailAttachment = { filename: string; content: Buffer; contentType: string };
type EmailInput = { to: string | string[]; subject: string; message: string; html?: string; action?: { label: string; url: string }; channel?: EmailChannel; attachments?: EmailAttachment[] };

export function shouldAttachOfficialReceipt(input: { paymentChannel: string | null | undefined; orderStatus: string; trigger: "PAYMENT_CONFIRMED" | "ORDER_COMPLETED" }) {
  return input.paymentChannel === "POS" || input.orderStatus === "COMPLETED" || input.trigger === "ORDER_COMPLETED";
}

function mailbox(channel: EmailChannel) {
  const fallbackUser = process.env.SMTP_USER;
  if (channel === "orders") return process.env.SMTP_ORDERS_USER || "orders@healthfieldpharmacy.co.ke";
  if (channel === "security") return process.env.SMTP_SECURITY_USER || "security@healthfieldpharmacy.co.ke";
  return fallbackUser;
}

function configuration(channel: EmailChannel = "general") {
  const host = process.env.SMTP_HOST;
  const user = mailbox(channel);
  const pass = process.env.SMTP_PASSWORD;
  if (!host || !user || !pass) return null;
  const port = Number(process.env.SMTP_PORT || 465);
  const label = channel === "security" ? "Healthfield Security" : channel === "orders" ? "Healthfield Orders" : process.env.SMTP_FROM_NAME || "Healthfield Pharmacy";
  return {
    from: `"${label.replaceAll('"', "")}" <${user}>`,
    transport: nodemailer.createTransport({ host, port, secure: process.env.SMTP_SECURE ? process.env.SMTP_SECURE === "true" : port === 465, auth: { user, pass }, pool: true, maxConnections: 3, maxMessages: 100 }),
  };
}

function escapeHtml(value: string) { return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); }
function messageHtml(subject: string, message: string, action?: EmailInput["action"]) { const blocks = message.trim().split(/\n\s*\n/).map((block) => `<p style="margin:0 0 16px;line-height:1.65;color:#4c4650">${escapeHtml(block).replace(/\n/g, "<br>")}</p>`).join(""), button = action ? `<p style="margin:24px 0 4px"><a href="${escapeHtml(action.url)}" style="display:inline-block;padding:13px 18px;border-radius:8px;background:#70227e;color:#fff;text-decoration:none;font-weight:700">${escapeHtml(action.label)}</a></p>` : ""; return `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;background:#f6f3f7;font-family:Arial,sans-serif"><table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td style="padding:28px 12px"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:620px;margin:auto;background:#fff;border-radius:14px;overflow:hidden"><tr><td style="padding:22px 28px;color:#fff;background:linear-gradient(90deg,#70227e,#c82d82)"><div style="font-size:12px;font-weight:700;letter-spacing:.08em">HEALTHFIELD PHARMACY</div><h1 style="margin:8px 0 0;font-size:24px">${escapeHtml(subject)}</h1></td></tr><tr><td style="padding:28px">${blocks}${button}</td></tr><tr><td style="padding:16px 28px;color:#817985;background:#faf8fb;font-size:11px">Healthfield Pharmacy · Care you can trust<br><a href="https://healthfieldpharmacy.co.ke" style="color:#70227e">healthfieldpharmacy.co.ke</a></td></tr></table></td></tr></table></body></html>`; }

export function orderEmailHtml(input: { name: string; orderNumber: string; items: Array<{ productName: string; quantity: number; lineTotal: string }>; subtotal: number; deliveryFee: number; total: number; status: string }) { const rows = input.items.map((item) => `<tr><td style="padding:10px 0;border-bottom:1px solid #eee;color:#302b33">${escapeHtml(item.productName)}<br><small style="color:#7a7180">Qty ${item.quantity}</small></td><td align="right" style="padding:10px 0;border-bottom:1px solid #eee;font-weight:700">KES ${Number(item.lineTotal).toLocaleString()}</td></tr>`).join(""); const origin = (process.env.APP_URL || "https://healthfieldpharmacy.co.ke").replace(/\/$/, ""); return `<!doctype html><html><body style="margin:0;background:#f6f3f7;font-family:Arial,sans-serif"><table role="presentation" width="100%"><tr><td style="padding:28px 12px"><table role="presentation" width="100%" style="max-width:620px;margin:auto;background:#fff;border-radius:14px;overflow:hidden"><tr><td style="padding:22px 28px;color:#fff;background:#70227e"><b style="font-size:12px;letter-spacing:.08em">HEALTHFIELD PHARMACY</b><h1 style="margin:8px 0 0;font-size:24px">Order ${escapeHtml(input.orderNumber)}</h1></td></tr><tr><td style="padding:28px"><p style="color:#4c4650;line-height:1.6">Hello ${escapeHtml(input.name)},<br>Thank you. We have received your order.</p><p>Current status: <b>${escapeHtml(input.status.replaceAll("_", " "))}</b></p><table role="presentation" width="100%">${rows}<tr><td style="padding:12px 0">Subtotal</td><td align="right">KES ${input.subtotal.toLocaleString()}</td></tr><tr><td style="padding:0 0 12px">Delivery</td><td align="right">KES ${input.deliveryFee.toLocaleString()}</td></tr><tr><td style="padding:14px 0;border-top:2px solid #70227e;font-size:18px;font-weight:700">Total</td><td align="right" style="padding:14px 0;border-top:2px solid #70227e;font-size:18px;font-weight:700">KES ${input.total.toLocaleString()}</td></tr></table><p><a href="${origin}/account#orders" style="display:inline-block;background:#70227e;color:#fff;text-decoration:none;padding:12px 18px;border-radius:7px;font-weight:700">Check order status</a></p></td></tr><tr><td style="padding:16px 28px;color:#817985;background:#faf8fb;font-size:11px">Healthfield Pharmacy · Care you can trust</td></tr></table></td></tr></table></body></html>`; }

export function posReceiptEmailHtml(input: { name: string; orderNumber: string; receiptNumber: string; items: Array<{ productName: string; quantity: number; lineTotal: string }>; subtotal: number; total: number; attachmentIncluded: boolean }) {
  const rows = input.items.map((item) => `<tr><td style="padding:9px 0;border-bottom:1px solid #eee;color:#302b33">${escapeHtml(item.productName)} <small style="color:#7a7180">× ${item.quantity}</small></td><td align="right" style="padding:9px 0;border-bottom:1px solid #eee;font-weight:700">KES ${Number(item.lineTotal).toLocaleString()}</td></tr>`).join("");
  const receiptNote = input.attachmentIncluded ? "Your PDF receipt is attached to this email for your records." : "Your receipt details are included below for your records.";
  return `<!doctype html><html><body style="margin:0;background:#f6f3f7;font-family:Arial,sans-serif"><table role="presentation" width="100%"><tr><td style="padding:28px 12px"><table role="presentation" width="100%" style="max-width:620px;margin:auto;background:#fff;border-radius:14px;overflow:hidden"><tr><td style="padding:22px 28px;color:#fff;background:#70227e"><b style="font-size:12px;letter-spacing:.08em">HEALTHFIELD PHARMACY</b><h1 style="margin:8px 0 0;font-size:24px">Your receipt</h1></td></tr><tr><td style="padding:28px"><p style="color:#4c4650;line-height:1.6">Hello ${escapeHtml(input.name)},<br><br>Thank you for shopping with Healthfield Pharmacy. ${receiptNote}</p><p style="color:#4c4650">Receipt: <b>${escapeHtml(input.receiptNumber)}</b><br>Sale: <b>${escapeHtml(input.orderNumber)}</b></p><table role="presentation" width="100%">${rows}<tr><td style="padding:12px 0">Subtotal</td><td align="right">KES ${input.subtotal.toLocaleString()}</td></tr><tr><td style="padding:14px 0;border-top:2px solid #70227e;font-size:18px;font-weight:700">Total paid</td><td align="right" style="padding:14px 0;border-top:2px solid #70227e;font-size:18px;font-weight:700">KES ${input.total.toLocaleString()}</td></tr></table><p style="margin:20px 0 0;color:#4c4650">We appreciate your business.<br><b>Your Health. Our Priority.</b></p></td></tr><tr><td style="padding:16px 28px;color:#817985;background:#faf8fb;font-size:11px">Healthfield Pharmacy · healthfieldpharmacy.co.ke</td></tr></table></td></tr></table></body></html>`;
}

/** Where links in customer emails and SMS point: the storefront, not the API. */
export function storefrontOrigin() {
  return (process.env.APP_URL || process.env.STOREFRONT_URL || "https://healthfieldpharmacy.co.ke").replace(/\/$/, "");
}

export function orderStatusEmailContent(input: { name: string; orderId: number; orderNumber: string; status: string; fulfilmentMethod: "DELIVERY" | "PICKUP"; storefrontOrigin: string }) {
  const dispatched = input.status === "OUT_FOR_DELIVERY" && input.fulfilmentMethod === "DELIVERY";
  if (dispatched) return {
    subject: `Order ${input.orderNumber} has been dispatched`,
    message: `Hello ${input.name},\n\nYour Healthfield order ${input.orderNumber} has been dispatched and is on its way.\n\nAfter you receive it, open the order and select Mark as received. This lets the pharmacy know the delivery reached you safely.\n\nIf you need help, contact your Healthfield branch.`,
    action: { label: "Mark order as received", url: `${input.storefrontOrigin}/account/orders/${input.orderId}` },
  };
  if (input.status === "CANCELLED") return {
    subject: `Order ${input.orderNumber} has been cancelled`,
    message: `Hello ${input.name},\n\nYour Healthfield order ${input.orderNumber} has been cancelled.\n\nIf you have already paid, or you were not expecting this, please contact your Healthfield branch and we will help straight away.`,
    action: { label: "View my orders", url: `${input.storefrontOrigin}/account#orders` },
  };
  const label = input.status === "READY_FOR_DISPATCH" ? "packaged and ready for dispatch" : input.status.replaceAll("_", " ").toLowerCase();
  return {
    subject: `Order ${input.orderNumber} update`,
    message: `Hello ${input.name},\n\nYour order ${input.orderNumber} is now ${label}.\n\nThank you for choosing Healthfield Pharmacy.`,
    action: { label: "Track my order", url: `${input.storefrontOrigin}/account#orders` },
  };
}

export async function sendEmail(input: EmailInput) {
  const channel = input.channel || "general";
  // A customer added without an email has a stand-in address that can never receive mail.
  const recipients = (Array.isArray(input.to) ? input.to : [input.to]).filter((to) => !isPlaceholderEmail(to));
  if (!recipients.length) return { sent: false, reason: "no-recipient" } as const;
  input = { ...input, to: recipients };
  const config = configuration(channel);
  if (!config) { console.error(`[email:${channel}] SMTP is not configured.`); return { sent: false, reason: "not-configured" } as const; }
  try {
    const delivery = await config.transport.sendMail({ from: config.from, to: Array.isArray(input.to) ? input.to.join(",") : input.to, subject: input.subject, text: input.message, html: input.html || messageHtml(input.subject, input.message, input.action), attachments: input.attachments });
    if (!delivery.accepted?.length || delivery.rejected?.length) throw new Error(`SMTP rejected one or more recipients (${delivery.rejected?.length || 0} rejected).`);
    console.info(`[email:${channel}] SMTP accepted message ${delivery.messageId || "without-message-id"}.`);
    config.transport.close();
    return { sent: true } as const;
  } catch (error) {
    config.transport.close();
    console.error(`[email:${channel}] SMTP send failed:`, input.subject, error);
    return { sent: false, reason: "send-failed" } as const;
  }
}

export async function sendBulkEmail(input: { recipients: string[]; subject: string; message: string }) {
  input = { ...input, recipients: input.recipients.filter((to) => !isPlaceholderEmail(to)) };
  const config = configuration("general");
  if (!config) return { successCount: 0, failureCount: input.recipients.length };
  let successCount = 0;
  let failureCount = 0;
  for (let index = 0; index < input.recipients.length; index += 5) {
    const batch = input.recipients.slice(index, index + 5);
    const results = await Promise.all(batch.map((to) => config.transport.sendMail({ from: config.from, to, subject: input.subject, text: input.message, html: messageHtml(input.subject, input.message) }).then(() => true).catch((error) => { console.error("[campaign-email] Send failed:", to, error); return false; })));
    for (const sent of results) {
      if (sent) successCount++;
      else failureCount++;
    }
  }
  config.transport.close();
  return { successCount, failureCount };
}

/**
 * Escapes admin-authored campaign text and turns line breaks into markup.
 *
 * Run BEFORE content blocks are injected, never after: the product and offer cards are
 * trusted HTML built by campaign-content.ts, and escaping the combined string would
 * render them as visible angle brackets. Escaping first means the only markup that
 * survives is the markup we generated ourselves.
 */
export function campaignBodyHtml(text: string) {
  return escapeHtml(String(text ?? "")).replace(/\r?\n/g, "<br />");
}

/** Plain-text alternative, so the message is readable where HTML is not shown. */
export function stripHtml(html: string) {
  return String(html ?? "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|table)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&rarr;/g, "->")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** The shell a campaign body is placed into, matching the order emails. */
export function campaignEmailHtml(bodyHtml: string, pharmacyName: string) {
  const origin = (process.env.APP_URL || "https://healthfieldpharmacy.co.ke").replace(/\/$/, "");
  return `<!doctype html><html><body style="margin:0;background:#f6f3f7;font-family:Arial,sans-serif"><table role="presentation" width="100%"><tr><td style="padding:28px 12px"><table role="presentation" width="100%" style="max-width:620px;margin:auto;background:#fff;border-radius:14px;overflow:hidden"><tr><td style="padding:22px 28px;color:#fff;background:#70227e"><b style="font-size:12px;letter-spacing:.08em">${escapeHtml(pharmacyName.toUpperCase())}</b></td></tr><tr><td style="padding:28px;color:#4c4650;font-size:15px;line-height:1.6">${bodyHtml}</td></tr><tr><td style="padding:16px 28px;color:#817985;background:#faf8fb;font-size:11px">${escapeHtml(pharmacyName)} · <a href="${origin}" style="color:#817985">${origin.replace(/^https?:\/\//, "")}</a><br>You are receiving this because you opted in to updates. Reply STOP to unsubscribe.</td></tr></table></td></tr></table></body></html>`;
}
