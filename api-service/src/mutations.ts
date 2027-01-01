import { createHash, randomInt, randomUUID } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import bcrypt, { hash } from "bcryptjs";
import { and, asc, desc, eq, gte, inArray, isNull, ne, or, sql } from "drizzle-orm";
import sharp from "sharp";
import { z } from "zod";
import {
  branches, branchInventory, campaigns, chatConversations, chatMessages, mpesaIncomingPayments, mpesaStkCallbacks, orderItemFulfilments, orderItems, orders, paymentTransactions,
  activityLogs, authSessions, blogPostProducts, blogPosts, categories, offerItems, offers, emailVerificationTokens, healthConditions, prescriptionRequestItems, prescriptions, productHealthConditions, productReviews, products, promotionalBannerOffers, promotionalBanners, siteSettings, staffPermissions, twoFactorChallenges, users, productBatches, posStockReceiptItems,
} from "../../db/schema";
import { DEFAULT_STAFF_PERMISSIONS, STAFF_PERMISSION_VALUES, normalizeStaffPermissions } from "../../lib/staff-permissions";
import { healthfieldOrderNumber } from "../../lib/order-number";
import { isPlaceholderEmail, localKenyanPhone, phoneVariants, placeholderEmail, signUpPlan, splitFullName } from "../../lib/customer-contacts";
import { campaignContacts } from "../../lib/sales-contacts";
import { loadSaleContactRows } from "./sales-contacts";
import { allowedOrderStatuses, canTransitionOrderStatus, isStockFinalizedOrderStatus, orderDetailsAreEditable, orderStatuses, orderTransitionChangesAllocation } from "../../lib/order-status-transitions";
import { queueCustomerNotification, notifyCustomer } from "./customer-notify";
import { parseNotificationPreferences, type CustomerNotificationEventId } from "../../lib/notification-events";
import { notificationSettings, pharmacyIdentity } from "./notification-settings";
import { canApplyPrescriptionAction, prescriptionReviewActions, type PrescriptionReviewAction, type PrescriptionStatus } from "../../lib/prescription-workflow";
import { DispensingError, dispenseRules, resolveDispenseSelection, type DispenseRule } from "../../lib/prescription-dispensing";
import { createPasswordResetToken, createSessionToken, createUploadToken, hasStoredTimestamp, sessionHours, requireSession, requestSession, revokeSession, revokeUserSessions, verifyPasswordResetToken } from "./auth";
import { getDb } from "./db";
import { repriceDeliveryForBranch, resolveDeliveryQuote } from "./delivery";
import { sendSms, smsConfiguration } from "./sms";
import { marketingSms, prescriptionSms, welcomeSms, type PrescriptionSmsEvent } from "../../lib/sms-templates";
import { MAX_VAT_RATE, parseVatRate, vatOnNet } from "../../lib/vat";
import { featuredEvictions } from "../../lib/featured-products";
import { extractContentReferences, isPersonalised, renderContentBlocks, renderMergeFields, type MergeRecipient } from "../../lib/campaign-merge";
import { campaignContentResolver, loadCampaignContent } from "./campaign-content";
import { apportionBundle, isBundle, loadLiveOffers, offerPriceMap, offerTotal } from "./offers";
import { campaignBodyHtml, campaignEmailHtml, orderEmailHtml, sendEmail, storefrontOrigin, stripHtml } from "./email";
import { sendEmailQueued } from "./outbox-delivery";
import { emailVerificationResendCooldownMs, emailVerificationRetryAfterSeconds, emailVerificationTiming } from "./email-verification";
import { json, publicImageUrl, safeFilename } from "./http";
import { storageRoot, validatePrescriptionUpload } from "./prescription-files";
import { ensureProductImageSize, originalForProductImageSize, parseSizedProductImage, writeProductImageSizes } from "./product-images";
import { extractMpesaReceipt, initiateStkPush, mpesaConfiguration } from "./mpesa";
import { queueOrderSms, queueOrderStatusNotification, queuePaidOrderNotification } from "./order-notifications";
import { reconcileManualPaymentFromIncoming, replayStoredStkCallback, requestKnownTransactionStatus } from "./payment-handlers";
import { canGrantTeamRole, canManageTeamAccount } from "./staff-access-policy";
import { orderLimited, prescriptionLimited } from "./attempt-limits";
import { getSharedCache } from "./redis";
import { secureHashEqual, twoFactorChallengeLifetimeMs, twoFactorCodeHash, twoFactorMaximumAttempts, twoFactorMaximumResends, twoFactorResendCooldownMs, twoFactorTiming } from "./two-factor";
import { requireAnyTeamPermission, requireTeamPermission, sessionHasPermission } from "./staff-permissions";

/**
 * VAT for an order the site prices itself. Shelf prices are net, so the tax is added to
 * the goods; delivery, where there is any, is added after it and is not taxed.
 */
async function onlineVatFor(net: number) {
  const [settings] = await getDb()
    .select({ vatEnabled: siteSettings.vatEnabled, vatRate: siteSettings.vatRate })
    .from(siteSettings)
    .limit(1);
  const rate = settings?.vatEnabled ? parseVatRate(settings.vatRate) : 0;
  const amount = rate ? vatOnNet(net, rate) ?? 0 : 0;
  return { rate, amount, payable: Math.round((net + amount) * 100) / 100 };
}

type BundleOrderLine = { productId: number; productName: string; quantity: number; unitPrice: number; total: number; offerId: number; offerTitle: string };

/**
 * Bundles: one order line per component so stock still moves per product, priced by
 * splitting the bundle total. The customer sees a single line named after the offer, and
 * pays exactly the bundle price. Shared by every checkout that can carry a bundle.
 */
function bundleOrderLines(liveOffers: Awaited<ReturnType<typeof loadLiveOffers>>, requestedOffers: Array<{ offerId: number }>): { lines: BundleOrderLine[] } | { error: string } {
  const lines: BundleOrderLine[] = [];
  for (const requested of requestedOffers) {
    const offer = liveOffers.find((entry) => entry.id === requested.offerId);
    if (!offer || !isBundle(offer)) return { error: "That offer has ended or is no longer available." };
    const weights = offer.items.map((item) => Math.round(item.normalPrice * item.quantity * 100));
    const shares = apportionBundle(Math.round(offerTotal(offer) * 100), weights);
    offer.items.forEach((item, index) => {
      const lineTotal = shares[index] / 100;
      lines.push({
        productId: item.productId, productName: item.name, quantity: item.quantity,
        unitPrice: Number((lineTotal / item.quantity).toFixed(2)), total: lineTotal,
        offerId: offer.id, offerTitle: offer.title,
      });
    });
  }
  return { lines };
}

const admins = ["ADMIN", "SUPER_ADMIN"] as const;
const team = ["STAFF", "ADMIN", "SUPER_ADMIN"] as const;
export { storefrontOrigin };

/**
 * One message about a prescription, down whichever channels Settings has on for `event`.
 * The email and the SMS are composed together here so every prescription update goes
 * through the same two switches instead of each call site remembering to check them.
 */
async function notifyPrescriptionCustomer(
  event: CustomerNotificationEventId,
  smsEvent: PrescriptionSmsEvent,
  customer: { email: string | null | undefined; firstName: string; phone: string | null | undefined },
  email: { subject: string; message: string; action: { label: string; url: string } },
  push?: { userId: number | null; path: string },
) {
  const identity = await pharmacyIdentity();
  await notifyCustomer(event, {
    email: { to: customer.email, ...email, channel: "orders" },
    sms: { to: customer.phone, message: prescriptionSms(smsEvent, { customerName: customer.firstName, ...identity }), purpose: "PRESCRIPTION_UPDATE" },
    push,
  });
}

const tokenHash = (value: string) => createHash("sha256").update(value).digest("hex");
const teamRedirect = (user: { role: string; forcePasswordChange: boolean }) => user.forcePasswordChange ? "/change-password" : user.role === "STAFF" ? "/staff" : "/admin";
async function createEmailTwoFactorChallenge(user: { id: number; email: string; firstName: string }) {
  const rawChallenge = randomUUID() + randomUUID();
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const now = Date.now();
  const timing = twoFactorTiming(now);
  const db = getDb();
  const challengeHash = tokenHash(rawChallenge);
  // Commit the challenge before handing off to SMTP. Holding the transaction --
  // and the user row lock -- open across the provider round-trip let hosting drop
  // the connection after the code had already been delivered, rolling the row back
  // so a freshly emailed code verified as "login request not found".
  await db.transaction(async (tx) => {
    // Serialize challenges for this account so two login tabs cannot both
    // announce themselves as the newest valid email code.
    await tx.select({ id: users.id }).from(users).where(eq(users.id, user.id)).for("update");
    await tx.delete(twoFactorChallenges).where(eq(twoFactorChallenges.userId, user.id));
    await tx.insert(twoFactorChallenges).values({
      userId: user.id,
      tokenHash: challengeHash,
      codeHash: twoFactorCodeHash(rawChallenge, code),
      expiresAt: new Date(timing.expiresAtMs),
      expiresAtMs: timing.expiresAtMs,
      challengeEndsAtMs: now + twoFactorChallengeLifetimeMs,
      lastSentAtMs: now,
    });
  });
  try {
    const delivery = await sendEmail({
      to: user.email,
      subject: "Your Healthfield secure login code",
      message: `Hello ${user.firstName},\n\nYour Healthfield administration login code is ${code}.\n\nIt expires in 10 minutes and can only be used once. If you did not try to sign in, change your password and contact the pharmacy owner immediately.`,
      channel: "security",
    });
    if (!delivery.sent) throw new Error(`Security email delivery failed: ${delivery.reason}`);
  } catch (error) {
    // Retire only this challenge: a concurrent login may already have replaced it.
    await db.delete(twoFactorChallenges).where(eq(twoFactorChallenges.tokenHash, challengeHash)).catch(() => undefined);
    throw error;
  }
  const [name, domain] = user.email.split("@");
  const maskedEmail = `${name.slice(0, 2)}${"*".repeat(Math.max(2, name.length - 2))}@${domain}`;
  return { challengeToken: rawChallenge, maskedEmail, ...timing, challengeEndsAtMs: now + twoFactorChallengeLifetimeMs };
}
async function sendVerificationEmail(user: { id: number; email: string; firstName: string }) {
  const raw = randomUUID() + randomUUID();
  const db = getDb();
  const timing = emailVerificationTiming(Date.now());
  await db.delete(emailVerificationTokens).where(eq(emailVerificationTokens.userId, user.id));
  const rawHash = tokenHash(raw);
  await db.insert(emailVerificationTokens).values({ userId: user.id, tokenHash: rawHash, expiresAt: new Date(timing.expiresAtMs), expiresAtMs: timing.expiresAtMs });
  try {
    const delivery = await sendEmail({ to: user.email, subject: "Activate your Healthfield Pharmacy account", message: `Hello ${user.firstName},\n\nThank you for signing up. Select the button below to verify your email address and activate your customer account. This secure link expires in 24 hours.\n\nIf you did not create this account, you can ignore this email.`, action: { label: "Activate my account", url: `${storefrontOrigin()}/verify-email?token=${encodeURIComponent(raw)}&email=${encodeURIComponent(user.email)}` }, channel: "security" });
    if (!delivery.sent) throw new Error(`Verification email delivery failed: ${delivery.reason}`);
    return timing;
  } catch (error) {
    await db.delete(emailVerificationTokens).where(eq(emailVerificationTokens.tokenHash, rawHash));
    throw error;
  }
}

async function body(request: Request) {
  const value = await request.json().catch(() => null);
  if (value && new URL(request.url).pathname.includes("/blogs") && value.imageUrl === null) value.imageUrl = "";
  return value;
}

export async function handleAuth(request: Request, action: string) {
  const db = getDb();
  const installedApp = request.headers.get("x-healthfield-installed") === "1";
  if (action === "session" && request.method === "GET") {
    const auth = await requireSession(request);
    if ("response" in auth) return auth.response;
    return json({ authenticated: true, session: auth.session }, { headers: { "Cache-Control": "private, no-store" } });
  }
  if (action === "logout" && request.method === "POST") {
    await revokeSession(request);
    return json({ ok: true });
  }
  if (action === "upload-token" && request.method === "POST") {
    const auth = await requireSession(request);
    if ("response" in auth) return auth.response;
    return json({ token: await createUploadToken(auth.session), expiresIn: 300 }, { headers: { "Cache-Control": "private, no-store" } });
  }
  if (action === "login" && request.method === "POST") {
    const parsed = z.object({ email: z.string().trim().toLowerCase().email(), password: z.string().min(8).max(128) }).safeParse(await body(request));
    if (!parsed.success) return json({ error: "Enter a valid email and password." }, { status: 400 });
    const [user] = await db.select().from(users).where(eq(users.email, parsed.data.email)).limit(1);
    const valid = user ? await bcrypt.compare(parsed.data.password, user.passwordHash) : await bcrypt.compare(parsed.data.password, "$2b$12$1BVjhn5Hc7qJCnn84gWmTOj3DdbFI4zmL.RXsnXC6CIscSwMPxYjC");
    if (!user || !valid || !user.isActive) return json({ error: "Incorrect email or password." }, { status: 401 });
    if (user.role === "CUSTOMER" && !user.emailVerifiedAt) return json({ error: "Verify your email before signing in.", code: "EMAIL_NOT_VERIFIED" }, { status: 403 });
    const session = { userId: user.id, email: user.email, firstName: user.firstName, role: user.role, forcePasswordChange: user.forcePasswordChange, homeBranchId: user.homeBranchId, permissions: [] };
    if (team.includes(user.role as typeof team[number])) {
      const [settings] = await db.select({ requireTeamTwoFactor: siteSettings.requireTeamTwoFactor }).from(siteSettings).limit(1);
      if (settings?.requireTeamTwoFactor) {
        try {
          const challenge = await createEmailTwoFactorChallenge(user);
          return json({ requiresTwoFactor: true, ...challenge });
        } catch (error) {
          console.error("Two-factor email failed", error);
          return json({ error: "Your secure login code could not be sent. Please try again shortly." }, { status: 503 });
        }
      }
    }
    await db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, user.id));
    if (user.role === "CUSTOMER") await db.update(orders).set({ customerId: user.id }).where(and(isNull(orders.customerId), sql`lower(trim(${orders.email})) = ${user.email.trim().toLowerCase()}`));
    return json({ token: await createSessionToken(session, installedApp), session, role: user.role, sessionHours: sessionHours(user.role, installedApp), redirectTo: user.forcePasswordChange ? "/change-password" : user.role === "CUSTOMER" ? "/" : user.role === "STAFF" ? "/staff" : "/admin" });
  }
  if (action === "two-factor" && request.method === "POST") {
    const parsed = z.object({ challengeToken: z.string().min(60).max(100), code: z.string().trim().regex(/^\d{6}$/) }).safeParse(await body(request));
    if (!parsed.success) return json({ error: "Enter the 6-digit code sent to your email." }, { status: 400 });
    const challengeHash = tokenHash(parsed.data.challengeToken);
    const [challenge] = await db.select().from(twoFactorChallenges).where(eq(twoFactorChallenges.tokenHash, challengeHash)).limit(1);
    if (!challenge) { console.warn("2FA verification failed", { reason: "challenge_not_found", challengeHash: challengeHash.slice(0, 12) }); return json({ error: "This login request was not found. Return to login and start again.", code: "TWO_FACTOR_ENDED" }, { status: 401 }); }
    if (hasStoredTimestamp(challenge.usedAt)) { console.warn("2FA verification failed", { reason: "challenge_already_completed", challengeId: challenge.id }); return json({ error: "This login request has already been completed. Return to login and start again.", code: "TWO_FACTOR_ENDED" }, { status: 401 }); }
    if (challenge.attemptCount >= twoFactorMaximumAttempts) return json({ error: "Too many incorrect attempts. Send a new code to continue.", code: "TWO_FACTOR_LOCKED" }, { status: 401 });
    const now = Date.now();
    if (!challenge.expiresAtMs || now >= challenge.expiresAtMs) { console.warn("2FA verification failed", { reason: "challenge_expired", challengeId: challenge.id }); return json({ error: "This code has expired. Send a new code to continue.", code: "TWO_FACTOR_EXPIRED" }, { status: 401 }); }
    const expected = twoFactorCodeHash(parsed.data.challengeToken, parsed.data.code);
    if (!secureHashEqual(challenge.codeHash, expected)) {
      const attemptsRemaining = twoFactorMaximumAttempts - challenge.attemptCount - 1;
      await db.update(twoFactorChallenges).set({ attemptCount: challenge.attemptCount + 1 }).where(and(eq(twoFactorChallenges.id, challenge.id), isNull(twoFactorChallenges.usedAt), eq(twoFactorChallenges.attemptCount, challenge.attemptCount)));
      return json({ error: attemptsRemaining <= 0 ? "Too many incorrect attempts. Send a new code to continue." : `That code is incorrect. ${attemptsRemaining} ${attemptsRemaining === 1 ? "attempt" : "attempts"} remaining.`, code: attemptsRemaining <= 0 ? "TWO_FACTOR_LOCKED" : "TWO_FACTOR_INCORRECT", attemptsRemaining }, { status: 401 });
    }
    const [user] = await db.select().from(users).where(eq(users.id, challenge.userId)).limit(1);
    if (!user || !user.isActive || !team.includes(user.role as typeof team[number])) return json({ error: "This login request is no longer valid." }, { status: 401 });
    // Consume the verifier before creating a session. Concurrent submissions
    // can both read the row, but exactly one can claim this code.
    const [claimed] = await db.update(twoFactorChallenges).set({ usedAt: new Date() }).where(and(eq(twoFactorChallenges.id, challenge.id), eq(twoFactorChallenges.codeHash, expected), isNull(twoFactorChallenges.usedAt), eq(twoFactorChallenges.attemptCount, challenge.attemptCount), gte(twoFactorChallenges.expiresAtMs, now)));
    if (claimed.affectedRows !== 1) return json({ error: "This security code has already been used." }, { status: 401 });
    const session = { userId: user.id, email: user.email, firstName: user.firstName, role: user.role, forcePasswordChange: user.forcePasswordChange, homeBranchId: user.homeBranchId, permissions: [] };
    let token: string;
    try {
      token = await createSessionToken(session);
    } catch (error) {
      console.error("2FA verification failed", { reason: "session_creation_failed", challengeId: challenge.id, error });
      return json({ error: "Your code was accepted, but the secure session could not be created. Return to login for a new code." }, { status: 503 });
    }
    await db.update(users).set({ twoFactorEnabled: true, lastLoginAt: new Date() }).where(eq(users.id, user.id)).catch((error) => console.error("2FA login audit update failed", { userId: user.id, error }));
    return json({ token, session, role: user.role, redirectTo: teamRedirect(user) });
  }
  if (action === "two-factor-resend" && request.method === "POST") {
    const parsed = z.object({ challengeToken: z.string().min(60).max(100) }).safeParse(await body(request));
    if (!parsed.success) return json({ error: "This login request is invalid." }, { status: 400 });
    const hash = tokenHash(parsed.data.challengeToken);
    const [challenge] = await db.select().from(twoFactorChallenges).where(eq(twoFactorChallenges.tokenHash, hash)).limit(1);
    const now = Date.now();
    if (!challenge || hasStoredTimestamp(challenge.usedAt) || now >= challenge.challengeEndsAtMs || challenge.resendCount >= twoFactorMaximumResends) return json({ error: "This secure login request has ended. Return to login to start again.", code: "TWO_FACTOR_ENDED" }, { status: 429 });
    if (!challenge.lastSentAtMs || now - challenge.lastSentAtMs < twoFactorResendCooldownMs) {
      const retryAfterSeconds = Math.max(1, Math.ceil(((challenge.lastSentAtMs || now) + twoFactorResendCooldownMs - now) / 1000));
      return json({ error: `You can send another code in ${retryAfterSeconds} seconds.`, code: "TWO_FACTOR_COOLDOWN", retryAfterSeconds }, { status: 429, headers: { "Retry-After": String(retryAfterSeconds) } });
    }
    const [user] = await db.select().from(users).where(eq(users.id, challenge.userId)).limit(1);
    if (!user || !user.isActive || !team.includes(user.role as typeof team[number])) return json({ error: "This login request is no longer valid." }, { status: 401 });
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    const timing = twoFactorTiming(now);
    const { expiresAtMs } = timing;
    const [rotated] = await db.update(twoFactorChallenges).set({ codeHash: twoFactorCodeHash(parsed.data.challengeToken, code), attemptCount: 0, resendCount: challenge.resendCount + 1, expiresAt: new Date(expiresAtMs), expiresAtMs, lastSentAtMs: now }).where(and(eq(twoFactorChallenges.id, challenge.id), isNull(twoFactorChallenges.usedAt), eq(twoFactorChallenges.resendCount, challenge.resendCount)));
    if (rotated.affectedRows !== 1) return json({ error: "This secure login request has changed. Return to login to start again.", code: "TWO_FACTOR_ENDED" }, { status: 409 });
    try {
      const delivery = await sendEmail({ to: user.email, subject: "Your new Healthfield secure login code", message: `Hello ${user.firstName},\n\nYour new Healthfield administration login code is ${code}.\n\nIt expires in 10 minutes and can only be used once.`, channel: "security" });
      if (!delivery.sent) throw new Error(`Security email delivery failed: ${delivery.reason}`);
    } catch (error) {
      console.error("Two-factor resend failed", error);
      await db.update(twoFactorChallenges).set({ usedAt: new Date() }).where(eq(twoFactorChallenges.id, challenge.id));
      return json({ error: "The new code could not be sent. Return to login and try again.", code: "TWO_FACTOR_DELIVERY_FAILED" }, { status: 503 });
    }
    return json({ ok: true, message: "A new security code has been sent.", ...timing, challengeEndsAtMs: challenge.challengeEndsAtMs });
  }
  if (action === "forgot-password" && request.method === "POST") {
    const parsed = z.object({ email: z.string().trim().toLowerCase().email() }).safeParse(await body(request));
    if (!parsed.success) return json({ error: "Enter a valid email address." }, { status: 400 });
    const [user] = await db.select().from(users).where(eq(users.email, parsed.data.email)).limit(1);
    if (user?.isActive) {
      const token = await createPasswordResetToken({ userId: user.id, email: user.email });
      const resetUrl = `${storefrontOrigin()}/reset-password?token=${encodeURIComponent(token)}`;
      await sendEmail({ to: user.email, subject: "Reset your Healthfield Pharmacy password", message: `Hello ${user.firstName},\n\nUse the button below to choose a new password. It expires in one hour.\n\nIf you did not request this, you can ignore this email.`, action:{label:"Reset password",url:resetUrl}, channel:"security" });
    }
    return json({ ok: true, message: "If this email is registered, reset instructions will be sent." });
  }
  if (action === "reset-password" && request.method === "POST") {
    const parsed = z.object({ token: z.string().min(20), newPassword: z.string().min(8).max(128).regex(/[A-Z]/).regex(/[a-z]/).regex(/[0-9]/) }).safeParse(await body(request));
    if (!parsed.success) return json({ error: "Use a strong new password." }, { status: 400 });
    const reset = await verifyPasswordResetToken(parsed.data.token);
    if (!reset) return json({ error: "This reset link is invalid or has expired." }, { status: 400 });
    const [user] = await db.select().from(users).where(and(eq(users.id, reset.userId), eq(users.email, reset.email))).limit(1);
    if (!user || !user.isActive) return json({ error: "This reset link is invalid or has expired." }, { status: 400 });
    // The reset link went to this email, so using it proves the address is theirs: a customer the pharmacy
    // added with their email can set a password this way and sign in, without a separate activation.
    await db.update(users).set({ passwordHash: await bcrypt.hash(parsed.data.newPassword, 12), forcePasswordChange: false, ...(hasStoredTimestamp(user.emailVerifiedAt) ? {} : { emailVerifiedAt: new Date() }) }).where(eq(users.id, user.id));
    await revokeUserSessions(user.id);
    void sendEmailQueued({ to: user.email, subject: "Your Healthfield password was changed", message: `Hello ${user.firstName},\n\nYour Healthfield Pharmacy password was changed successfully. If you did not do this, contact the pharmacy immediately.`, action:{label:"Sign in securely",url:`${storefrontOrigin()}/login`}, channel:"security" });
    return json({ ok: true, message: "Password updated. You can sign in with your new password." });
  }
  if (action === "register" && request.method === "POST") {
    const parsed = z.object({
      firstName: z.string().trim().min(2).max(100), lastName: z.string().trim().min(2).max(100),
      email: z.string().trim().toLowerCase().email(), phone: z.string().trim().min(9).max(30),
      password: z.string().min(8).max(128).regex(/[A-Z]/).regex(/[a-z]/).regex(/[0-9]/),
      acceptTerms: z.literal(true), marketingConsent: z.boolean().default(false),
    }).safeParse(await body(request));
    if (!parsed.success) return json({ error: "Complete every field and use a strong password." }, { status: 400 });
    const localPhone = localKenyanPhone(parsed.data.phone);
    const phones = localPhone ? phoneVariants(localPhone) : [parsed.data.phone];
    const accountColumns = { id: users.id, role: users.role, lastLoginAt: users.lastLoginAt, emailVerifiedAt: users.emailVerifiedAt, termsAcceptedAt: users.termsAcceptedAt };
    const [emailRows, phoneRows] = await Promise.all([
      db.select(accountColumns).from(users).where(eq(users.email, parsed.data.email)).limit(1),
      db.select(accountColumns).from(users).where(inArray(users.phone, phones)).limit(5),
    ]);
    const candidateIds = [...new Set([...emailRows, ...phoneRows].map((row) => row.id))];
    const ordered = candidateIds.length
      ? new Set((await db.selectDistinct({ customerId: orders.customerId }).from(orders).where(inArray(orders.customerId, candidateIds))).map((row) => row.customerId))
      : new Set<number | null>();
    const withOrders = (row: (typeof emailRows)[number]) => ({ ...row, hasOrders: ordered.has(row.id) });
    // A customer the pharmacy added (by hand or from the list of people who have bought) takes that
    // entry over by registering; a real account with this email or number is refused as before.
    const plan = signUpPlan(emailRows[0] ? withOrders(emailRows[0]) : null, phoneRows.map(withOrders));
    if (plan.kind === "conflict") return json({ error: plan.field === "email" ? "An account already uses this email." : "An account already uses this phone number." }, { status: 409 });
    const { acceptTerms: _acceptTerms, password, ...customer } = parsed.data;
    let created: { insertId: number };
    try {
      const account = { ...customer, passwordHash: await bcrypt.hash(password, 12), role: "CUSTOMER" as const, isActive: true, twoFactorEnabled: false, forcePasswordChange: false, termsAcceptedAt: new Date(), marketingConsentAt: customer.marketingConsent ? new Date() : null };
      if (plan.kind === "claim") {
        await db.transaction(async (tx) => {
          // Spare entries for the same person, never used and with nothing ordered, make way for this one.
          // (Checked above in code: on the production database these date columns cannot be tested with IS NULL.)
          if (plan.removeIds.length) await tx.delete(users).where(and(inArray(users.id, plan.removeIds), eq(users.role, "CUSTOMER")));
          await tx.update(users).set({ ...account, emailVerifiedAt: null }).where(eq(users.id, plan.id));
        });
        created = { insertId: plan.id };
      } else {
        [created] = await db.insert(users).values(account);
      }
    } catch (error) {
      console.error("Customer registration insert failed", error);
      return json({ error: "That email address or phone number is already registered." }, { status: 409 });
    }
    let verificationSent = true;
    try {
      await sendVerificationEmail({ id: created.insertId, email: customer.email, firstName: customer.firstName });
    } catch (error) {
      verificationSent = false;
      console.error("Registration activation email failed", { userId: created.insertId, error });
    }
    const query = new URLSearchParams({ sent: "1", email: customer.email, delivery: verificationSent ? "sent" : "failed" });
    return json({ ok: true, email: customer.email, verificationSent, redirectTo: `/verify-email?${query}` }, { status: 201 });
  }
  if (action === "verify-email" && request.method === "POST") {
    const parsed = z.object({ token: z.string().min(40) }).safeParse(await body(request));
    if (!parsed.success) return json({ error: "This verification link is invalid." }, { status: 400 });
    const [record] = await db.select().from(emailVerificationTokens).where(eq(emailVerificationTokens.tokenHash, tokenHash(parsed.data.token))).limit(1);
    if (!record || !record.expiresAtMs || record.expiresAtMs <= Date.now()) return json({ error: "This activation link is invalid or has expired.", code: "ACTIVATION_LINK_INVALID" }, { status: 400 });
    const [user] = await db.select().from(users).where(and(eq(users.id, record.userId), eq(users.role, "CUSTOMER"))).limit(1);
    if (!user) return json({ error: "This activation link is no longer valid.", code: "ACTIVATION_LINK_INVALID" }, { status: 400 });
    if (hasStoredTimestamp(record.usedAt) || hasStoredTimestamp(user.emailVerifiedAt)) {
      if (!hasStoredTimestamp(user.emailVerifiedAt)) return json({ error: "This activation link is no longer valid.", code: "ACTIVATION_LINK_INVALID" }, { status: 400 });
      return json({ ok: true, alreadyActivated: true, message: "Your email is already verified. You can continue to login." });
    }
    const activated = await db.transaction(async (tx) => {
      const [result] = await tx.update(users).set({ emailVerifiedAt: new Date() }).where(and(eq(users.id, user.id), isNull(users.emailVerifiedAt)));
      await tx.update(emailVerificationTokens).set({ usedAt: new Date() }).where(and(eq(emailVerificationTokens.userId, user.id), isNull(emailVerificationTokens.usedAt)));
      if (result.affectedRows === 1) await tx.update(orders).set({ customerId: user.id }).where(and(isNull(orders.customerId), sql`lower(trim(${orders.email})) = ${user.email.trim().toLowerCase()}`));
      return result.affectedRows === 1;
    });
    if (activated && process.env.NOTIFICATION_EMAIL && (await notificationSettings()).notifyNewCustomer) void sendEmailQueued({ to: process.env.NOTIFICATION_EMAIL, subject: "New verified Healthfield customer", message: `${user.firstName} ${user.lastName} activated a customer account.\nEmail: ${user.email}\nPhone: ${user.phone || "Not provided"}`, channel: "security" }).catch(console.error);
    if (activated) {
      const identity = await pharmacyIdentity();
      queueCustomerNotification("ACCOUNT_WELCOME", {
        email: { to: user.email, subject: `Welcome to ${identity.pharmacyName || "Healthfield Pharmacy"}`, message: `Hello ${user.firstName},\n\nYour account is verified and ready. You can now order medicines, upload prescriptions, request a consultation and track everything from your account.`, action: { label: "Start shopping", url: storefrontOrigin() }, channel: "general" },
        sms: { to: user.phone, message: welcomeSms({ customerName: user.firstName, ...identity }), purpose: "ACCOUNT_WELCOME" },
      });
    }
    return json({ ok: true, alreadyActivated: !activated, message: activated ? "Your email has been verified and your account is ready." : "Your email is already verified. You can continue to login." });
  }
  if (action === "resend-verification" && request.method === "POST") {
    const parsed = z.object({ email: z.string().trim().toLowerCase().email() }).safeParse(await body(request));
    if (!parsed.success) return json({ error: "Enter a valid email." }, { status: 400 });
    const [user] = await db.select().from(users).where(and(eq(users.email, parsed.data.email), eq(users.role, "CUSTOMER"))).limit(1);
    if (!user || user.emailVerifiedAt) return json({ ok: true, message: "If this account still needs activation, a fresh link has been sent." });
    const [current] = await db.select({ expiresAtMs: emailVerificationTokens.expiresAtMs }).from(emailVerificationTokens).where(and(eq(emailVerificationTokens.userId, user.id), isNull(emailVerificationTokens.usedAt))).orderBy(desc(emailVerificationTokens.createdAt)).limit(1);
    const retryAfterSeconds = emailVerificationRetryAfterSeconds(current?.expiresAtMs ?? null, Date.now());
    if (retryAfterSeconds > 0) return json({ error: `Please wait ${retryAfterSeconds} seconds before requesting another activation email.`, code: "ACTIVATION_COOLDOWN", retryAfterSeconds }, { status: 429, headers: { "Retry-After": String(retryAfterSeconds) } });
    try {
      await sendVerificationEmail(user);
      return json({ ok: true, message: `A fresh activation link has been sent to ${user.email}.`, retryAfterSeconds: emailVerificationResendCooldownMs / 1000 });
    } catch (error) {
      console.error("Activation email resend failed", { userId: user.id, error });
      return json({ error: "We could not send the activation email right now. Please try again shortly.", code: "ACTIVATION_DELIVERY_FAILED" }, { status: 503 });
    }
  }
  if (action === "change-password" && request.method === "POST") {
    const auth = await requireSession(request, [...team, "CUSTOMER"]);
    if ("response" in auth) return auth.response;
    const parsed = z.object({ currentPassword: z.string().min(8).max(128), newPassword: z.string().min(8).max(128).regex(/[A-Z]/).regex(/[a-z]/).regex(/[0-9]/) }).safeParse(await body(request));
    if (!parsed.success) return json({ error: "Use a strong new password." }, { status: 400 });
    const [user] = await db.select().from(users).where(eq(users.id, auth.session.userId)).limit(1);
    if (!user || !(await bcrypt.compare(parsed.data.currentPassword, user.passwordHash))) return json({ error: "Current password is incorrect." }, { status: 400 });
    await db.update(users).set({ passwordHash: await bcrypt.hash(parsed.data.newPassword, 12), forcePasswordChange: false }).where(eq(users.id, user.id));
    const session = { ...auth.session, forcePasswordChange: false };
    return json({ token: await createSessionToken(session, installedApp), session, sessionHours: sessionHours(session.role, installedApp), redirectTo: session.role === "CUSTOMER" ? "/" : session.role === "STAFF" ? "/staff" : "/admin" });
  }
  if (action === "delete-account" && request.method === "POST") {
    const auth = await requireSession(request, ["CUSTOMER"]);
    if ("response" in auth) return auth.response;
    const parsed = z.object({ password: z.string().min(1).max(128) }).safeParse(await body(request));
    if (!parsed.success) return json({ error: "Enter your password." }, { status: 400 });
    const [user] = await db.select().from(users).where(eq(users.id, auth.session.userId)).limit(1);
    if (!user || user.role !== "CUSTOMER" || !(await bcrypt.compare(parsed.data.password, user.passwordHash))) return json({ error: "That password is not correct." }, { status: 400 });
    // Personal details go and nobody can sign in again. Orders and prescriptions stay: a pharmacy
    // has to keep those records, and the row stays because they point at it.
    await db.update(users).set({
      email: `deleted-${user.id}-${randomUUID().slice(0, 8)}@deleted.invalid`, phone: null, firstName: "Deleted", lastName: "account",
      passwordHash: await bcrypt.hash(randomUUID() + randomUUID(), 12), isActive: false, marketingConsent: false, marketingConsentAt: null, deletedAt: new Date(),
    }).where(eq(users.id, user.id));
    await revokeUserSessions(user.id);
    await db.insert(activityLogs).values({ actorId: user.id, action: "CUSTOMER_ACCOUNT_DELETED", entityType: "user", entityId: String(user.id), metadata: {} });
    return json({ ok: true });
  }
  return json({ error: "Authentication route not found." }, { status: 404 });
}

export async function handleChats(request: Request) {
  const auth = await requireSession(request);
  if ("response" in auth) return auth.response;
  const db = getDb();
  const requested = Number(new URL(request.url).searchParams.get("conversation") || 0);
  if (request.method === "GET") {
    let conversationId = requested;
    if (auth.session.role === "CUSTOMER") {
      const [conversation] = await db.select().from(chatConversations).where(eq(chatConversations.customerId, auth.session.userId)).limit(1);
      conversationId = conversation?.id || 0;
    } else if (!team.includes(auth.session.role as typeof team[number])) return json({ error: "Not allowed." }, { status: 403 });
    if (!conversationId) return json({ messages: [] });
    const [allowed] = auth.session.role === "CUSTOMER" ? await db.select({ id: chatConversations.id }).from(chatConversations).where(and(eq(chatConversations.id, conversationId), eq(chatConversations.customerId, auth.session.userId))).limit(1) : [{ id: conversationId }];
    if (!allowed) return json({ error: "Not found." }, { status: 404 });
    const messages = await db.select({ id: chatMessages.id, message: chatMessages.message, createdAt: chatMessages.createdAt, senderId: chatMessages.senderId, firstName: users.firstName, role: users.role }).from(chatMessages).innerJoin(users, eq(users.id, chatMessages.senderId)).where(eq(chatMessages.conversationId, conversationId)).orderBy(chatMessages.createdAt);
    await db.update(chatMessages).set({ readAt: new Date() }).where(and(eq(chatMessages.conversationId, conversationId), ne(chatMessages.senderId, auth.session.userId)));
    return json({ conversationId, messages });
  }
  if (request.method === "POST") {
    const parsed = z.object({ message: z.string().trim().min(1).max(2000), conversationId: z.number().int().positive().optional() }).safeParse(await body(request));
    if (!parsed.success) return json({ error: "Write a message first." }, { status: 400 });
    let conversationId = parsed.data.conversationId;
    if (auth.session.role === "CUSTOMER") {
      const [existing] = await db.select().from(chatConversations).where(eq(chatConversations.customerId, auth.session.userId)).limit(1);
      if (existing) conversationId = existing.id;
      else conversationId = (await db.insert(chatConversations).values({ customerId: auth.session.userId }))[0].insertId;
    } else if (!conversationId || !team.includes(auth.session.role as typeof team[number])) return json({ error: "Conversation required." }, { status: 400 });
    await db.insert(chatMessages).values({ conversationId: conversationId!, senderId: auth.session.userId, message: parsed.data.message });
    await db.update(chatConversations).set({ lastMessageAt: new Date(), status: "OPEN" }).where(eq(chatConversations.id, conversationId!));
    return json({ ok: true, conversationId }, { status: 201 });
  }
  return json({ error: "Method not allowed." }, { status: 405 });
}

export async function handleOrders(request: Request, id?: number) {
  if (request.method === "DELETE" && id) {
    const auth = await requireSession(request, [...admins]);
    if ("response" in auth) return auth.response;
    const db = getDb();
    const [order] = await db.select({ id: orders.id, orderNumber: orders.orderNumber, status: orders.status }).from(orders).where(eq(orders.id, id)).limit(1);
    if (!order) return json({ error: "Order not found." }, { status: 404 });
    if (order.status === "OUT_FOR_DELIVERY" || order.status === "COMPLETED") return json({ error: "Orders already out for delivery or completed are retained for audit records." }, { status: 409 });
    // An approved prescription is paid for through an order of its own, so deleting that
    // order has a consequence for the prescription. Rather than refusing outright, the
    // admin is asked what should happen to it and the request is repeated with the answer:
    // ?prescription=delete removes it with the order, ?prescription=keep sends it back to
    // the pharmacist for a fresh proposal.
    const linkedPrescriptions = await db.select({ id: prescriptions.id, status: prescriptions.status, originalFilename: prescriptions.originalFilename, storageKey: prescriptions.storageKey }).from(prescriptions).where(eq(prescriptions.orderId, id));
    const prescriptionChoice = new URL(request.url).searchParams.get("prescription");
    if (linkedPrescriptions.length && prescriptionChoice !== "delete" && prescriptionChoice !== "keep") {
      const [linked] = linkedPrescriptions;
      return json({
        error: `${order.orderNumber} is the payment order for prescription #${linked.id}. Choose what should happen to the prescription before deleting the order.`,
        code: "LINKED_PRESCRIPTION",
        prescription: { id: linked.id, status: linked.status, filename: linked.originalFilename },
      }, { status: 409 });
    }
    // Deleting before dispatch never orphans a rider or a customer who already has the
    // goods; deleting after does, which is why those two statuses above stay protected.
    const finalStatus = isStockFinalizedOrderStatus(order.status);
    await db.transaction(async tx => {
      const items = await tx.select({ id: orderItems.id, productId: orderItems.productId }).from(orderItems).where(eq(orderItems.orderId, id));
      if (items.length) {
        const fulfilments = await tx.select().from(orderItemFulfilments).where(inArray(orderItemFulfilments.orderItemId, items.map(item => item.id)));
        for (const fulfilment of fulfilments) {
          const item = items.find((row) => row.id === fulfilment.orderItemId);
          if (!item?.productId || fulfilment.quantityReserved <= 0) continue;
          const [stock] = await tx.select().from(branchInventory).where(and(eq(branchInventory.branchId, fulfilment.branchId), eq(branchInventory.productId, item.productId))).limit(1).for("update");
          if (!stock) continue;
          // A finalized fulfilment (ready for dispatch/pickup) already moved its quantity
          // out of "reserved" and off "available" — so undoing it credits available stock
          // back, not reserved, or the deleted order's units would vanish from the shelf.
          if (finalStatus) await tx.update(branchInventory).set({ quantityAvailable: stock.quantityAvailable + fulfilment.quantityReserved, updatedBy: auth.session.userId }).where(eq(branchInventory.id, stock.id));
          else await tx.update(branchInventory).set({ quantityReserved: Math.max(0, stock.quantityReserved - fulfilment.quantityReserved), updatedBy: auth.session.userId }).where(eq(branchInventory.id, stock.id));
        }
        await tx.delete(orderItemFulfilments).where(inArray(orderItemFulfilments.orderItemId, items.map(item => item.id)));
      }
      const payments = await tx.select({ id: paymentTransactions.id }).from(paymentTransactions).where(eq(paymentTransactions.orderId, id));
      if (payments.length) {
        await tx.update(mpesaIncomingPayments).set({ matchedTransactionId: null }).where(inArray(mpesaIncomingPayments.matchedTransactionId, payments.map((payment) => payment.id)));
        await tx.update(mpesaStkCallbacks).set({ processedTransactionId: null }).where(inArray(mpesaStkCallbacks.processedTransactionId, payments.map((payment) => payment.id)));
        await tx.delete(paymentTransactions).where(eq(paymentTransactions.orderId, id));
      }
      for (const linked of linkedPrescriptions) {
        if (prescriptionChoice === "delete") {
          // Its medicine lines go with it (they cascade); the file on disk is removed after.
          await tx.update(prescriptions).set({ orderId: null }).where(eq(prescriptions.id, linked.id));
          await tx.delete(prescriptions).where(eq(prescriptions.id, linked.id));
          await tx.insert(activityLogs).values({ actorId: auth.session.userId, action: "PRESCRIPTION_DELETED", entityType: "prescription", entityId: String(linked.id), metadata: { originalFilename: linked.originalFilename, deletedOrderNumber: order.orderNumber } });
        } else {
          // Kept: it loses the order it was priced into, so an approved one goes back under
          // review for the pharmacist to send a new proposal. Anything not yet approved had
          // no usable proposal to lose and is left exactly as it was.
          await tx.update(prescriptions).set(linked.status === "APPROVED"
            ? { orderId: null, status: "UNDER_REVIEW", reviewVersion: sql`${prescriptions.reviewVersion} + 1` }
            : { orderId: null }).where(eq(prescriptions.id, linked.id));
          await tx.insert(activityLogs).values({ actorId: auth.session.userId, action: "PRESCRIPTION_KEPT_AFTER_ORDER_DELETED", entityType: "prescription", entityId: String(linked.id), metadata: { deletedOrderNumber: order.orderNumber, previousStatus: linked.status } });
        }
      }
      await tx.delete(orderItems).where(eq(orderItems.orderId, id));
      await tx.delete(orders).where(eq(orders.id, id));
      await tx.insert(activityLogs).values({ actorId: auth.session.userId, action: "ORDER_DELETED", entityType: "order", entityId: String(id), metadata: { orderNumber: order.orderNumber, prescriptionIds: linkedPrescriptions.map((linked) => linked.id), prescriptionChoice } });
    });
    if (prescriptionChoice === "delete") {
      for (const linked of linkedPrescriptions) await unlink(path.join(storageRoot(), "prescriptions", path.basename(linked.storageKey))).catch((error) => console.warn("Deleted prescription file was already unavailable", { prescriptionId: linked.id, error }));
    }
    const prescriptionNote = !linkedPrescriptions.length ? "" : prescriptionChoice === "delete" ? ` Prescription #${linkedPrescriptions.map((linked) => linked.id).join(", #")} was deleted with it.` : ` Prescription #${linkedPrescriptions.map((linked) => linked.id).join(", #")} was kept.`;
    return json({ ok: true, message: `Order ${order.orderNumber} was deleted.${prescriptionNote}` });
  }
  if (request.method === "PATCH" && id) {
    const auth = await requireTeamPermission(request, "ORDERS_PROCESS");
    if ("response" in auth) return auth.response;
    const parsed = z.object({ status:z.enum(orderStatuses),customerName:z.string().trim().max(200).optional(),phone:z.string().trim().max(30).optional(),email:z.string().trim().max(190).nullable().optional(),deliveryAddress:z.string().trim().max(1000).nullable().optional(),deliveryArea:z.string().trim().max(160).nullable().optional(),fulfilments:z.array(z.object({orderItemId:z.number().int().positive(),branchId:z.number().int().positive(),quantityReserved:z.number().int().nonnegative(),quantityPacked:z.number().int().nonnegative(),status:z.enum(["UNASSIGNED","RESERVED","PARTIALLY_RESERVED","PACKED","READY","UNAVAILABLE","REPLACED"])})).optional() }).safeParse(await body(request));
    if (!Number.isInteger(id) || !parsed.success) return json({ error: "Check the order details and status." }, { status: 400 });
    const db = getDb();
    const [order] = await db.select().from(orders).where(eq(orders.id, id)).limit(1);
    if (!order) return json({ error: "Order not found." }, { status: 404 });
    const detailsEditable = orderDetailsAreEditable(order.status);
    const {status,fulfilments,...details}=parsed.data;
    if(order.status==="AWAITING_PAYMENT"&&order.paymentStatus!=="PAID"&&status!=="AWAITING_PAYMENT")return json({error:"A frozen prescription proposal cannot enter fulfilment before customer payment. Manage it from the prescription request."},{status:409});
    if (["BEING_FULFILLED","PARTIALLY_READY","READY_FOR_DISPATCH","OUT_FOR_DELIVERY","READY_FOR_PICKUP","COMPLETED"].includes(status) && order.prescriptionStatus !== "NOT_REQUIRED" && order.prescriptionStatus !== "APPROVED") return json({ error: "Approve the linked prescription before fulfilling or dispatching this order." }, { status: 409 });
    // Cash on delivery is paid to the rider at the door, so it moves through fulfilment
    // unpaid; completing it is what records the cash as collected.
    const cashOnDelivery = order.paymentMethod === "CASH_ON_DELIVERY" && order.fulfilmentMethod === "DELIVERY";
    if (!cashOnDelivery && ["CONFIRMED","BEING_FULFILLED","PARTIALLY_READY","READY_FOR_DISPATCH","OUT_FOR_DELIVERY","READY_FOR_PICKUP","COMPLETED"].includes(status) && order.paymentStatus !== "PAID") return json({ error: "Confirm payment before approving, processing or dispatching this order." }, { status: 409 });
    const collectingCash = cashOnDelivery && status === "COMPLETED" && order.paymentStatus !== "PAID";
    if (!canTransitionOrderStatus(order.status, status, order.fulfilmentMethod)) {
      const next = allowedOrderStatuses(order.status, order.fulfilmentMethod).filter((entry) => entry !== order.status).map((entry) => entry.replaceAll("_", " ").toLowerCase());
      return json({ error: next.length ? `An order marked ${order.status.replaceAll("_", " ").toLowerCase()} can only move to ${next.join(" or ")}.` : `An order marked ${order.status.replaceAll("_", " ").toLowerCase()} cannot move to another status.` }, { status: 409 });
    }
    if (!detailsEditable && fulfilments) return json({ error: "Serving-store assignments lock after packaging." }, { status: 400 });
    try {
      await db.transaction(async (tx) => {
        const items = await tx.select({ id: orderItems.id, productId: orderItems.productId, productName: orderItems.productName, quantity: orderItems.quantity }).from(orderItems).where(eq(orderItems.orderId, id));
        const byId = new Map(items.map((item) => [item.id, item]));
        const previous = items.length ? await tx.select().from(orderItemFulfilments).where(inArray(orderItemFulfilments.orderItemId, items.map((item) => item.id))) : [];
        const target = fulfilments ?? previous.map((row) => ({ orderItemId: row.orderItemId, branchId: row.branchId, quantityReserved: row.quantityReserved, quantityPacked: row.quantityPacked, status: row.status }));
        if (target.length) {
          const branchRows = await tx.select({ id: branches.id }).from(branches).where(inArray(branches.id, target.map((row) => row.branchId)));
          if (branchRows.length !== new Set(target.map((row) => row.branchId)).size) throw new Error("Choose valid serving stores.");
          for (const row of target) {
            const item = byId.get(row.orderItemId);
            if (!item || item.productId === null || row.quantityReserved !== item.quantity || row.quantityPacked > row.quantityReserved) throw new Error("Check the serving-store quantities.");
          }
        }
        const productIds = items.flatMap((item) => item.productId === null ? [] : [item.productId]);
        const inventory = productIds.length ? await tx.select().from(branchInventory).where(inArray(branchInventory.productId, productIds)).for("update") : [];
        const index = new Map(inventory.map((row) => [`${row.branchId}:${row.productId}`, { ...row }]));
        const finalStatus = isStockFinalizedOrderStatus(status);
        const changingAllocation = orderTransitionChangesAllocation(order.status, status, fulfilments !== undefined);
        if (changingAllocation) {
          for (const row of previous) {
            const item = byId.get(row.orderItemId);
            const record = item?.productId ? index.get(`${row.branchId}:${item.productId}`) : undefined;
            if (record) record.quantityReserved = Math.max(0, record.quantityReserved - row.quantityReserved);
          }
        }
        if (status !== "CANCELLED" && changingAllocation) {
          if (finalStatus && !target.length) throw new Error("Assign a serving store before dispatching this order.");
          for (const row of target) {
            const item = byId.get(row.orderItemId)!;
            const record = index.get(`${row.branchId}:${item.productId}`);
            const sellable = record ? record.quantityAvailable - record.quantityReserved : 0;
            if (!record || sellable < row.quantityReserved) throw new Error(`Insufficient stock for ${item.productName} at the selected store.`);
            if (finalStatus) record.quantityAvailable -= row.quantityReserved;
            else record.quantityReserved += row.quantityReserved;
          }
        }
        for (const record of index.values()) await tx.update(branchInventory).set({ quantityAvailable: record.quantityAvailable, quantityReserved: record.quantityReserved, updatedBy: auth.session.userId }).where(eq(branchInventory.id, record.id));
        if (changingAllocation && items.length) {
          await tx.delete(orderItemFulfilments).where(inArray(orderItemFulfilments.orderItemId, items.map((item) => item.id)));
          if (status !== "CANCELLED" && target.length) await tx.insert(orderItemFulfilments).values(target.map((row) => ({ ...row, quantityPacked: finalStatus ? row.quantityReserved : row.quantityPacked, status: finalStatus ? "READY" as const : row.status, handledBy: auth.session.userId })));
        }
        await tx.update(orders).set({ status, ...(detailsEditable ? details : {}), ...(collectingCash ? { paymentStatus: "PAID" as const, amountPaid: order.total, paymentReference: order.paymentReference || `COD-${order.orderNumber}` } : {}) }).where(eq(orders.id, id));
        if (collectingCash) {
          const paidAt = new Date();
          await tx.update(paymentTransactions).set({ status: "PAID", receiptNumber: `COD-${order.orderNumber}`, verifiedAt: paidAt, reviewedBy: auth.session.userId, reviewedAt: paidAt, resultCode: "0", resultDescription: "Cash collected on delivery" }).where(and(eq(paymentTransactions.orderId, id), eq(paymentTransactions.method, "CASH_ON_DELIVERY"), ne(paymentTransactions.status, "PAID")));
          await tx.insert(activityLogs).values({ actorId: auth.session.userId, action: "CASH_ON_DELIVERY_COLLECTED", entityType: "order", entityId: String(id), metadata: { orderNumber: order.orderNumber, amount: Number(order.total) } });
        }
        await tx.insert(activityLogs).values({ actorId: auth.session.userId, action: "ORDER_UPDATED", entityType: "order", entityId: String(id), metadata: { orderNumber: order.orderNumber, fromStatus: order.status, toStatus: status, fulfilmentBranches: target.map((row) => row.branchId), actorRole: auth.session.role } });
      });
    } catch(error) { return json({ error:error instanceof Error?error.message:"Order could not be updated." },{status:400}); }
    // Reassigning the serving store changes where the rider sets off from, so the
    // delivery leg is measured again from there rather than left on the old quote.
    let repricing: Awaited<ReturnType<typeof repriceDeliveryForBranch>> = null;
    if (fulfilments?.length && order.fulfilmentMethod === "DELIVERY") {
      const load = new Map<number, number>();
      for (const row of fulfilments) load.set(row.branchId, (load.get(row.branchId) ?? 0) + row.quantityReserved);
      const primary = [...load.entries()].sort((left, right) => right[1] - left[1])[0]?.[0] ?? null;
      repricing = await repriceDeliveryForBranch(id, primary).catch((error) => {
        console.warn("Delivery could not be re-priced after a store change", { orderId: id, error });
        return null;
      });
      if (repricing && repricing.fee !== repricing.previousFee) {
        await db.insert(activityLogs).values({ actorId: auth.session.userId, action: repricing.repriced ? "ORDER_DELIVERY_REPRICED" : "ORDER_DELIVERY_FEE_MISMATCH", entityType: "order", entityId: String(id), metadata: { orderNumber: order.orderNumber, previousFee: repricing.previousFee, quotedFee: repricing.fee, distanceKm: repricing.distanceKm, branch: repricing.branch?.name ?? null, charged: repricing.repriced } });
      }
    }
    if(order.status===status)return json({ok:true,status,delivery:repricing});
    // Each step has its own email and SMS switch in Settings; cancelling is a step like
    // any other, so a cancelled order reaches the customer on both channels.
    queueOrderStatusNotification(id, status);
    if (process.env.NOTIFICATION_EMAIL && (await notificationSettings()).notifyOrderStatusChange) void sendEmailQueued({ to: process.env.NOTIFICATION_EMAIL, subject: `Order ${order.orderNumber} → ${parsed.data.status}`, message: `${order.customerName}'s order ${order.orderNumber} changed from ${order.status} to ${parsed.data.status}.`, channel:"orders" });
    return json({ok:true,status,delivery:repricing});
  }
  if (request.method !== "POST") return json({ error: "Method not allowed." }, { status: 405 });
  const parsed = z.object({
    fullName: z.string().trim().min(3).max(200), phone: z.string().trim().min(9).max(30), email: z.string().trim().email().optional().or(z.literal("")),
    fulfilmentMethod: z.enum(["DELIVERY", "PICKUP"]), paymentMethod: z.enum(["MPESA_EXPRESS", "MANUAL_MPESA", "CASH_ON_DELIVERY"]), billingPhone: z.preprocess(value=>value===null?undefined:value,z.string().trim().max(30).optional()), manualPaymentMessage: z.preprocess(value=>value===null?undefined:value,z.string().trim().max(2500).optional()), deliveryAddress: z.preprocess(value=>value===null?undefined:value,z.string().trim().max(1000).optional()), deliveryArea: z.preprocess(value=>value===null?undefined:value,z.string().trim().max(160).optional()),
    deliveryLatitude: z.preprocess(value=>value===null?undefined:value,z.number().min(-90).max(90).optional()), deliveryLongitude: z.preprocess(value=>value===null?undefined:value,z.number().min(-180).max(180).optional()),
    checkoutToken: z.string().uuid(),
    items: z.array(z.object({ productId: z.number().int().positive(), quantity: z.number().int().min(1).max(99) })).default([]),
    // A bundle is an all-or-nothing package, so at most one of each may be ordered.
    offerItems: z.array(z.object({ offerId: z.number().int().positive() })).max(10).optional().default([]),
  }).safeParse(await body(request));
  if (!parsed.success) return json({ error: parsed.error.issues[0]?.message ?? "Invalid order." }, { status: 400 });
  if (parsed.data.fulfilmentMethod === "DELIVERY" && !parsed.data.deliveryAddress) return json({ error: "Delivery address is required." }, { status: 400 });
  // Delivery is priced from a map pin, so an order without one cannot be quoted at all.
  if (parsed.data.fulfilmentMethod === "DELIVERY" && (parsed.data.deliveryLatitude === undefined || parsed.data.deliveryLongitude === undefined)) {
    return json({ error: "Pin your delivery location on the map so the delivery fee can be calculated.", code: "DELIVERY_LOCATION_REQUIRED" }, { status: 400 });
  }
  const db = getDb();
  const [duplicate] = await db.select({ id: orders.id, orderNumber: orders.orderNumber, total: orders.total, paymentStatus: orders.paymentStatus, paymentMethod: orders.paymentMethod }).from(orders).where(eq(orders.checkoutToken, parsed.data.checkoutToken)).limit(1);
  if (duplicate) return json({ ok: true, id: duplicate.id, orderNumber: duplicate.orderNumber, total: Number(duplicate.total), paymentStatus: duplicate.paymentStatus, paymentMethod: duplicate.paymentMethod, duplicate: true });
  if (await orderLimited(getSharedCache(), parsed.data.phone)) return json({ error: "Too many orders from this phone number. Try again in 15 minutes or call us." }, { status: 429, headers: { "Retry-After": "900" } });
  const [paymentSettings] = await db.select({ onlineMpesaEnabled: siteSettings.onlineMpesaEnabled, onlineManualEnabled: siteSettings.onlineManualEnabled, onlineCodEnabled: siteSettings.onlineCodEnabled, mpesaTillNumber: siteSettings.mpesaTillNumber, vatEnabled: siteSettings.vatEnabled, vatRate: siteSettings.vatRate }).from(siteSettings).limit(1);
  // Cash on delivery is only offered where there is a delivery to collect it on, and
  // only while the shop has it switched on.
  if (parsed.data.paymentMethod === "CASH_ON_DELIVERY") {
    if (!paymentSettings?.onlineCodEnabled) return json({ error: "Cash on delivery is not available right now. Choose an M-Pesa option.", code: "COD_UNAVAILABLE" }, { status: 409 });
    if (parsed.data.fulfilmentMethod !== "DELIVERY") return json({ error: "Cash on delivery applies to delivered orders only. Pay for a pickup order at the counter.", code: "COD_REQUIRES_DELIVERY" }, { status: 409 });
  }
  if (parsed.data.paymentMethod === "MPESA_EXPRESS" && (!paymentSettings?.onlineMpesaEnabled || !mpesaConfiguration())) return json({ error: "M-Pesa Express is currently unavailable. Choose manual M-Pesa payment.", code: "MPESA_UNAVAILABLE" }, { status: 409 });
  if (parsed.data.paymentMethod === "MANUAL_MPESA" && (!paymentSettings?.onlineManualEnabled || !paymentSettings.mpesaTillNumber)) return json({ error: "Manual M-Pesa payment is currently unavailable.", code: "MANUAL_PAYMENT_UNAVAILABLE" }, { status: 409 });
  // An online till payment must carry its receipt: nobody is standing at the counter to
  // vouch for who paid, so the code the customer pastes is the only thing tying this
  // stranger's money to this order. Automatic amount matching is for the POS counter.
  if (parsed.data.paymentMethod === "MANUAL_MPESA" && (parsed.data.manualPaymentMessage || "").trim().length < 10) return json({ error: "Paste the complete M-Pesa payment message." }, { status: 400 });
  const manualReceipt = parsed.data.paymentMethod === "MANUAL_MPESA" ? extractMpesaReceipt(parsed.data.manualPaymentMessage || "") : null;
  if (parsed.data.paymentMethod === "MANUAL_MPESA" && !manualReceipt) return json({ error: "The M-Pesa receipt code could not be found. Paste the complete confirmation SMS." }, { status: 400 });
  const catalog = await db.select().from(products).where(inArray(products.id, parsed.data.items.map((item) => item.productId)));
  if (catalog.length !== new Set(parsed.data.items.map((item) => item.productId)).size) return json({ error: "One or more products are unavailable." }, { status: 409 });
  // Offer pricing is re-resolved here rather than trusted from the client, so the
  // charge always matches what the storefront is advertising at this moment.
  const liveOffers = await loadLiveOffers();
  const offerPrices = offerPriceMap(liveOffers);
  const lines = parsed.data.items.map((item) => { const product = catalog.find((entry) => entry.id === item.productId)!; const price = offerPrices.get(product.id) ?? Number(product.discountPrice ?? product.price); return { ...item, product, price, total: price * item.quantity }; });

  const bundles = bundleOrderLines(liveOffers, parsed.data.offerItems ?? []);
  if ("error" in bundles) return json({ error: bundles.error, code: "OFFER_UNAVAILABLE" }, { status: 409 });
  const bundleLines = bundles.lines;
  if (!lines.length && !bundleLines.length) return json({ error: "Your basket is empty." }, { status: 400 });
  const subtotal = lines.reduce((sum, line) => sum + line.total, 0) + bundleLines.reduce((sum, line) => sum + line.total, 0);
  // The fee is recalculated here rather than trusted from the client, for the same
  // reason offer prices are: the browser only ever showed a preview of it.
  const deliveryQuote = parsed.data.fulfilmentMethod === "DELIVERY"
    ? await resolveDeliveryQuote({
        point: { latitude: parsed.data.deliveryLatitude as number, longitude: parsed.data.deliveryLongitude as number },
        lines: [...lines.map((line) => ({ productId: line.product.id, quantity: line.quantity })), ...bundleLines.map((line) => ({ productId: line.productId, quantity: line.quantity }))],
        subtotal,
      })
    : null;
  if (deliveryQuote && !deliveryQuote.quote.available) return json({ error: deliveryQuote.quote.message, code: "DELIVERY_UNAVAILABLE" }, { status: 409 });
  const deliveryFee = deliveryQuote?.quote.fee ?? 0;
  const vatRate = paymentSettings?.vatEnabled ? parseVatRate(paymentSettings.vatRate) : 0;
  const vat = vatRate ? vatOnNet(subtotal, vatRate) ?? 0 : 0;
  const payable = Math.round((subtotal + deliveryFee + vat) * 100) / 100;
  if (parsed.data.paymentMethod === "MPESA_EXPRESS" && !Number.isInteger(payable)) return json({ error: "M-Pesa Express requires a whole-shilling total. Choose manual M-Pesa for this order." }, { status: 409 });
  const session = await requestSession(request);
  const customerSession = session?.role === "CUSTOMER" ? session : null;
  if (!customerSession && !parsed.data.email) return json({ error: "Enter your email so this guest order can be linked if you create an account later." }, { status: 400 });
  const requiresPrescription = catalog.some(product => product.prescriptionRequired) || (parsed.data.offerItems || []).some((requested) => liveOffers.find((offer) => offer.id === requested.offerId)?.items.some((item) => item.prescriptionRequired));
  if (requiresPrescription) return json({ error: "Prescription medicines must be submitted for pharmacist review before they can be priced or paid for.", code: "PRESCRIPTION_REVIEW_REQUIRED" }, { status: 409 });
  const orderEmail = customerSession ? customerSession.email.trim().toLowerCase() : (parsed.data.email || "").trim().toLowerCase();
  const costs = await productCosts([...lines.map((line) => line.product.id), ...bundleLines.map((line) => line.productId)]);
  const result = await db.transaction(async (tx) => {
    const temporaryOrderNumber = `TMP-${randomUUID().replaceAll("-", "").slice(0, 20).toUpperCase()}`;
    const [created] = await tx.insert(orders).values({ orderNumber: temporaryOrderNumber, checkoutToken: parsed.data.checkoutToken, customerId: customerSession?.userId ?? null, customerName: parsed.data.fullName, phone: parsed.data.phone, email: orderEmail || null, fulfilmentMethod: parsed.data.fulfilmentMethod, paymentMethod: parsed.data.paymentMethod, paymentReference: manualReceipt, deliveryAddress: parsed.data.deliveryAddress || null, deliveryArea: parsed.data.deliveryArea || null, deliveryLatitude: parsed.data.deliveryLatitude?.toString() || null, deliveryLongitude: parsed.data.deliveryLongitude?.toString() || null, status: "NEW", prescriptionStatus: "NOT_REQUIRED", subtotal: subtotal.toString(), deliveryFee: deliveryFee.toString(), discount: "0", vat: vat.toFixed(2), vatRate: vatRate.toFixed(2), total: payable.toFixed(2), suggestedBranchId: deliveryQuote?.branch?.id ?? null, deliveryDistanceKm: deliveryQuote ? deliveryQuote.quote.distanceKm.toFixed(2) : null, deliveryDurationMinutes: deliveryQuote?.durationMinutes ?? null, deliveryBandId: deliveryQuote?.quote.band?.id ?? null, deliveryCourier: deliveryQuote?.quote.courier ?? null });
    const orderNumber = healthfieldOrderNumber("WEB", created.insertId);
    await tx.update(orders).set({ orderNumber }).where(eq(orders.id, created.insertId));
    await tx.insert(orderItems).values([
      ...lines.map((line) => ({ orderId: created.insertId, productId: line.product.id, productName: line.product.name, quantity: line.quantity, unitPrice: line.price.toString(), lineTotal: line.total.toString(), unitCost: costs.get(line.product.id) ?? null })),
      ...bundleLines.map((line) => ({ orderId: created.insertId, productId: line.productId, productName: line.productName, quantity: line.quantity, unitPrice: line.unitPrice.toString(), lineTotal: line.total.toString(), unitCost: costs.get(line.productId) ?? null, offerId: line.offerId, offerTitle: line.offerTitle })),
    ]);
    const [payment] = await tx.insert(paymentTransactions).values({ orderId: created.insertId, method: parsed.data.paymentMethod, channel: "ONLINE", status: parsed.data.paymentMethod === "CASH_ON_DELIVERY" ? "PENDING" : parsed.data.paymentMethod === "MANUAL_MPESA" ? "REQUIRES_REVIEW" : "INITIATED", amount: payable.toFixed(2), phone: parsed.data.billingPhone || parsed.data.phone, receiptNumber: manualReceipt, manualMessage: parsed.data.manualPaymentMessage || null });
    return { orderId: created.insertId, paymentId: payment.insertId, orderNumber };
  });
  const orderNumber = result.orderNumber;
  // Cash on delivery states the amount the rider will collect; every other method just
  // acknowledges the order, since payment is still being settled.
  queueOrderSms(result.orderId, parsed.data.paymentMethod === "CASH_ON_DELIVERY" ? "CASH_ON_DELIVERY_DUE" : "ORDER_RECEIVED");
  let paymentStatus: "PENDING" | "FAILED" | "PAID" = "PENDING";
  let paymentMessage = parsed.data.paymentMethod === "CASH_ON_DELIVERY" ? "Order placed. Pay the rider in cash when your medicines arrive." : parsed.data.paymentMethod === "MANUAL_MPESA" ? "Receipt extracted. Healthfield is checking Safaricom before sending it for review." : "Check your phone and enter your M-Pesa PIN.";
  if (parsed.data.paymentMethod === "MPESA_EXPRESS") {
    try {
      const stk = await initiateStkPush({ orderNumber, phone: parsed.data.billingPhone || parsed.data.phone, amount: payable });
      await db.update(paymentTransactions).set({ status: "PENDING", checkoutRequestId: stk.checkoutRequestId, merchantRequestId: stk.merchantRequestId, phone: stk.phone, resultDescription: stk.customerMessage, providerPayload: stk.providerPayload }).where(eq(paymentTransactions.id, result.paymentId));
      await replayStoredStkCallback(stk.checkoutRequestId);
      paymentMessage = stk.customerMessage;
    } catch (error) {
      paymentStatus = "FAILED";
      paymentMessage = error instanceof Error ? error.message : "M-Pesa Express could not start.";
      await db.update(paymentTransactions).set({ status: "FAILED", resultDescription: paymentMessage }).where(eq(paymentTransactions.id, result.paymentId));
      await db.update(orders).set({ paymentStatus: "FAILED" }).where(eq(orders.id, result.orderId));
    }
  } else if (manualReceipt) {
    const matched = await reconcileManualPaymentFromIncoming(result.paymentId);
    if (matched.paid) {
      paymentStatus = "PAID";
      paymentMessage = "M-Pesa payment matched. Your order has been placed successfully.";
    } else {
      void requestKnownTransactionStatus(result.paymentId).catch((error) => console.warn("Transaction Status request could not be started", { transactionId: result.paymentId, error }));
    }
  }
  // "Order received" email. Which wording depends on how it is being paid: cash on
  // delivery is an invoice, a typed-in M-Pesa message is awaiting review, and anything else
  // is a plain acknowledgement (the payment confirmation follows separately once matched).
  if (orderEmail) {
    const emailItems = lines.map(line => ({ productName: line.product.name, quantity: line.quantity, lineTotal: line.total.toString() }));
    const received = parsed.data.paymentMethod === "CASH_ON_DELIVERY"
      ? { subject: `Invoice for ${orderNumber} — pay on delivery`, status: "CASH ON DELIVERY", message: `Hello ${parsed.data.fullName},\n\nYour order ${orderNumber} is confirmed for cash on delivery.\n\nMedicines: KES ${subtotal.toLocaleString()}\nDelivery: KES ${deliveryFee.toLocaleString()}\nAmount due on delivery: KES ${payable.toLocaleString()}\n\nPlease have the exact amount ready for the rider.` }
      : parsed.data.paymentMethod === "MANUAL_MPESA" && paymentStatus !== "PAID"
        ? { subject: `Payment proof received for ${orderNumber}`, status: "PAYMENT REVIEW", message: `Hello ${parsed.data.fullName},\n\nWe received your payment proof for order ${orderNumber}. Total: KES ${payable.toLocaleString()}. We will confirm it before processing the order.` }
        : { subject: `We received your order ${orderNumber}`, status: "ORDER RECEIVED", message: `Hello ${parsed.data.fullName},\n\nThank you for your order ${orderNumber}. Total: KES ${payable.toLocaleString()}. ${paymentStatus === "PAID" ? "Your payment is confirmed and we are preparing your order." : "We will confirm your payment and keep you updated as it is processed."}` };
    queueCustomerNotification("ORDER_PLACED", {
      email: { to: orderEmail, subject: received.subject, message: received.message, html: orderEmailHtml({ name: parsed.data.fullName, orderNumber, items: emailItems, subtotal, deliveryFee, total: subtotal + deliveryFee, status: received.status }), channel: "orders" },
    });
  }
  if (process.env.NOTIFICATION_EMAIL && (await notificationSettings()).notifyNewOrder) void sendEmailQueued({ to: process.env.NOTIFICATION_EMAIL, subject: `New order ${orderNumber}`, message: `${parsed.data.fullName} placed order ${orderNumber}.\nPhone: ${parsed.data.phone}\nEmail: ${parsed.data.email || "not provided"}\nFulfilment: ${parsed.data.fulfilmentMethod}\nTotal: KES ${payable.toLocaleString()}.`, channel:"orders" });
  return json({ ok: true, id: result.orderId, orderNumber, total: payable, vat, paymentStatus, paymentMethod: parsed.data.paymentMethod, paymentMessage }, { status: 202 });
}

export async function handleCustomerOrderReceived(request: Request, id: number) {
  if (request.method !== "POST") return json({ error: "Method not allowed." }, { status: 405 });
  const auth = await requireSession(request, ["CUSTOMER"]);
  if ("response" in auth) return auth.response;
  const db = getDb();
  const [order] = await db.select().from(orders).where(and(eq(orders.id, id), eq(orders.customerId, auth.session.userId))).limit(1);
  if (!order) return json({ error: "Order not found." }, { status: 404 });
  if (order.fulfilmentMethod !== "DELIVERY") return json({ error: "Only delivered orders can be marked as received." }, { status: 409 });
  if (order.paymentStatus !== "PAID") return json({ error: "Payment must be confirmed before delivery can be completed." }, { status: 409 });
  if (order.status === "COMPLETED") return json({ ok: true, status: "COMPLETED", message: "This order is already marked as received." });
  if (order.status !== "OUT_FOR_DELIVERY") return json({ error: "This order can be marked as received after it is dispatched." }, { status: 409 });
  await db.transaction(async (tx) => {
    const [updated] = await tx.update(orders).set({ status: "COMPLETED" }).where(and(eq(orders.id, order.id), eq(orders.customerId, auth.session.userId), eq(orders.status, "OUT_FOR_DELIVERY")));
    if (updated.affectedRows !== 1) throw new Error("The order status changed before delivery confirmation.");
    await tx.insert(activityLogs).values({ actorId: auth.session.userId, action: "ORDER_RECEIVED_BY_CUSTOMER", entityType: "order", entityId: String(order.id), metadata: { orderNumber: order.orderNumber, fromStatus: "OUT_FOR_DELIVERY", toStatus: "COMPLETED" } });
  });
  queuePaidOrderNotification(order.id, "ORDER_COMPLETED");
  if (process.env.NOTIFICATION_EMAIL && (await notificationSettings()).notifyCustomerReceivedOrder) void sendEmailQueued({ to: process.env.NOTIFICATION_EMAIL, subject: `Customer received ${order.orderNumber}`, message: `${order.customerName} confirmed that delivery order ${order.orderNumber} was received. The order is now completed.`, channel: "orders" });
  return json({ ok: true, status: "COMPLETED", message: "Thank you. The pharmacy has been notified that you received the order." });
}

export async function handleWalkInSales(request: Request) {
  const auth = await requireTeamPermission(request, "POS_USE");
  if ("response" in auth) return auth.response;
  if (request.method !== "POST") return json({ error: "Method not allowed." }, { status: 405 });
  const parsed = z.object({
    branchId: z.number().int().positive(),
    customerName: z.string().trim().max(200).optional(), phone: z.string().trim().max(30).optional(),
    email: z.string().trim().email().optional().or(z.literal("")),
    checkoutToken: z.string().uuid(), paymentMethod: z.enum(["CASH", "MPESA_EXPRESS", "MANUAL_MPESA"]), billingPhone: z.string().trim().max(30).optional(), manualPaymentMessage: z.string().trim().max(2500).optional(),
    items: z.array(z.object({ productId: z.number().int().positive(), quantity: z.number().int().min(1).max(99) })).min(1),
  }).safeParse(await body(request));
  if (!parsed.success) return json({ error: "Choose a branch and at least one valid product." }, { status: 400 });
  const db = getDb();
  const [duplicate] = await db.select({ id: orders.id, orderNumber: orders.orderNumber, total: orders.total, paymentStatus: orders.paymentStatus }).from(orders).where(eq(orders.checkoutToken, parsed.data.checkoutToken)).limit(1);
  if (duplicate) return json({ ok: true, id: duplicate.id, orderNumber: duplicate.orderNumber, total: Number(duplicate.total), paymentStatus: duplicate.paymentStatus, duplicate: true });
  const [branch] = await db.select({ id: branches.id, code: branches.code }).from(branches).where(and(eq(branches.id, parsed.data.branchId), eq(branches.isActive, true))).limit(1);
  if (!branch) return json({ error: "Choose an active branch." }, { status: 400 });
  if (auth.session.role === "STAFF" && auth.session.homeBranchId !== branch.id) return json({ error: "POS is limited to your assigned shop." }, { status: 403 });
  const grouped = new Map<number, number>();
  for (const item of parsed.data.items) grouped.set(item.productId, (grouped.get(item.productId) || 0) + item.quantity);
  const itemList = [...grouped].map(([productId, quantity]) => ({ productId, quantity }));
  const catalog = await db.select().from(products).where(and(inArray(products.id, itemList.map((item) => item.productId)), eq(products.isActive, true)));
  if (catalog.length !== itemList.length) return json({ error: "One or more products are unavailable." }, { status: 409 });
  const subtotal = itemList.reduce((sum, item) => { const product = catalog.find((entry) => entry.id === item.productId)!; return sum + Number(product.discountPrice ?? product.price) * item.quantity; }, 0);
  if (parsed.data.paymentMethod === "MPESA_EXPRESS" && !Number.isInteger(subtotal)) return json({ error: "M-Pesa Express requires a whole-shilling total. Choose cash or manual M-Pesa." }, { status: 409 });
  const [paymentSettings] = await db.select({ posCashEnabled: siteSettings.posCashEnabled, posMpesaEnabled: siteSettings.posMpesaEnabled, posManualEnabled: siteSettings.posManualEnabled, mpesaTillNumber: siteSettings.mpesaTillNumber }).from(siteSettings).limit(1);
  if (parsed.data.paymentMethod === "CASH" && paymentSettings?.posCashEnabled === false) return json({ error: "Cash payment is disabled in settings." }, { status: 409 });
  if (parsed.data.paymentMethod === "MPESA_EXPRESS" && (!paymentSettings?.posMpesaEnabled || !mpesaConfiguration())) return json({ error: "M-Pesa Express is unavailable. Choose cash or manual M-Pesa." }, { status: 409 });
  if (parsed.data.paymentMethod === "MANUAL_MPESA" && (!paymentSettings?.posManualEnabled || !paymentSettings.mpesaTillNumber)) return json({ error: "Manual M-Pesa is unavailable." }, { status: 409 });
  const manualReceipt = null;
  try {
    const result = await db.transaction(async (tx) => {
      const stock = await tx.select().from(branchInventory).where(and(eq(branchInventory.branchId, branch.id), inArray(branchInventory.productId, itemList.map((item) => item.productId)))).for("update");
      for (const item of itemList) {
        const record = stock.find((row) => row.productId === item.productId);
        if (!record || record.quantityAvailable - record.quantityReserved < item.quantity) {
          const product = catalog.find((entry) => entry.id === item.productId)!;
          throw new Error(`Insufficient stock for ${product.name}.`);
        }
      }
      const paidCash = parsed.data.paymentMethod === "CASH";
      const temporaryOrderNumber = `TMP-${randomUUID().replaceAll("-", "").slice(0, 20).toUpperCase()}`;
      const [created] = await tx.insert(orders).values({ orderNumber: temporaryOrderNumber, checkoutToken: parsed.data.checkoutToken, customerName: parsed.data.customerName || "Walk-in customer", phone: parsed.data.phone || parsed.data.billingPhone || "Walk-in", email: parsed.data.email || null, fulfilmentMethod: "PICKUP", status: paidCash ? "COMPLETED" : "NEW", paymentStatus: paidCash ? "PAID" : "PENDING", paymentMethod: parsed.data.paymentMethod, paymentReference: null, amountPaid: paidCash ? subtotal.toFixed(2) : "0", subtotal: subtotal.toFixed(2), deliveryFee: "0", discount: "0", total: subtotal.toFixed(2), suggestedBranchId: branch.id });
      const orderNumber = healthfieldOrderNumber(branch.code, created.insertId);
      const cashReference = paidCash ? `CASH-${orderNumber}` : null;
      await tx.update(orders).set({ orderNumber, paymentReference: manualReceipt || cashReference }).where(eq(orders.id, created.insertId));
      const insertedItems: Array<{ id: number; productId: number; quantity: number }> = [];
      for (const item of itemList) {
        const product = catalog.find((entry) => entry.id === item.productId)!;
        const unitPrice = Number(product.discountPrice ?? product.price);
        const [createdItem] = await tx.insert(orderItems).values({ orderId: created.insertId, productId: product.id, productName: product.name, quantity: item.quantity, unitPrice: unitPrice.toFixed(2), lineTotal: (unitPrice * item.quantity).toFixed(2), unitCost: product.costPrice ?? null });
        insertedItems.push({ id: createdItem.insertId, productId: item.productId, quantity: item.quantity });
      }
      for (const item of insertedItems) {
        const record = stock.find((row) => row.productId === item.productId)!;
        await tx.update(branchInventory).set({ quantityAvailable: paidCash ? record.quantityAvailable - item.quantity : record.quantityAvailable, quantityReserved: paidCash ? record.quantityReserved : record.quantityReserved + item.quantity, updatedBy: auth.session.userId }).where(eq(branchInventory.id, record.id));
        await tx.insert(orderItemFulfilments).values({ orderItemId: item.id, branchId: branch.id, handledBy: auth.session.userId, quantityReserved: paidCash ? 0 : item.quantity, quantityPacked: paidCash ? item.quantity : 0, status: paidCash ? "READY" : "RESERVED" });
      }
      const [payment] = await tx.insert(paymentTransactions).values({ orderId: created.insertId, method: parsed.data.paymentMethod, channel: "POS", status: paidCash ? "PAID" : parsed.data.paymentMethod === "MANUAL_MPESA" ? "PENDING" : "INITIATED", amount: subtotal.toFixed(2), phone: parsed.data.billingPhone || parsed.data.phone || null, receiptNumber: cashReference, manualMessage: null, verifiedAt: paidCash ? new Date() : null, reviewedBy: paidCash ? auth.session.userId : null, reviewedAt: paidCash ? new Date() : null });
      await tx.insert(activityLogs).values({ actorId: auth.session.userId, action: paidCash ? "WALK_IN_SALE" : "WALK_IN_PAYMENT_STARTED", entityType: "order", entityId: String(created.insertId), metadata: { branchId: branch.id, total: subtotal, itemCount: itemList.length, paymentMethod: parsed.data.paymentMethod } });
      return { orderId: created.insertId, paymentId: payment.insertId, orderNumber };
    });
    const orderNumber = result.orderNumber;
    if (parsed.data.paymentMethod === "CASH") {
      queuePaidOrderNotification(result.orderId);
      // The counter sale is settled and handed over, so the customer gets the closing
      // confirmation rather than an order-received message promising a later update.
      queueOrderSms(result.orderId, "POS_SALE_COMPLETE");
      return json({ ok: true, paid: true, paymentStatus: "PAID", id: result.orderId, orderNumber, total: subtotal }, { status: 201 });
    }
    let paymentStatus: "PENDING" | "FAILED" | "PAID" = "PENDING";
    let message = parsed.data.paymentMethod === "MANUAL_MPESA" ? "Checking the till payment." : "Check the customer's phone for the M-Pesa prompt.";
    if (parsed.data.paymentMethod === "MANUAL_MPESA") {
      // Customers routinely pay while the basket is still being rung up, so the money
      // is often already waiting by the time the sale exists. Matching here completes
      // it on the spot instead of making the seller wait for the first poll.
      const matched = await reconcileManualPaymentFromIncoming(result.paymentId);
      if (matched.paid) {
        paymentStatus = "PAID";
        message = "Till payment matched. The sale is complete.";
      }
    }
    if (parsed.data.paymentMethod === "MPESA_EXPRESS") {
      try {
        const stk = await initiateStkPush({ orderNumber, phone: parsed.data.billingPhone || parsed.data.phone || "", amount: subtotal });
        await db.update(paymentTransactions).set({ status: "PENDING", checkoutRequestId: stk.checkoutRequestId, merchantRequestId: stk.merchantRequestId, phone: stk.phone, resultDescription: stk.customerMessage, providerPayload: stk.providerPayload }).where(eq(paymentTransactions.id, result.paymentId));
        await replayStoredStkCallback(stk.checkoutRequestId);
        message = stk.customerMessage;
      } catch (error) {
        paymentStatus = "FAILED";
        message = error instanceof Error ? error.message : "M-Pesa Express could not start.";
        await db.update(paymentTransactions).set({ status: "FAILED", resultDescription: message }).where(eq(paymentTransactions.id, result.paymentId));
        await db.update(orders).set({ paymentStatus: "FAILED" }).where(eq(orders.id, result.orderId));
      }
    }
    return json({ ok: true, paid: paymentStatus === "PAID", paymentStatus, id: result.orderId, checkoutToken: parsed.data.checkoutToken, orderNumber, total: subtotal, message }, { status: paymentStatus === "PAID" ? 201 : 202 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Walk-in sale could not be completed.";
    console.error("Walk-in sale failed", error);
    return json({ error: message }, { status: message.startsWith("Insufficient stock") ? 409 : 500 });
  }
}

type DatabaseTransaction = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];

/**
 * Applies the optional stock line from the product form.
 *
 * Product editing already requires an administrator, so this does not re-check the
 * inventory permission; it does write the same activity entry the inventory screen
 * does, so a stock change made here is just as traceable as one made there.
 *
 * Absent or null means "leave stock alone" — the field is optional and a product must
 * save without it.
 */
type ProductStockEntry = { branchId: number; quantityAvailable: number; reorderLevel?: number };

/**
 * Writes stock for one shop, or for every shop the caller sent.
 *
 * The product form used to make you pick a single shop from a dropdown, which meant
 * three shops took three saves and no way to see the other two while typing. It now
 * sends a row per shop, so this takes a list; a lone entry is still accepted because
 * other callers have no reason to change.
 */
async function applyProductStock(
  tx: DatabaseTransaction,
  productId: number,
  actorId: number,
  stock: ProductStockEntry | ProductStockEntry[] | null | undefined,
) {
  if (!stock) return;
  if (Array.isArray(stock)) {
    for (const entry of stock) await applyProductStock(tx, productId, actorId, entry);
    return;
  }
  const [existing] = await tx.select({ id: branchInventory.id, reorderLevel: branchInventory.reorderLevel })
    .from(branchInventory)
    .where(and(eq(branchInventory.branchId, stock.branchId), eq(branchInventory.productId, productId)))
    .limit(1);
  const reorderLevel = stock.reorderLevel ?? existing?.reorderLevel ?? 5;
  if (existing) {
    await tx.update(branchInventory)
      .set({ quantityAvailable: stock.quantityAvailable, reorderLevel, updatedBy: actorId })
      .where(eq(branchInventory.id, existing.id));
  } else {
    await tx.insert(branchInventory).values({ branchId: stock.branchId, productId, quantityAvailable: stock.quantityAvailable, quantityReserved: 0, reorderLevel, updatedBy: actorId });
  }
  await tx.insert(activityLogs).values({
    actorId, action: "INVENTORY_UPDATED", entityType: "branch_inventory",
    entityId: String(existing?.id ?? productId),
    metadata: { branchId: stock.branchId, productId, quantityAvailable: stock.quantityAvailable, via: "product-form" },
  });
}

/**
 * Buying prices for a set of products, keyed by id.
 *
 * Order lines snapshot the cost in force when they sold, so a later change of supplier
 * cannot rewrite a profit report that has already been sent. Read outside the writing
 * transaction because it is reference data, not part of what is being written.
 */
async function productCosts(ids: Array<number | null | undefined>) {
  const unique = [...new Set(ids.filter((id): id is number => Number.isInteger(id) && Number(id) > 0))];
  if (!unique.length) return new Map<number, string>();
  const rows = await getDb().select({ id: products.id, costPrice: products.costPrice }).from(products).where(inArray(products.id, unique));
  return new Map(rows.flatMap((row) => (row.costPrice == null ? [] : [[row.id, row.costPrice] as const])));
}

const stockEntrySchema = z.object({ branchId: z.coerce.number().int().positive(), quantityAvailable: z.coerce.number().int().nonnegative().max(1_000_000), reorderLevel: z.coerce.number().int().nonnegative().optional() });
const productStockSchema = z.union([stockEntrySchema, z.array(stockEntrySchema).max(50)]).nullable().optional();

/**
 * A text field that is allowed to be empty.
 *
 * An empty box on the product form arrives as null just as readily as it arrives as ""
 * or not at all — a blank barcode, a product saved before any image is chosen. All three
 * mean the same thing here, so all three become "": rejecting null only produced
 * "expected string, received null" against a form the person had filled in correctly.
 */
const optionalText = (max: number) => z.string().trim().max(max).nullish().transform((value) => value ?? "");

const productSchema = z.object({
  categoryId: z.coerce.number().int().positive(), name: z.string().trim().min(2).max(220), brand: optionalText(150),
  barcode: optionalText(100),
  shortDescription: optionalText(500), imageUrl: optionalText(500),
  description: optionalText(10000),
  usageInformation: optionalText(10000), warnings: optionalText(10000), storageInformation: optionalText(10000),
  price: z.coerce.number().nonnegative(), discountPrice: z.coerce.number().nonnegative().nullable().optional(), costPrice: z.coerce.number().nonnegative().nullable().optional(), packSize: optionalText(100),
  prescriptionRequired: z.coerce.boolean().default(false), searchOnly: z.coerce.boolean().default(false), isFeatured: z.coerce.boolean().default(false), conditionIds: z.array(z.coerce.number().int().positive()).optional().default([]),
  // A new product saved from the draft button must land switched off, exactly as the
  // same button does when the product already exists.
  isActive: z.boolean().optional().default(true),
  stock: productStockSchema,
});

/** Thrown when something switched off is starred; turned into a 400 by the handlers. */
class FeaturedInactiveError extends Error {
  constructor(public productName: string) {
    super(`${productName} is not on sale, so it cannot be featured. Set it active first.`);
  }
}

/** Featured is advertising, which prescription-only and search-only products never are. */
class FeaturedHiddenError extends Error {
  constructor(public productName: string) {
    super(`${productName} is prescription-only or search-only, so it cannot be featured.`);
  }
}

/**
 * Keeps the featured shelf at its limit (lib/featured-products).
 *
 * Featuring is a fixed number of slots, not a flag anyone can set on as many products
 * as they like — an open-ended list made "featured first" meaningless on the storefront.
 * Starring an eleventh product pushes off whichever has been featured the longest, and
 * this runs inside the caller's transaction so the shelf is never briefly eleven deep.
 *
 * Returns the products that lost their star, so the screen that made the change can say
 * which ones they were instead of leaving someone to notice later.
 */
async function applyFeatured(
  tx: Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0],
  productId: number,
  isFeatured: boolean | undefined,
) {
  if (isFeatured === undefined) return [] as Array<{ id: number; name: string }>;
  if (!isFeatured) {
    await tx.update(products).set({ isFeatured: false, featuredAt: null }).where(eq(products.id, productId));
    return [] as Array<{ id: number; name: string }>;
  }
  // A product that is not on sale cannot appear on the homepage, so featuring one would
  // do nothing except hold one of the ten places against a product that could have used
  // it. Checked here, inside the transaction, so it holds however the star was pressed.
  const [target] = await tx
    .select({ isActive: products.isActive, name: products.name, prescriptionRequired: products.prescriptionRequired, searchOnly: products.searchOnly })
    .from(products)
    .where(eq(products.id, productId))
    .limit(1);
  if (!target?.isActive) throw new FeaturedInactiveError(target?.name || "That product");
  if (target.prescriptionRequired || target.searchOnly) throw new FeaturedHiddenError(target.name);
  const shelf = await tx
    .select({ id: products.id, name: products.name, featuredAt: products.featuredAt })
    .from(products)
    .where(eq(products.isFeatured, true));
  const evictedIds = featuredEvictions(shelf, productId);
  if (evictedIds.length) {
    await tx.update(products).set({ isFeatured: false, featuredAt: null }).where(inArray(products.id, evictedIds));
  }
  // An edit that merely re-saves an already-featured product must not restart its age,
  // or nothing would ever reach the front of the eviction queue.
  const alreadyFeatured = shelf.some((row) => row.id === productId);
  await tx
    .update(products)
    .set({ isFeatured: true, featuredAt: alreadyFeatured ? undefined : new Date() })
    .where(eq(products.id, productId));
  const evicted = new Set(evictedIds);
  return shelf.filter((row) => evicted.has(row.id)).map((row) => ({ id: row.id, name: row.name }));
}

/**
 * The fields that belong to a product rather than to one of its options.
 *
 * A product with options is several rows, one per option, and these fields are held on
 * every one of them. Editing any of them from any option's form updates them across the
 * whole product — otherwise the storefront showed whichever option's copy it happened to
 * read, and an edit made on one option looked as though it had not saved.
 */
const SHARED_PRODUCT_FIELDS = [
  "categoryId",
  "brand",
  "shortDescription",
  "description",
  "usageInformation",
  "warnings",
  "storageInformation",
  "prescriptionRequired",
  "searchOnly",
] as const;

/** The product a row belongs to: its lead's id, and every row of it, lead first. */
async function productGroupOf(db: ReturnType<typeof getDb>, id: number) {
  const [row] = await db
    .select({ id: products.id, variantOf: products.variantOf, variantLabel: products.variantLabel })
    .from(products)
    .where(eq(products.id, id))
    .limit(1);
  if (!row) return null;
  const leadId = row.variantOf ?? row.id;
  const rows = await db
    .select({
      id: products.id,
      name: products.name,
      groupName: products.groupName,
      variantOf: products.variantOf,
      variantLabel: products.variantLabel,
      variantName: products.variantName,
      variantOrder: products.variantOrder,
    })
    .from(products)
    .where(or(eq(products.id, leadId), eq(products.variantOf, leadId)))
    .orderBy(asc(products.variantOrder), asc(products.id));
  return { row, leadId, rows, hasOptions: rows.length > 1 };
}

/**
 * A product's label-free name from whatever was typed into its title.
 *
 * Forms used to show an option's stored name, "Femella Panty Liners — Wrapped", so a title
 * saved from one of those still carries the label; it is taken off rather than doubled.
 */
function productBaseName(typed: string, label: string | null) {
  const name = typed.trim();
  const suffix = label ? ` — ${label}` : "";
  return suffix && name.endsWith(suffix) ? name.slice(0, -suffix.length).trim() : name;
}

/** Product rows shaped the way the admin product table holds them. */
async function adminProductRows(db: ReturnType<typeof getDb>, ids: number[], showsCost: boolean) {
  if (!ids.length) return [];
  const rows = await db
    .select()
    .from(products)
    .where(inArray(products.id, ids))
    .orderBy(asc(products.variantOrder), asc(products.id));
  const links = await db
    .select({ productId: productHealthConditions.productId, conditionId: productHealthConditions.conditionId })
    .from(productHealthConditions)
    .where(inArray(productHealthConditions.productId, ids));
  return rows.map((product) => ({
    ...product,
    // Buying prices leave the server only for the owner. Stripping them in the browser
    // would still have shipped the figures to it.
    costPrice: showsCost ? product.costPrice : null,
    costPriceEstimated: showsCost ? product.costPriceEstimated : false,
    imageUrl: publicImageUrl(product.imageUrl),
    price: Number(product.price),
    discountPrice: product.discountPrice === null ? null : Number(product.discountPrice),
    conditionIds: links.filter((link) => link.productId === product.id).map((link) => link.conditionId),
  }));
}

/**
 * Deletes products outright, and everything that exists only because of them.
 *
 * Deleting used to clear three tables and then fail on whichever of the others still
 * pointed at the product — its stock receipts, its batches, an offer it was in, a blog
 * link, or its own options — so a product the shop had ever received stock for could not
 * be deleted at all, and simply stayed in the list.
 *
 * What is removed: stock levels, stock receipt lines and batches, offer membership, blog
 * links, promotional banners, reviews and health-condition links. What is kept: past
 * order and prescription lines. Those keep the name and price they were sold at and only
 * lose their link to the product, so sales, receipts and reports stay correct. A supplier
 * receipt keeps its recorded total.
 *
 * Deleting the lead of a product with options hands the lead to the next option, and a
 * product left with a single option becomes an ordinary product again under its own name.
 */
async function deleteProducts(
  tx: Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0],
  ids: number[],
  group: NonNullable<Awaited<ReturnType<typeof productGroupOf>>>,
) {
  await tx.delete(offerItems).where(inArray(offerItems.productId, ids));
  await tx.delete(blogPostProducts).where(inArray(blogPostProducts.productId, ids));
  await tx.delete(promotionalBanners).where(inArray(promotionalBanners.productId, ids));
  await tx.delete(productReviews).where(inArray(productReviews.productId, ids));
  await tx.delete(productHealthConditions).where(inArray(productHealthConditions.productId, ids));
  await tx.delete(branchInventory).where(inArray(branchInventory.productId, ids));
  // Batches point at receipt lines, so they go first.
  await tx.delete(productBatches).where(inArray(productBatches.productId, ids));
  await tx.delete(posStockReceiptItems).where(inArray(posStockReceiptItems.productId, ids));

  const deleting = new Set(ids);
  const remaining = group.rows.filter((row) => !deleting.has(row.id));
  const lead = group.rows.find((row) => row.id === group.leadId);
  if (group.hasOptions && remaining.length) {
    const newLead = deleting.has(group.leadId) ? remaining[0] : lead!;
    if (newLead.id !== group.leadId) {
      // The options are pointed at their new lead before the old one is removed; the
      // database will not remove a product that other rows still point at.
      await tx
        .update(products)
        .set({ variantOf: null, variantName: lead?.variantName ?? newLead.variantName })
        .where(eq(products.id, newLead.id));
      const others = remaining.filter((row) => row.id !== newLead.id).map((row) => row.id);
      if (others.length) await tx.update(products).set({ variantOf: newLead.id }).where(inArray(products.id, others));
    }
    if (remaining.length === 1) {
      const only = remaining[0];
      const baseName = (only.groupName || lead?.groupName || only.name).trim();
      await tx
        .update(products)
        .set({ name: baseName, groupName: null, variantLabel: null, variantName: null, variantOrder: 0, variantOf: null })
        .where(eq(products.id, only.id));
    }
  }
  // Options before their lead, for the same reason.
  const options = ids.filter((id) => id !== group.leadId);
  if (options.length) await tx.delete(products).where(inArray(products.id, options));
  if (deleting.has(group.leadId)) await tx.delete(products).where(eq(products.id, group.leadId));
  return remaining.map((row) => row.id);
}

const variantRowSchema = z.object({
  id: z.coerce.number().int().positive().optional(),
  label: z.string().trim().min(1).max(80),
  price: z.coerce.number().nonnegative(),
  discountPrice: z.coerce.number().nonnegative().nullable().optional(),
  costPrice: z.coerce.number().nonnegative().nullable().optional(),
  barcode: z.string().trim().max(100).nullable().optional(),
  packSize: z.string().trim().max(100).nullable().optional(),
  imageUrl: z.string().trim().max(500).nullable().optional(),
  isActive: z.boolean().optional().default(true),
  stock: productStockSchema,
});

/**
 * Saves a product's list of options — Blue/Red/Green, 100/200/500 ml.
 *
 * Each option is a product row, because an option is what the shop counts, scans and
 * costs. The row this is called on becomes the lead: it keeps its id, its stock and its
 * order history, and simply gains a label. The rest are its siblings.
 *
 * A row's stored `name` carries its label, so the basket, the snapshotted order line,
 * the till and the receipt are all correct without knowing variants exist; the
 * label-free product name is kept once, on the lead, in `groupName`.
 *
 * Options are never deleted, only switched off. A colour that sold last month is still
 * what that order line points at, and what its cost batch belongs to.
 */
export async function handleProductVariants(request: Request, id: number) {
  if (request.method !== "PUT") return json({ error: "Method not allowed." }, { status: 405 });
  const auth = await requireTeamPermission(request, "PRODUCTS_MANAGE");
  if ("response" in auth) return auth.response;
  const parsed = z
    .object({ optionName: z.string().trim().max(40).optional(), variants: z.array(variantRowSchema).max(40) })
    .safeParse(await body(request));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = issue?.path.join(" ");
    return json({ error: issue ? `${field ? `${field}: ` : ""}${issue.message}` : "Invalid options." }, { status: 400 });
  }
  const db = getDb();
  // A manager can price a product; only the owner decides what it cost. The same rule
  // the single-product update applies, enforced here too — this endpoint writes the same
  // column, and hiding the field in the browser would not have stopped a crafted request.
  const ownerOnly = auth.session.role === "SUPER_ADMIN";
  if (!ownerOnly) for (const row of parsed.data.variants) row.costPrice = undefined;
  // Stock for staff is changed from Inventory, limited to their own shop, never from here.
  if (auth.session.role === "STAFF") for (const row of parsed.data.variants) row.stock = undefined;
  const [target] = await db.select().from(products).where(eq(products.id, id)).limit(1);
  if (!target) return json({ error: "Product not found." }, { status: 404 });
  // Options belong to the lead. Calling this on a sibling edits the whole list, which is
  // what someone who opened that row and pressed "options" means by it.
  const leadId = target.variantOf ?? target.id;
  const [lead] = leadId === target.id ? [target] : await db.select().from(products).where(eq(products.id, leadId)).limit(1);
  if (!lead) return json({ error: "Product not found." }, { status: 404 });
  const baseName = (lead.groupName || lead.name).trim();
  const rows = parsed.data.variants;
  const labels = rows.map((row) => row.label.toLowerCase());
  if (new Set(labels).size !== labels.length) {
    return json({ error: "Two options have the same name. Give each one a different name." }, { status: 400 });
  }
  const existing = await db
    .select({ id: products.id })
    .from(products)
    .where(or(eq(products.id, leadId), eq(products.variantOf, leadId)));
  const known = new Set(existing.map((row) => row.id));
  if (rows.some((row) => row.id && !known.has(row.id))) {
    return json({ error: "One of the options no longer belongs to this product." }, { status: 409 });
  }
  const createdIds = await db.transaction(async (tx) => {
    // Fewer than two options is not a list: the product goes back to being a plain
    // product under its own name, and anything left over is switched off.
    if (rows.length < 2) {
      await tx
        .update(products)
        .set({ name: baseName, groupName: null, variantLabel: null, variantName: null, variantOrder: 0, variantOf: null })
        .where(eq(products.id, leadId));
      const strays = [...known].filter((rowId) => rowId !== leadId);
      if (strays.length) await tx.update(products).set({ isActive: false }).where(inArray(products.id, strays));
      return [] as number[];
    }
    const kept = new Set<number>([leadId]);
    const newIds: number[] = [];
    for (const [index, row] of rows.entries()) {
      const shared = {
        name: `${baseName} — ${row.label}`,
        // Held on every row of the group, not only the lead: a rail of recommendations or
        // a search result may contain one colour and nothing else, and it still has to be
        // able to say which product that colour belongs to.
        groupName: baseName,
        variantLabel: row.label,
        variantOrder: index,
        price: row.price.toString(),
        discountPrice: row.discountPrice == null ? null : row.discountPrice.toString(),
        costPrice: row.costPrice == null ? undefined : row.costPrice.toFixed(2),
        costPriceEstimated: row.costPrice == null ? undefined : false,
        barcode: row.barcode || null,
        packSize: row.packSize || null,
        imageUrl: row.imageUrl === undefined ? undefined : normalizeStoredImageUrl(row.imageUrl),
        isActive: row.isActive,
      };
      // The first row is the lead itself, so the product keeps its id, its stock and
      // every order that already points at it.
      if (index === 0) {
        await tx
          .update(products)
          .set({ ...shared, groupName: baseName, variantName: parsed.data.optionName?.trim() || null, variantOf: null })
          .where(eq(products.id, leadId));
        await applyProductStock(tx, leadId, auth.session.userId, row.stock);
        continue;
      }
      if (row.id && row.id !== leadId && known.has(row.id)) {
        await tx.update(products).set({ ...shared, variantOf: leadId }).where(eq(products.id, row.id));
        await applyProductStock(tx, row.id, auth.session.userId, row.stock);
        kept.add(row.id);
        continue;
      }
      const suffix = `${Date.now().toString(36)}${index}`;
      const slugStem = `${baseName} ${row.label}`
        .toLowerCase()
        .normalize("NFKD")
        .replace(/[̀-ͯ]/g, "")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");
      const [record] = await tx.insert(products).values({
        ...shared,
        // What a variant does not own is the product's, read from the lead. It is copied
        // onto the row because these columns are NOT NULL or are read directly by other
        // screens; the lead stays the only place any of it is edited.
        categoryId: lead.categoryId,
        brand: lead.brand,
        shortDescription: lead.shortDescription,
        description: lead.description,
        usageInformation: lead.usageInformation,
        warnings: lead.warnings,
        storageInformation: lead.storageInformation,
        prescriptionRequired: lead.prescriptionRequired,
        searchOnly: lead.searchOnly,
        // A new option shows the product's picture until it is given its own. A colour
        // usually wants its own photograph, but an empty frame on the storefront while
        // nobody has uploaded one yet is worse than showing the product it belongs to.
        imageUrl: row.imageUrl === undefined ? lead.imageUrl : normalizeStoredImageUrl(row.imageUrl),
        slug: `${slugStem}-${suffix}`,
        sku: `HF-${suffix.toUpperCase()}`,
        costPriceEstimated: row.costPrice == null,
        variantOf: leadId,
      });
      const conditions = await tx
        .select({ conditionId: productHealthConditions.conditionId })
        .from(productHealthConditions)
        .where(eq(productHealthConditions.productId, leadId));
      if (conditions.length) {
        await tx.insert(productHealthConditions).values(
          conditions.map((condition) => ({ productId: record.insertId, conditionId: condition.conditionId })),
        );
      }
      const stores = await tx.select({ id: branches.id }).from(branches).where(eq(branches.isActive, true));
      if (stores.length) {
        await tx.insert(branchInventory).values(
          stores.map((store) => ({ branchId: store.id, productId: record.insertId, quantityAvailable: 0, quantityReserved: 0, reorderLevel: 5, updatedBy: auth.session.userId })),
        );
      }
      await applyProductStock(tx, record.insertId, auth.session.userId, row.stock);
      kept.add(record.insertId);
      newIds.push(record.insertId);
    }
    const dropped = [...known].filter((rowId) => !kept.has(rowId));
    if (dropped.length) await tx.update(products).set({ isActive: false }).where(inArray(products.id, dropped));
    return newIds;
  });
  const savedIds = await db
    .select({ id: products.id })
    .from(products)
    .where(or(eq(products.id, leadId), eq(products.variantOf, leadId)));
  return json({
    ok: true,
    leadId,
    created: createdIds,
    products: await adminProductRows(db, savedIds.map((row) => row.id), ownerOnly),
  });
}

export async function handleProducts(request: Request, id?: number) {
  const db = getDb();
  if (request.method === "GET" && !id) {
    return json({ products: (await db.select().from(products).where(eq(products.isActive, true)).orderBy(desc(products.isFeatured), desc(products.createdAt))).map((product) => ({ ...product, imageUrl: publicImageUrl(product.imageUrl) })) }, { headers: { "Cache-Control": "public, max-age=60" } });
  }
  // Administrators, and staff granted PRODUCTS_MANAGE. Staff product managers edit the catalogue only:
  // buying prices stay with the owner (below), deleting stays with administrators, and stock is left
  // to Inventory, where a staff member's rights are limited to their own shop.
  const auth = await requireTeamPermission(request, "PRODUCTS_MANAGE");
  if ("response" in auth) return auth.response;
  const administrator = auth.session.role === "ADMIN" || auth.session.role === "SUPER_ADMIN";
  if (request.method === "POST" && !id) {
    const parsed = productSchema.safeParse(await body(request));
    if (!parsed.success) {
      // Naming the field turns "expected string, received null" into something the
      // person at the counter can act on without reading the server log.
      const issue = parsed.error.issues[0];
      const field = issue?.path.join(" ");
      return json({ error: issue ? `${field ? `${field}: ` : ""}${issue.message}` : "Invalid product." }, { status: 400 });
    }
    const values = parsed.data;
    // A manager can price a product; only the owner decides what it cost.
    if (auth.session.role !== "SUPER_ADMIN") values.costPrice = undefined;
    if (values.discountPrice !== null && values.discountPrice !== undefined && values.discountPrice > values.price) return json({ error: "The selling price cannot be higher than the regular price." }, { status: 400 });
    // Equal prices are not a discount, they are one price typed twice — which is what
    // pricing straight off a buying price produces.
    if (values.discountPrice === values.price) values.discountPrice = null;
    if (values.barcode) {
      const [duplicate] = await db.select({ id: products.id }).from(products).where(eq(products.barcode, values.barcode)).limit(1);
      if (duplicate) return json({ error: "That barcode or QR code is already assigned to another product." }, { status: 409 });
    }
    const suffix = Date.now().toString(36);
    const generatedSku = `HF-${suffix.toUpperCase()}`;
    const baseSlug = values.name.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    let evicted: Array<{ id: number; name: string }> = [];
    try {
    const created = await db.transaction(async (tx) => {
      const [record] = await tx.insert(products).values({ categoryId: values.categoryId, name: values.name, slug: `${baseSlug}-${suffix}`, sku: generatedSku, barcode: values.barcode || null, brand: values.brand || null, shortDescription: values.shortDescription || null, description: values.description || null, usageInformation: values.usageInformation || null, warnings: values.warnings || null, storageInformation: values.storageInformation || null, imageUrl: normalizeStoredImageUrl(values.imageUrl), discountPrice: values.discountPrice?.toString() ?? null, price: values.price.toString(), costPrice: values.costPrice == null ? null : values.costPrice.toFixed(2), costPriceEstimated: values.costPrice == null, packSize: values.packSize || null, prescriptionRequired: values.prescriptionRequired, searchOnly: values.searchOnly, isFeatured: false, isActive: values.isActive });
      // Featuring is applied through the shelf rule rather than written straight in,
      // so a new product starred on creation evicts the oldest just like any other.
      evicted = await applyFeatured(tx, record.insertId, values.isFeatured || undefined);
      if (values.conditionIds.length) await tx.insert(productHealthConditions).values(values.conditionIds.map((conditionId) => ({ productId: record.insertId, conditionId })));
      const stores = await tx.select({ id: branches.id }).from(branches).where(eq(branches.isActive, true));
      if (stores.length) await tx.insert(branchInventory).values(stores.map((store) => ({ branchId: store.id, productId: record.insertId, quantityAvailable: 0, quantityReserved: 0, reorderLevel: 5, updatedBy: auth.session.userId })));
      await applyProductStock(tx, record.insertId, auth.session.userId, administrator ? values.stock : undefined);
      return record;
    });
    return json({ ok: true, id: created.insertId, sku: generatedSku, unfeatured: evicted }, { status: 201 });
    } catch (error) {
      if (error instanceof FeaturedInactiveError || error instanceof FeaturedHiddenError) return json({ error: error.message }, { status: 400 });
      throw error;
    }
  }
  if (!id || !Number.isInteger(id)) return json({ error: "Invalid product." }, { status: 400 });
  if (request.method === "DELETE") {
    if (!administrator) return json({ error: "Only an administrator can delete a product. Switch it off instead, so it stops showing in the shop." }, { status: 403 });
    const url = new URL(request.url);
    const group = await productGroupOf(db, id);
    if (!group) return json({ error: "That product no longer exists." }, { status: 404 });
    // scope=group deletes a product together with all of its options.
    const ids = url.searchParams.get("scope") === "group" ? group.rows.map((row) => row.id) : [id];
    const count = async (table: typeof orderItems | typeof posStockReceiptItems | typeof productBatches | typeof offerItems | typeof blogPostProducts | typeof promotionalBanners) => {
      const [row] = await db.select({ n: sql<number>`count(*)` }).from(table).where(inArray(table.productId, ids));
      return Number(row?.n ?? 0);
    };
    const [orderLines, stockReceiptLines, batches, offers, blogLinks, banners] = await Promise.all([
      count(orderItems), count(posStockReceiptItems), count(productBatches), count(offerItems), count(blogPostProducts), count(promotionalBanners),
    ]);
    const summary = { products: ids.length, keeps: { orderLines }, removes: { stockReceiptLines, batches, offers, blogLinks, banners } };
    // preview=1 reports what a delete would take with it, so the screen can say so before
    // anything is removed. Nothing is written.
    if (url.searchParams.get("preview") === "1") return json({ ok: true, preview: true, ...summary });
    try {
      const remainingIds = await db.transaction((tx) => deleteProducts(tx, ids, group));
      // Deleting an option can hand the lead to another option, or turn a product left
      // with one option back into an ordinary product; the table is sent what it now is.
      return json({ ok: true, deleted: ids, ...summary, products: await adminProductRows(db, remainingIds, auth.session.role === "SUPER_ADMIN") });
    } catch (error) {
      console.error("[products.delete]", { id, ids, message: error instanceof Error ? error.message : String(error) });
      return json({ error: "The product could not be deleted. Nothing was removed." }, { status: 409 });
    }
  }
  if (request.method === "PATCH") {
    const parsed = z.object({ name: z.string().trim().min(2).max(220).optional(), categoryId: z.coerce.number().int().positive().optional(), barcode: z.string().trim().max(100).nullable().optional(), brand: z.string().trim().max(150).nullable().optional(), shortDescription: z.string().trim().max(500).nullable().optional(), description: z.string().trim().max(10000).nullable().optional(), usageInformation: z.string().trim().max(10000).nullable().optional(), warnings: z.string().trim().max(10000).nullable().optional(), storageInformation: z.string().trim().max(10000).nullable().optional(), packSize: z.string().trim().max(100).nullable().optional(), price: z.coerce.number().nonnegative().optional(), discountPrice: z.coerce.number().nonnegative().nullable().optional(), costPrice: z.coerce.number().nonnegative().nullable().optional(), imageUrl: z.string().trim().max(500).nullable().optional(), prescriptionRequired: z.boolean().optional(), searchOnly: z.boolean().optional(), isFeatured: z.boolean().optional(), isActive: z.boolean().optional(), conditionIds: z.array(z.coerce.number().int().positive()).optional(), stock: productStockSchema }).safeParse(await body(request));
    if (!parsed.success) return json({ error: "Invalid product update." }, { status: 400 });
    if (auth.session.role !== "SUPER_ADMIN") parsed.data.costPrice = undefined;
    if (parsed.data.price !== undefined && parsed.data.discountPrice !== null && parsed.data.discountPrice !== undefined && parsed.data.discountPrice > parsed.data.price) return json({ error: "The selling price cannot be higher than the regular price." }, { status: 400 });
    if (parsed.data.price !== undefined && parsed.data.discountPrice === parsed.data.price) parsed.data.discountPrice = null;
    if (parsed.data.barcode) {
      const [duplicate] = await db.select({ id: products.id }).from(products).where(and(eq(products.barcode, parsed.data.barcode), ne(products.id, id))).limit(1);
      if (duplicate) return json({ error: "That barcode or QR code is already assigned to another product." }, { status: 409 });
    }
    const { conditionIds, stock, isFeatured, ...update } = parsed.data;
    const group = await productGroupOf(db, id);
    if (!group) return json({ error: "That product no longer exists." }, { status: 404 });
    // A product with options is several rows. Its title and its shared details are the
    // product's, so they are written to every option; price, stock, barcode, pack size,
    // picture and on-sale stay with the option being edited.
    let renameTo: string | undefined;
    const shared: Record<string, unknown> = {};
    if (group.hasOptions) {
      if (update.name !== undefined) renameTo = productBaseName(update.name, group.row.variantLabel);
      delete (update as { name?: string }).name;
      for (const field of SHARED_PRODUCT_FIELDS) {
        if (update[field] !== undefined) {
          shared[field] = update[field];
          delete (update as Record<string, unknown>)[field];
        }
      }
    }
    let evicted: Array<{ id: number; name: string }> = [];
    const normalized = { ...update, imageUrl: parsed.data.imageUrl === undefined ? undefined : normalizeStoredImageUrl(parsed.data.imageUrl) };
    const columns = {
      ...normalized,
      price: parsed.data.price?.toString(),
      discountPrice: parsed.data.discountPrice === null ? null : parsed.data.discountPrice?.toString(),
      costPrice: parsed.data.costPrice === undefined ? undefined : parsed.data.costPrice === null ? null : parsed.data.costPrice.toFixed(2),
      // A buying price someone typed is confirmed; that is what takes the row off the
      // estimated list the profit report counts.
      costPriceEstimated: parsed.data.costPrice === undefined ? undefined : parsed.data.costPrice === null,
    };
    // Featuring is applied separately, below, so a request that only stars a product
    // leaves nothing here to write — and an UPDATE with no columns is an error, not a
    // no-op. This is what the star in the product table sends.
    const hasColumns = Object.values(columns).some((value) => value !== undefined);
    try {
    await db.transaction(async (tx) => {
      if (hasColumns) await tx.update(products).set(columns).where(eq(products.id, id));
      const groupIds = group.hasOptions ? group.rows.map((row) => row.id) : [id];
      // Written before the shelf is touched, so featuring is judged against the product
      // as this save leaves it rather than as it was.
      if (Object.keys(shared).length) await tx.update(products).set(shared).where(inArray(products.id, groupIds));
      // Featured is not written with the rest of the fields: it is a shelf with a fixed
      // number of places, and putting a product on it can take another one off. Taking a
      // product off sale, or hiding it from listings, also takes its star, so a product
      // that cannot be shown never holds a place on the shelf.
      const losesStar = parsed.data.isActive === false || parsed.data.prescriptionRequired === true || parsed.data.searchOnly === true;
      evicted = await applyFeatured(tx, id, losesStar ? false : isFeatured);
      await applyProductStock(tx, id, auth.session.userId, administrator ? stock : undefined);
      if (renameTo) {
        // The label-free title on every option, and each option's full name rebuilt from it.
        for (const row of group.rows) {
          await tx
            .update(products)
            .set({ groupName: renameTo, name: row.variantLabel ? `${renameTo} — ${row.variantLabel}` : renameTo })
            .where(eq(products.id, row.id));
        }
      }
      if (conditionIds) {
        await tx.delete(productHealthConditions).where(inArray(productHealthConditions.productId, groupIds));
        if (conditionIds.length) {
          await tx.insert(productHealthConditions).values(
            groupIds.flatMap((productId) => conditionIds.map((conditionId) => ({ productId, conditionId }))),
          );
        }
      }
    });
    } catch (error) {
      if (error instanceof FeaturedInactiveError || error instanceof FeaturedHiddenError) return json({ error: error.message }, { status: 400 });
      throw error;
    }
    // A product with options changed across all of its rows, so the table is sent them all.
    const changed = group.hasOptions ? await adminProductRows(db, group.rows.map((row) => row.id), auth.session.role === "SUPER_ADMIN") : undefined;
    return json({ ok: true, unfeatured: evicted, products: changed });
  }
  return json({ error: "Method not allowed." }, { status: 405 });
}

/**
 * Saves a page of the bulk product editor in one transaction.
 *
 * Everything is validated before anything is written, and the whole page lands or none
 * of it does: a hundred rows half-applied is worse than a hundred rows rejected, because
 * nobody can tell afterwards which half took. Rows arrive already filtered to the ones
 * that were actually edited, so an untouched row cannot be overwritten by a stale value
 * the browser happened to be holding.
 */
export async function handleProductsBulk(request: Request) {
  // Owner only. The table carries buying prices, which is the shop's margin laid out
  // in one screen — the same reason the profit card is not shown to managers.
  const auth = await requireSession(request, ["SUPER_ADMIN"]);
  if ("response" in auth) return auth.response;
  if (request.method !== "POST") return json({ error: "Method not allowed." }, { status: 405 });
  const parsed = z.object({
    rows: z.array(z.object({
      id: z.coerce.number().int().positive(),
      name: z.string().trim().min(2).max(220).optional(),
      costPrice: z.coerce.number().nonnegative().nullable().optional(),
      price: z.coerce.number().nonnegative().optional(),
      discountPrice: z.coerce.number().nonnegative().nullable().optional(),
      stock: z.array(stockEntrySchema).max(50).optional(),
    })).min(1).max(200),
  }).safeParse(await body(request));
  if (!parsed.success) return json({ error: "Some rows could not be read. Check the changed figures and try again." }, { status: 400 });

  const rows = parsed.data.rows;
  const ids = [...new Set(rows.map((row) => row.id))];
  if (ids.length !== rows.length) return json({ error: "The same product appears twice in this save." }, { status: 400 });
  const db = getDb();
  const existing = await db.select({ id: products.id, price: products.price, discountPrice: products.discountPrice }).from(products).where(inArray(products.id, ids));
  const known = new Map(existing.map((row) => [row.id, row]));

  // Validated as a set first, naming the row rather than failing anonymously halfway.
  for (const row of rows) {
    const current = known.get(row.id);
    if (!current) return json({ error: `Product ${row.id} no longer exists. Reload the page and try again.` }, { status: 409 });
    const price = row.price ?? Number(current.price);
    const selling = row.discountPrice === undefined ? (current.discountPrice === null ? null : Number(current.discountPrice)) : row.discountPrice;
    if (selling !== null && selling > price) return json({ error: `${row.name || `Product ${row.id}`}: the selling price cannot be higher than the crossed-out price.` }, { status: 400 });
  }

  await db.transaction(async (tx) => {
    for (const row of rows) {
      const current = known.get(row.id)!;
      const price = row.price ?? Number(current.price);
      const selling = row.discountPrice === undefined ? undefined : row.discountPrice;
      await tx.update(products).set({
        name: row.name,
        price: row.price === undefined ? undefined : row.price.toFixed(2),
        // Equal prices are one price typed twice, not a discount worth crossing out.
        discountPrice: selling === undefined ? undefined : selling === null || selling === price ? null : selling.toFixed(2),
        costPrice: row.costPrice === undefined ? undefined : row.costPrice === null ? null : row.costPrice.toFixed(2),
        costPriceEstimated: row.costPrice === undefined ? undefined : row.costPrice === null,
      }).where(eq(products.id, row.id));
      if (row.stock?.length) await applyProductStock(tx, row.id, auth.session.userId, row.stock);
    }
    await tx.insert(activityLogs).values({
      actorId: auth.session.userId,
      action: "PRODUCTS_BULK_UPDATED",
      entityType: "product",
      entityId: null,
      metadata: { products: rows.length, stockRows: rows.reduce((sum, row) => sum + (row.stock?.length ?? 0), 0), actorRole: auth.session.role },
    });
  });
  return json({ ok: true, updated: rows.length });
}

export async function handleReviews(request: Request, productId: number) {
  const auth = await requireSession(request, ["CUSTOMER"]);
  if ("response" in auth) return auth.response;
  if (request.method !== "POST") return json({ error: "Method not allowed." }, { status: 405 });
  const parsed = z.object({ rating: z.number().int().min(1).max(5), comment: z.string().trim().min(3).max(1200) }).safeParse(await body(request));
  if (!parsed.success) return json({ error: "Choose a rating and write a short review." }, { status: 400 });
  const db = getDb();
  const [purchase] = await db.select({ id: orderItems.id }).from(orderItems).innerJoin(orders, eq(orders.id, orderItems.orderId)).where(and(eq(orderItems.productId, productId), eq(orders.customerId, auth.session.userId), eq(orders.status, "COMPLETED"))).limit(1);
  if (!purchase) return json({ error: "Reviews are available after a completed purchase." }, { status: 403 });
  const [existing] = await db.select({ id: productReviews.id }).from(productReviews).where(and(eq(productReviews.productId, productId), eq(productReviews.customerId, auth.session.userId))).limit(1);
  if (existing) await db.update(productReviews).set({ ...parsed.data, isApproved: true }).where(eq(productReviews.id, existing.id));
  else await db.insert(productReviews).values({ productId, customerId: auth.session.userId, ...parsed.data, isApproved: true });
  return json({ ok: true, message: "Thank you. Your verified-purchase review is now live." }, { status: existing ? 200 : 201 });
}

export async function handleOffers(request: Request, id?: number) {
  const auth = await requireTeamPermission(request, "OFFERS_MANAGE");
  if ("response" in auth) return auth.response;
  const db = getDb();
  if (request.method === "DELETE" && id) {
    await db.delete(offerItems).where(eq(offerItems.offerId, id));
    await db.delete(offers).where(eq(offers.id, id));
    await db.insert(activityLogs).values({ actorId:auth.session.userId, action:"OFFER_DELETED", entityType:"offer", entityId:String(id), metadata:{ actorRole:auth.session.role } });
    return json({ ok: true });
  }
  if (request.method !== "POST" && request.method !== "PATCH") return json({ error: "Method not allowed." }, { status: 405 });
  const parsed = z.object({
    title: z.string().trim().min(3).max(180),
    description: z.string().trim().max(500).optional().default(""),
    endsAt: z.string().trim().max(40).optional().default(""),
    isActive: z.boolean().default(true),
    // A bundle price marks the offer as a group buy; leaving it out means each item
    // carries its own replacement price instead.
    bundlePrice: z.number().nonnegative().max(10_000_000).nullable().optional(),
    items: z.array(z.object({
      productId: z.number().int().positive(),
      offerPrice: z.number().nonnegative().max(10_000_000).nullable().optional(),
      quantity: z.number().int().min(1).max(99).optional().default(1),
    })).min(1).max(20),
  }).safeParse(await body(request));
  if (!parsed.success) return json({ error: "Add a title and at least one product." }, { status: 400 });
  const { items, bundlePrice, endsAt, ...fields } = parsed.data;
  const expiry = endsAt ? new Date(endsAt) : null;
  if (expiry && Number.isNaN(expiry.getTime())) return json({ error: "Enter a valid offer end date." }, { status: 400 });
  if (expiry && request.method === "POST" && expiry.getTime() <= Date.now()) return json({ error: "The offer end date must be in the future." }, { status: 400 });
  const isGroup = bundlePrice !== null && bundlePrice !== undefined && items.length > 1;
  if (!isGroup && items.some((item) => item.offerPrice === null || item.offerPrice === undefined)) return json({ error: "Set an offer price for the product." }, { status: 400 });
  const live = await db.select({ id: products.id }).from(products).where(and(inArray(products.id, items.map((item) => item.productId)), eq(products.isActive, true)));
  if (live.length !== new Set(items.map((item) => item.productId)).size) return json({ error: "One or more selected products are unavailable." }, { status: 409 });

  const values = { ...fields, description: fields.description || null, bundlePrice: isGroup ? String(bundlePrice) : null, endsAt: expiry };
  let offerId = id ?? 0;
  if (request.method === "POST") {
    const slug = `${fields.title.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}-${Date.now().toString(36)}`;
    const [created] = await db.insert(offers).values({ ...values, slug });
    offerId = created.insertId;
  } else {
    if (!id) return json({ error: "Offer not found." }, { status: 404 });
    await db.update(offers).set(values).where(eq(offers.id, id));
  }
  await db.delete(offerItems).where(eq(offerItems.offerId, offerId));
  await db.insert(offerItems).values(items.map((item, index) => ({
    offerId, productId: item.productId, quantity: item.quantity ?? 1, displayOrder: index,
    offerPrice: isGroup ? null : String(item.offerPrice),
  })));
  await db.insert(activityLogs).values({ actorId:auth.session.userId, action:request.method === "POST" ? "OFFER_CREATED" : "OFFER_UPDATED", entityType:"offer", entityId:String(offerId), metadata:{ title:fields.title, productIds:items.map((item)=>item.productId), isActive:fields.isActive, actorRole:auth.session.role } });
  return json({ ok: true, id: offerId }, { status: request.method === "POST" ? 201 : 200 });
}

export const blogProductLimit = 3;
// Replaces an article's promoted products in one step. Unknown or inactive ids are
// dropped rather than rejected so a retired product cannot block saving an article.
async function setBlogProducts(postId: number, productIds: number[]) {
  const db = getDb();
  await db.delete(blogPostProducts).where(eq(blogPostProducts.postId, postId));
  const wanted = [...new Set(productIds)].slice(0, blogProductLimit);
  if (!wanted.length) return;
  const live = await db.select({ id: products.id }).from(products).where(and(inArray(products.id, wanted), eq(products.isActive, true)));
  const ordered = wanted.filter((productId) => live.some((row) => row.id === productId));
  if (ordered.length) await db.insert(blogPostProducts).values(ordered.map((productId, index) => ({ postId, productId, displayOrder: index })));
}

export async function handleBlogs(request: Request, id?: number) {
  const db=getDb();
  if(request.method==="GET"&&!id)return json({posts:await db.select().from(blogPosts).where(eq(blogPosts.isPublished,true)).orderBy(desc(blogPosts.publishedAt))});
  const auth=await requireTeamPermission(request,"BLOGS_MANAGE");if("response" in auth)return auth.response;
  if(request.method==="POST"&&!id){const parsed=z.object({title:z.string().trim().min(3).max(220),excerpt:z.string().trim().min(10).max(500),content:z.string().trim().min(20).max(60000),imageUrl:z.string().trim().max(500).optional().default(""),metaTitle:z.string().trim().max(220).optional().default(""),metaDescription:z.string().trim().max(500).optional().default(""),isPublished:z.boolean().default(false),category:z.string().trim().max(60).optional().default(""),productIds:z.array(z.number().int().positive()).max(blogProductLimit).optional().default([])}).safeParse(await body(request));if(!parsed.success){const issue=parsed.error.issues[0];const field=String(issue?.path?.[0]??"field");const labels:Record<string,string>={title:"title",excerpt:"summary",content:"article",imageUrl:"cover image",metaTitle:"meta title",metaDescription:"meta description",category:"category"};const label=labels[field]??field;const detail=issue?.code==="too_big"?`The ${label} is too long. ${field==="content"?"Very large pasted images are the usual cause — upload the image instead of pasting it.":"Shorten it and try again."}`:issue?.code==="too_small"?`The ${label} is too short.`:`Check the ${label}.`;return json({error:detail},{status:400});}const {productIds,...rest}=parsed.data;const fields={...rest,category:rest.category||null};const slug=`${fields.title.toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"")}-${Date.now().toString(36)}`,[created]=await db.insert(blogPosts).values({...fields,slug,imageUrl:fields.imageUrl||null,metaTitle:fields.metaTitle||null,metaDescription:fields.metaDescription||null,publishedAt:fields.isPublished?new Date():null,authorId:auth.session.userId});await setBlogProducts(created.insertId,productIds);await db.insert(activityLogs).values({actorId:auth.session.userId,action:"BLOG_CREATED",entityType:"blog",entityId:String(created.insertId),metadata:{title:fields.title,isPublished:fields.isPublished,actorRole:auth.session.role}});return json({id:created.insertId,slug},{status:201})}
  if(request.method==="PATCH"&&id){const parsed=z.object({title:z.string().trim().min(3).max(220),excerpt:z.string().trim().min(10).max(500),content:z.string().trim().min(20).max(60000),imageUrl:z.string().trim().max(500).nullable(),metaTitle:z.string().trim().max(220).nullable(),metaDescription:z.string().trim().max(500).nullable(),isPublished:z.boolean(),category:z.string().trim().max(60).optional(),productIds:z.array(z.number().int().positive()).max(blogProductLimit).optional()}).safeParse(await body(request));if(!parsed.success){const issue=parsed.error.issues[0];const field=String(issue?.path?.[0]??"field");const labels:Record<string,string>={title:"title",excerpt:"summary",content:"article",imageUrl:"cover image",metaTitle:"meta title",metaDescription:"meta description",category:"category"};const label=labels[field]??field;const detail=issue?.code==="too_big"?`The ${label} is too long. ${field==="content"?"Very large pasted images are the usual cause — upload the image instead of pasting it.":"Shorten it and try again."}`:issue?.code==="too_small"?`The ${label} is too short.`:`Check the ${label}.`;return json({error:detail},{status:400});}const [existing]=await db.select({slug:blogPosts.slug}).from(blogPosts).where(eq(blogPosts.id,id)).limit(1);if(!existing)return json({error:"Article not found."},{status:404});const {productIds,...rest}=parsed.data;const fields={...rest,...(rest.category===undefined?{}:{category:rest.category||null})};await db.update(blogPosts).set({...fields,publishedAt:fields.isPublished?new Date():null}).where(eq(blogPosts.id,id));if(productIds!==undefined)await setBlogProducts(id,productIds);await db.insert(activityLogs).values({actorId:auth.session.userId,action:"BLOG_UPDATED",entityType:"blog",entityId:String(id),metadata:{title:fields.title,isPublished:fields.isPublished,actorRole:auth.session.role}});return json({ok:true,slug:existing.slug})}
  if(request.method==="DELETE"&&id){const [existing]=await db.select({slug:blogPosts.slug}).from(blogPosts).where(eq(blogPosts.id,id)).limit(1);await db.delete(blogPostProducts).where(eq(blogPostProducts.postId,id));await db.delete(blogPosts).where(eq(blogPosts.id,id));await db.insert(activityLogs).values({actorId:auth.session.userId,action:"BLOG_DELETED",entityType:"blog",entityId:String(id),metadata:{actorRole:auth.session.role}});return json({ok:true,slug:existing?.slug})}return json({error:"Method not allowed."},{status:405});
}

export async function handlePromotionalBanners(request: Request, id?: number) {
  const auth = await requireSession(request, [...admins]);
  if ("response" in auth) return auth.response;
  const db = getDb();

  if (request.method === "DELETE" && id) {
    const [existing] = await db.select({ id: promotionalBanners.id, title: promotionalBanners.title }).from(promotionalBanners).where(eq(promotionalBanners.id, id)).limit(1);
    if (!existing) return json({ error: "Promotional banner not found." }, { status: 404 });
    await db.transaction(async (tx) => {
      await tx.delete(promotionalBanners).where(eq(promotionalBanners.id, id));
      await tx.insert(activityLogs).values({ actorId: auth.session.userId, action: "PROMOTIONAL_BANNER_DELETED", entityType: "promotional_banner", entityId: String(id), metadata: { title: existing.title, actorRole: auth.session.role } });
    });
    return json({ ok: true });
  }

  if (request.method !== "POST" && request.method !== "PATCH") return json({ error: "Method not allowed." }, { status: 405 });
  if (request.method === "PATCH" && !id) return json({ error: "Promotional banner not found." }, { status: 404 });
  const parsed = z.object({
    title: z.string().trim().min(2).max(180),
    imageUrl: z.string().trim().min(1).max(500),
    // A banner opens one product, or one or more offers: never both and never neither.
    productId: z.number().int().positive().nullable().optional(),
    offerIds: z.array(z.number().int().positive()).max(30).optional(),
    // The single offer an older admin screen sends.
    offerId: z.number().int().positive().nullable().optional(),
    isActive: z.boolean().default(true),
    displayOrder: z.number().int().min(0).max(10000).optional().default(0),
  }).safeParse(await body(request));
  if (!parsed.success) return json({ error: "Add an advert image and choose the product or offer it should open." }, { status: 400 });
  const productId = parsed.data.productId ?? null;
  const offerIds = [...new Set(parsed.data.offerIds ?? (parsed.data.offerId ? [parsed.data.offerId] : []))];
  if ((productId === null) === (offerIds.length === 0)) return json({ error: "Choose either a product or at least one offer for this advert to open." }, { status: 400 });
  if (productId !== null) {
    const [product] = await db.select({ id: products.id }).from(products).where(and(eq(products.id, productId), eq(products.isActive, true))).limit(1);
    if (!product) return json({ error: "Choose an active product for this advert." }, { status: 409 });
  } else {
    const found = await db.select({ id: offers.id }).from(offers).where(and(inArray(offers.id, offerIds), eq(offers.isActive, true)));
    if (found.length !== offerIds.length) return json({ error: "Choose only offers that are switched on for this advert." }, { status: 409 });
  }
  // offerId keeps the first offer so a previous build still reads the banner; the list is the link table.
  const { offerIds: _offerList, ...fields } = parsed.data;
  void _offerList;
  const values = { ...fields, productId, offerId: offerIds[0] ?? null, imageUrl: normalizeStoredImageUrl(parsed.data.imageUrl) ?? parsed.data.imageUrl };
  const linkOffers = async (tx: Parameters<Parameters<typeof db.transaction>[0]>[0], bannerId: number) => {
    await tx.delete(promotionalBannerOffers).where(eq(promotionalBannerOffers.bannerId, bannerId));
    if (offerIds.length) await tx.insert(promotionalBannerOffers).values(offerIds.map((offerId, index) => ({ bannerId, offerId, displayOrder: index })));
  };

  if (request.method === "POST") {
    const [created] = await db.transaction(async (tx) => {
      const result = await tx.insert(promotionalBanners).values({ ...values, createdBy: auth.session.userId });
      await linkOffers(tx, result[0].insertId);
      await tx.insert(activityLogs).values({ actorId: auth.session.userId, action: "PROMOTIONAL_BANNER_CREATED", entityType: "promotional_banner", entityId: String(result[0].insertId), metadata: { title: values.title, productId: values.productId, offerIds, isActive: values.isActive, actorRole: auth.session.role } });
      return result;
    });
    return json({ ok: true, id: created.insertId }, { status: 201 });
  }

  const [existing] = await db.select({ id: promotionalBanners.id }).from(promotionalBanners).where(eq(promotionalBanners.id, id!)).limit(1);
  if (!existing) return json({ error: "Promotional banner not found." }, { status: 404 });
  await db.transaction(async (tx) => {
    await tx.update(promotionalBanners).set(values).where(eq(promotionalBanners.id, id!));
    await linkOffers(tx, id!);
    await tx.insert(activityLogs).values({ actorId: auth.session.userId, action: "PROMOTIONAL_BANNER_UPDATED", entityType: "promotional_banner", entityId: String(id), metadata: { title: values.title, productId: values.productId, offerIds, isActive: values.isActive, actorRole: auth.session.role } });
  });
  return json({ ok: true });
}

export const featuredCategoryLimit = 6;
// The storefront "Shop by category" list renders a fixed six-tile row, so the
// limit is enforced here as well as in the admin UI.
async function featuredCategoryCount(excludeId?: number) {
  const rows = await getDb().select({ id: categories.id }).from(categories).where(and(eq(categories.featuredOnStorefront, true), eq(categories.isActive, true)));
  return rows.filter((row) => row.id !== excludeId).length;
}

/**
 * Checks where a category may sit in the tree.
 *
 * The tree is deliberately two deep: main categories hold subcategories and nothing
 * below that. Two levels is how a pharmacy shelf is actually arranged, and it keeps
 * every storefront lookup to "this category and its children" rather than a walk of
 * unknown depth. Products are never touched by a move - they point at the category
 * they were filed under, so a category that becomes a subcategory takes its products
 * with it, and bringing it back to the top brings them back up.
 *
 * Returns a message explaining why the move is refused, or null when it is allowed.
 */
async function categoryParentProblem(id: number | undefined, parentId: number | null) {
  if (parentId === null) return null;
  if (id !== undefined && parentId === id) return "A category cannot sit inside itself.";
  const db = getDb();
  const [parent] = await db.select({ id: categories.id, parentId: categories.parentId, name: categories.name })
    .from(categories).where(and(eq(categories.id, parentId), eq(categories.isActive, true))).limit(1);
  if (!parent) return "That main category no longer exists. Refresh the page and choose again.";
  if (parent.parentId !== null) return `${parent.name} is itself a subcategory. Choose a main category instead.`;
  if (id === undefined) return null;
  const children = await db.select({ id: categories.id })
    .from(categories).where(and(eq(categories.parentId, id), eq(categories.isActive, true))).limit(1);
  return children.length ? "This category holds subcategories of its own. Move those out before filing it under another category." : null;
}

const categoryTreeInput = z.object({
  name: z.string().trim().min(2).max(150),
  description: z.string().trim().max(500).optional().default(""),
  featured: z.boolean().optional(),
  // Absent means "leave it where it is"; null means "make this a main category".
  parentId: z.coerce.number().int().positive().nullable().optional(),
});

export async function handleTaxonomy(request: Request, kind: "categories" | "conditions", id?: number) {
  const auth = await requireSession(request, [...admins]);
  if ("response" in auth) return auth.response;
  if (request.method === "DELETE" && id) {
    if (kind === "categories") {
      // Removing a main category out from under its subcategories would strand them
      // where nothing lists them, so it is refused while any are still filed there.
      const children = await getDb().select({ id: categories.id, name: categories.name })
        .from(categories).where(and(eq(categories.parentId, id), eq(categories.isActive, true)));
      if (children.length) return json({ error: `This category still holds ${children.length} ${children.length === 1 ? "subcategory" : "subcategories"} (${children.map((row) => row.name).join(", ")}). Move them somewhere else first.` }, { status: 409 });
      await getDb().update(categories).set({ isActive: false }).where(eq(categories.id, id));
    } else await getDb().update(healthConditions).set({ isActive: false }).where(eq(healthConditions.id, id));
    return json({ ok: true });
  }
  if (request.method === "PATCH" && id) {
    const parsed = categoryTreeInput.safeParse(await body(request));
    if (!parsed.success) return json({ error: "Enter a valid name." }, { status: 400 });
    if (kind === "categories") {
      const { parentId } = parsed.data;
      if (parentId !== undefined) {
        const problem = await categoryParentProblem(id, parentId);
        if (problem) return json({ error: problem }, { status: 409 });
      }
      // A subcategory is reached through its parent, so it never occupies one of the six
      // storefront tiles. Filing one under a parent hands that tile back.
      const becomesChild = parentId !== undefined && parentId !== null;
      const featured = becomesChild ? false : parsed.data.featured;
      if (featured === true && await featuredCategoryCount(id) >= featuredCategoryLimit) return json({ error: `You can only feature ${featuredCategoryLimit} categories on the storefront. Unfeature another category first.`, code: "FEATURED_LIMIT" }, { status: 409 });
      await getDb().update(categories).set({
        name: parsed.data.name,
        ...(parentId === undefined ? {} : { parentId }),
        ...(featured === undefined ? {} : { featuredOnStorefront: featured }),
      }).where(eq(categories.id, id));
    } else await getDb().update(healthConditions).set({ name: parsed.data.name, description: parsed.data.description || null }).where(eq(healthConditions.id, id));
    return json({ ok: true });
  }
  if (request.method !== "POST") return json({ error: "Method not allowed." }, { status: 405 });
  const parsed = categoryTreeInput.safeParse(await body(request));
  if (!parsed.success) return json({ error: "Enter a valid name." }, { status: 400 });
  const parentId = parsed.data.parentId ?? null;
  if (kind === "categories") {
    const problem = await categoryParentProblem(undefined, parentId);
    if (problem) return json({ error: problem }, { status: 409 });
  }
  const featured = kind === "categories" && parentId === null && parsed.data.featured === true;
  if (featured && await featuredCategoryCount() >= featuredCategoryLimit) return json({ error: `You can only feature ${featuredCategoryLimit} categories on the storefront. Unfeature another category first.`, code: "FEATURED_LIMIT" }, { status: 409 });
  const slug = `${parsed.data.name.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}-${Date.now().toString(36)}`;
  const [created] = kind === "categories"
    ? await getDb().insert(categories).values({ name: parsed.data.name, slug, parentId, isActive: true, featuredOnStorefront: featured })
    : await getDb().insert(healthConditions).values({ name: parsed.data.name, slug, description: parsed.data.description || null, isActive: true });
  return json({ ok: true, id: created.insertId, name: parsed.data.name, parentId: kind === "categories" ? parentId : undefined, featured: kind === "categories" ? featured : undefined }, { status: 201 });
}

function normalizeStoredImageUrl(value: string | null | undefined) {
  if (!value) return null;
  try {
    if (value.startsWith("http://") || value.startsWith("https://")) {
      const url = new URL(value);
      if (url.pathname.startsWith("/uploads/products/")) return url.pathname;
    }
  } catch { /* keep original */ }
  return value.startsWith("/uploads/products/") ? value : value;
}

async function optimizeProductImage(bytes: Buffer<ArrayBufferLike>, type: string): Promise<Buffer<ArrayBufferLike>> {
  if (!new Set(["image/jpeg", "image/png", "image/webp"]).has(type)) return bytes;
  try {
    const image = sharp(bytes, { limitInputPixels: 40_000_000 }).rotate();
    const optimized = type === "image/png"
      ? await image.png({ compressionLevel: 9, adaptiveFiltering: true }).toBuffer()
      : type === "image/webp"
        ? await image.webp({ quality: 88, effort: 4 }).toBuffer()
        : await image.jpeg({ quality: 88, progressive: true, mozjpeg: true }).toBuffer();
    return optimized.length < bytes.length ? optimized : bytes;
  } catch (error) {
    console.warn("Product image optimization skipped", { name: error instanceof Error ? error.name : undefined });
    return bytes;
  }
}

async function handleImageUpload(request: Request, kind: "product" | "promotion") {
  // Product pictures and blog pictures share this upload, so either permission is enough.
  const auth = kind === "product" ? await requireAnyTeamPermission(request, ["PRODUCTS_MANAGE", "BLOGS_MANAGE"]) : await requireSession(request, [...admins], true);
  if ("response" in auth) return auth.response;
  const form = await request.formData();
  const image = form.get("image");
  if (!(image instanceof File)) return json({ error: kind === "promotion" ? "Choose a promotional banner image." : "Choose a product image." }, { status: 400 });
  const types = new Map([["image/jpeg", "jpg"], ["image/png", "png"], ["image/webp", "webp"], ["image/gif", "gif"], ["image/avif", "avif"], ["image/bmp", "bmp"], ["image/tiff", "tiff"]]);
  const extension = types.get(image.type.toLowerCase());
  if (!extension) return json({ error: "Use JPEG, PNG, WebP, GIF, AVIF, BMP or TIFF." }, { status: 415 });
  if (kind === "promotion" && !new Set(["image/jpeg", "image/png", "image/webp"]).has(image.type.toLowerCase())) return json({ error: "Promotional banners must be JPEG, PNG or WebP." }, { status: 415 });
  if (image.size <= 0 || image.size > 2 * 1024 * 1024) return json({ error: `${kind === "promotion" ? "Promotional banner" : "Product"} images must be 2 MB or smaller.` }, { status: 413 });
  let bytes: Buffer<ArrayBufferLike> = Buffer.from(await image.arrayBuffer());
  const ascii = (start: number, end: number) => String.fromCharCode(...bytes.slice(start, end));
  const validSignature = image.type === "image/jpeg" ? bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
    : image.type === "image/png" ? ascii(1, 4) === "PNG"
    : image.type === "image/webp" ? ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP"
    : image.type === "image/gif" ? ascii(0, 6) === "GIF87a" || ascii(0, 6) === "GIF89a"
    : image.type === "image/avif" ? ascii(4, 8) === "ftyp" && ["avif", "avis"].includes(ascii(8, 12))
    : image.type === "image/bmp" ? ascii(0, 2) === "BM"
    : (ascii(0, 4) === "II*\0" || ascii(0, 4) === "MM\0*");
  if (!validSignature) return json({ error: "The uploaded file does not match its declared image type." }, { status: 415 });
  bytes = await optimizeProductImage(bytes, image.type.toLowerCase());
  const filename = `${randomUUID()}.${extension}`;
  const directory = path.join(storageRoot(), "uploads", "products");
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, filename), bytes, { flag: "wx" });
  // Banners are shown at their own size; only catalogue pictures get the small copies.
  if (kind === "product") await writeProductImageSizes(directory, filename, bytes);
  return json({ imageUrl: publicImageUrl(`/uploads/products/${filename}`) }, { status: 201 });
}

export async function handleProductImage(request: Request) {
  return handleImageUpload(request, "product");
}

export async function handlePromotionalImage(request: Request) {
  return handleImageUpload(request, "promotion");
}

const productImageTypes: Record<string, string> = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".gif": "image/gif", ".avif": "image/avif", ".bmp": "image/bmp", ".tif": "image/tiff", ".tiff": "image/tiff" };

export async function serveProductImage(filename: string) {
  if (!/^[a-zA-Z0-9-]+\.(?:jpe?g|png|webp|gif|avif|bmp|tiff?)$/i.test(filename)) return json({ error: "Not found." }, { status: 404 });
  const directory = path.join(storageRoot(), "uploads", "products");
  // File names are random and never reused, so a picture never changes behind its URL and a
  // browser can keep it for a year. Only the answers below that are not final are kept briefly.
  const forever = "public, max-age=31536000, immutable";
  try {
    if (parseSizedProductImage(filename)) {
      // A small copy: the stored one, or made now for a picture that predates the copies.
      const sized = await ensureProductImageSize(directory, filename);
      if (sized) return new Response(new Uint8Array(sized), { headers: { "Content-Type": "image/webp", "Cache-Control": forever, "X-Content-Type-Options": "nosniff" } });
      // Could not be made: show the original so the card is never left empty, and ask again soon.
      const original = await originalForProductImageSize(directory, filename);
      if (original) return new Response(new Uint8Array(original.bytes), { headers: { "Content-Type": productImageTypes[original.extension] || "application/octet-stream", "Cache-Control": "public, max-age=300", "X-Content-Type-Options": "nosniff" } });
    }
    const buffer = await readFile(path.join(directory, filename));
    const extension = path.extname(filename).toLowerCase();
    return new Response(buffer, { headers: { "Content-Type": productImageTypes[extension] || "application/octet-stream", "Cache-Control": forever, "X-Content-Type-Options": "nosniff" } });
  } catch { return json({ error: "Image not found." }, { status: 404 }); }
}

const prescriptionLineSchema = z.object({
  productId: z.number().int().positive(),
  requestedQuantity: z.number().int().min(0).max(99).optional().default(0),
  approvedQuantity: z.number().int().min(0).max(99).nullable().optional().default(null),
  unitPrice: z.number().positive().max(10_000_000).nullable().optional().default(null),
  availability: z.enum(["PENDING", "AVAILABLE", "PARTIALLY_AVAILABLE", "UNAVAILABLE"]),
  source: z.enum(["CUSTOMER_CART", "PHARMACIST"]).optional().default("PHARMACIST"),
  dispenseRule: z.enum(dispenseRules).optional().default("COURSE_BOUND"),
  minimumQuantity: z.number().int().min(1).max(99).nullable().optional().default(null),
  pharmacistNote: z.string().trim().max(500).optional().default(""),
});

class PrescriptionWorkflowError extends Error {
  constructor(message: string, readonly status = 409) { super(message); }
}

export async function handlePrescriptions(request: Request, downloadId?: number) {
  if (downloadId) {
    const auth = await requireSession(request, [...team, "CUSTOMER"]);
    if ("response" in auth) return auth.response;
    if (auth.session.role === "STAFF") {
      const permission = request.method === "GET" ? "PRESCRIPTIONS_VIEW" : "PRESCRIPTIONS_PROCESS";
      if (!sessionHasPermission(auth.session, permission)) return json({ error:"You do not have permission to perform this prescription action." }, { status:403 });
    }
    const db=getDb();
    if(request.method==="DELETE"){
      if(!admins.includes(auth.session.role as typeof admins[number]))return json({error:"Only an administrator can delete a prescription request."},{status:403});
      try{
        const deleted=await db.transaction(async(tx)=>{
          const [record]=await tx.select().from(prescriptions).where(eq(prescriptions.id,downloadId)).limit(1).for("update");
          if(!record)throw new PrescriptionWorkflowError("Prescription request not found.",404);
          let deletedOrderNumber:string|null=null;
          if(record.orderId){
            const [order]=await tx.select().from(orders).where(eq(orders.id,record.orderId)).limit(1).for("update");
            if(order){
              if(order.paymentStatus==="PAID"||!["NEW","AWAITING_PAYMENT","UNDER_REVIEW","CANCELLED"].includes(order.status))throw new PrescriptionWorkflowError("This prescription is linked to a paid or active fulfilment order and must be retained for the order history.");
              deletedOrderNumber=order.orderNumber;
              const items=await tx.select({id:orderItems.id,productId:orderItems.productId}).from(orderItems).where(eq(orderItems.orderId,order.id));
              if(items.length){
                const fulfilments=await tx.select().from(orderItemFulfilments).where(inArray(orderItemFulfilments.orderItemId,items.map((item)=>item.id)));
                for(const fulfilment of fulfilments){
                  const item=items.find((row)=>row.id===fulfilment.orderItemId);
                  if(!item?.productId||fulfilment.quantityReserved<=0)continue;
                  const [stock]=await tx.select().from(branchInventory).where(and(eq(branchInventory.branchId,fulfilment.branchId),eq(branchInventory.productId,item.productId))).limit(1).for("update");
                  if(stock)await tx.update(branchInventory).set({quantityReserved:Math.max(0,stock.quantityReserved-fulfilment.quantityReserved),updatedBy:auth.session.userId}).where(eq(branchInventory.id,stock.id));
                }
                await tx.delete(orderItemFulfilments).where(inArray(orderItemFulfilments.orderItemId,items.map((item)=>item.id)));
              }
              const payments=await tx.select({id:paymentTransactions.id,status:paymentTransactions.status}).from(paymentTransactions).where(eq(paymentTransactions.orderId,order.id));
              if(payments.some((payment)=>!["FAILED","CANCELLED"].includes(payment.status)))throw new PrescriptionWorkflowError("This prescription has a payment in progress or retained payment history and cannot be deleted.");
              if(payments.length){
                await tx.update(mpesaIncomingPayments).set({matchedTransactionId:null}).where(inArray(mpesaIncomingPayments.matchedTransactionId,payments.map((payment)=>payment.id)));
                await tx.update(mpesaStkCallbacks).set({processedTransactionId:null}).where(inArray(mpesaStkCallbacks.processedTransactionId,payments.map((payment)=>payment.id)));
                await tx.delete(paymentTransactions).where(eq(paymentTransactions.orderId,order.id));
              }
              await tx.delete(prescriptions).where(eq(prescriptions.id,downloadId));
              await tx.delete(orderItems).where(eq(orderItems.orderId,order.id));
              await tx.delete(orders).where(eq(orders.id,order.id));
            }else await tx.delete(prescriptions).where(eq(prescriptions.id,downloadId));
          }else await tx.delete(prescriptions).where(eq(prescriptions.id,downloadId));
          await tx.insert(activityLogs).values({actorId:auth.session.userId,action:"PRESCRIPTION_DELETED",entityType:"prescription",entityId:String(downloadId),metadata:{originalFilename:record.originalFilename,deletedOrderNumber}});
          return{storageKey:record.storageKey,deletedOrderNumber};
        });
        await unlink(path.join(storageRoot(),"prescriptions",path.basename(deleted.storageKey))).catch((error)=>console.warn("Deleted prescription file was already unavailable",{prescriptionId:downloadId,error}));
        return json({ok:true,message:deleted.deletedOrderNumber?`Prescription and unpaid proposal ${deleted.deletedOrderNumber} were deleted.`:"Prescription request was deleted."});
      }catch(error){
        if(error instanceof PrescriptionWorkflowError)return json({error:error.message},{status:error.status});
        console.error("Prescription deletion failed",{prescriptionId:downloadId,error});
        return json({error:"The prescription could not be deleted."},{status:500});
      }
    }
    if(request.method==="PATCH"){
      if(!team.includes(auth.session.role as typeof team[number]))return json({error:"Only pharmacy staff can review prescriptions."},{status:403});
      const parsed=z.object({action:z.enum(prescriptionReviewActions),reviewVersion:z.number().int().nonnegative(),pharmacistNotes:z.string().trim().max(2000).optional().default(""),items:z.array(prescriptionLineSchema).max(50).optional()}).safeParse(await body(request));
      if(!parsed.success)return json({error:parsed.error.issues[0]?.message||"Check the prescription review details."},{status:400});
      const action=parsed.data.action as PrescriptionReviewAction;
      if(["REQUEST_CLARIFICATION","DECLINE"].includes(action)&&parsed.data.pharmacistNotes.length<5)return json({error:"Add a clear note for the customer before continuing."},{status:400});
      if(action==="APPROVE"&&!parsed.data.items?.length)return json({error:"Add at least one medicine before approving this prescription."},{status:400});
      if(parsed.data.items&&new Set(parsed.data.items.map((item)=>item.productId)).size!==parsed.data.items.length)return json({error:"Each medicine can appear only once."},{status:400});
      try{
        const result=await db.transaction(async(tx)=>{
          const [record]=await tx.select().from(prescriptions).where(eq(prescriptions.id,downloadId)).limit(1).for("update");
          if(!record)throw new PrescriptionWorkflowError("Prescription request not found.",404);
          if(record.reviewVersion!==parsed.data.reviewVersion)throw new PrescriptionWorkflowError("This prescription changed in another session. Close the modal and open it again.");
          if(!canApplyPrescriptionAction(record.status as PrescriptionStatus,action))throw new PrescriptionWorkflowError(`This prescription cannot perform ${action.replaceAll("_"," ").toLowerCase()} from its current stage.`);
          const [customer]=record.customerId?await tx.select({id:users.id,firstName:users.firstName,lastName:users.lastName,email:users.email,phone:users.phone,role:users.role}).from(users).where(eq(users.id,record.customerId)).limit(1):[];
          if(!customer||customer.role!=="CUSTOMER")throw new PrescriptionWorkflowError("This request is not linked to an active customer account.");
          let normalizedItems:Array<{productId:number;productName:string;requestedQuantity:number;approvedQuantity:number|null;unitPrice:string|null;availability:"PENDING"|"AVAILABLE"|"PARTIALLY_AVAILABLE"|"UNAVAILABLE";source:"CUSTOMER_CART"|"PHARMACIST";dispenseRule:DispenseRule;minimumQuantity:number|null;pharmacistNote:string|null}>|undefined;
          if(parsed.data.items){
            const productIds=parsed.data.items.map((item)=>item.productId);
            const [catalogue,stockRows,existingItems]=await Promise.all([
              tx.select({id:products.id,name:products.name,isActive:products.isActive}).from(products).where(inArray(products.id,productIds)),
              tx.select({productId:branchInventory.productId,available:sql<number>`sum(greatest(${branchInventory.quantityAvailable} - ${branchInventory.quantityReserved}, 0))`}).from(branchInventory).where(inArray(branchInventory.productId,productIds)).groupBy(branchInventory.productId),
              tx.select().from(prescriptionRequestItems).where(eq(prescriptionRequestItems.prescriptionId,downloadId)),
            ]);
            if(catalogue.length!==productIds.length||catalogue.some((product)=>!product.isActive))throw new PrescriptionWorkflowError("One or more selected medicines are no longer active.",400);
            const stock=new Map(stockRows.map((row)=>[row.productId,Number(row.available)])),existing=new Map(existingItems.map((item)=>[item.productId,item]));
            normalizedItems=parsed.data.items.map((line)=>{
              const product=catalogue.find((entry)=>entry.id===line.productId)!,previous=existing.get(line.productId);
              const approvedQuantity=line.availability==="UNAVAILABLE"?null:line.approvedQuantity,unitPrice=line.availability==="UNAVAILABLE"?null:line.unitPrice;
              if(action==="APPROVE"&&line.availability==="PENDING")throw new PrescriptionWorkflowError(`Confirm availability for ${product.name}.`,400);
              if(action==="APPROVE"&&line.availability!=="UNAVAILABLE"&&(!approvedQuantity||!unitPrice))throw new PrescriptionWorkflowError(`Confirm the quantity and price for ${product.name}.`,400);
              if(action==="APPROVE"&&approvedQuantity&&approvedQuantity>(stock.get(line.productId)||0))throw new PrescriptionWorkflowError(`Only ${stock.get(line.productId)||0} units of ${product.name} are currently available.`);
              return{productId:line.productId,productName:product.name,requestedQuantity:Math.max(line.requestedQuantity,previous?.requestedQuantity||0),approvedQuantity,unitPrice:unitPrice?.toFixed(2)||null,availability:line.availability,source:previous?.source||line.source,dispenseRule:line.dispenseRule,minimumQuantity:line.dispenseRule==="DIVISIBLE"?(line.minimumQuantity&&approvedQuantity?Math.min(line.minimumQuantity,approvedQuantity):line.minimumQuantity):null,pharmacistNote:line.pharmacistNote||null};
            });
            await tx.delete(prescriptionRequestItems).where(eq(prescriptionRequestItems.prescriptionId,downloadId));
            if(normalizedItems.length)await tx.insert(prescriptionRequestItems).values(normalizedItems.map((item)=>({...item,prescriptionId:downloadId})));
          }
          let nextStatus:PrescriptionStatus=record.status as PrescriptionStatus,orderId=record.orderId,orderNumber:string|null=null,orderTotal:number|null=null;
          if(action==="START_REVIEW")nextStatus="UNDER_REVIEW";
          if(action==="REQUEST_CLARIFICATION")nextStatus="MORE_INFORMATION_REQUIRED";
          if(action==="DECLINE")nextStatus="DECLINED";
          if(action==="APPROVE"){
            nextStatus="APPROVED";
            const approvedLines=(normalizedItems||[]).filter((item)=>item.availability!=="UNAVAILABLE"&&item.approvedQuantity&&item.unitPrice);
            if(!approvedLines.length)throw new PrescriptionWorkflowError("At least one available, priced medicine is required for approval.",400);
            const subtotal=approvedLines.reduce((sum,item)=>sum+Number(item.unitPrice)*Number(item.approvedQuantity),0);
            const prescriptionVat=await onlineVatFor(subtotal);
            // Buying prices as they stand now, snapshotted onto the lines this approval creates.
            const approvedProductIds=[...new Set(approvedLines.map((item)=>item.productId).filter((value): value is number=>Number.isInteger(value)&&Number(value)>0))];
            const approvedCostRows=approvedProductIds.length?await tx.select({id:products.id,costPrice:products.costPrice}).from(products).where(inArray(products.id,approvedProductIds)):[];
            const prescriptionCosts=new Map(approvedCostRows.flatMap((row)=>row.costPrice==null?[]:[[row.id,row.costPrice] as const]));
            const linkedOrder=record.orderId?(await tx.select().from(orders).where(eq(orders.id,record.orderId)).limit(1).for("update"))[0]:undefined;
            if(linkedOrder?.paymentStatus==="PAID"){
              orderId=linkedOrder.id;orderNumber=linkedOrder.orderNumber;orderTotal=Number(linkedOrder.total);
              await tx.update(orders).set({prescriptionStatus:"APPROVED",status:"CONFIRMED"}).where(eq(orders.id,linkedOrder.id));
            }else{
              if(linkedOrder){
                const attempts=await tx.select({status:paymentTransactions.status}).from(paymentTransactions).where(eq(paymentTransactions.orderId,linkedOrder.id));
                if(attempts.some((payment)=>!["FAILED","CANCELLED"].includes(payment.status)))throw new PrescriptionWorkflowError("This linked order already has a payment awaiting confirmation and cannot be repriced.");
                await tx.delete(orderItems).where(eq(orderItems.orderId,linkedOrder.id));
                await tx.update(orders).set({checkoutToken:null,customerName:`${customer.firstName} ${customer.lastName}`.trim(),phone:customer.phone||"",email:customer.email,fulfilmentMethod:"PICKUP",deliveryAddress:null,deliveryArea:null,deliveryLatitude:null,deliveryLongitude:null,status:"AWAITING_PAYMENT",paymentStatus:"PENDING",paymentMethod:"PENDING",paymentReference:null,amountPaid:"0",prescriptionStatus:"APPROVED",subtotal:subtotal.toFixed(2),deliveryFee:"0",discount:"0",vat:prescriptionVat.amount.toFixed(2),vatRate:prescriptionVat.rate.toFixed(2),total:prescriptionVat.payable.toFixed(2)}).where(eq(orders.id,linkedOrder.id));
                orderId=linkedOrder.id;orderNumber=linkedOrder.orderNumber;
              }else{
                const temporaryOrderNumber=`TMP-${randomUUID().replaceAll("-","").slice(0,20).toUpperCase()}`;
                const [created]=await tx.insert(orders).values({orderNumber:temporaryOrderNumber,customerId:customer.id,customerName:`${customer.firstName} ${customer.lastName}`.trim(),phone:customer.phone||"",email:customer.email,fulfilmentMethod:"PICKUP",status:"AWAITING_PAYMENT",paymentStatus:"PENDING",paymentMethod:"PENDING",prescriptionStatus:"APPROVED",subtotal:subtotal.toFixed(2),deliveryFee:"0",discount:"0",vat:prescriptionVat.amount.toFixed(2),vatRate:prescriptionVat.rate.toFixed(2),total:prescriptionVat.payable.toFixed(2)});
                orderNumber=healthfieldOrderNumber("RX",created.insertId);
                await tx.update(orders).set({orderNumber}).where(eq(orders.id,created.insertId));
                orderId=created.insertId;
              }
              await tx.insert(orderItems).values(approvedLines.map((item)=>({orderId:orderId!,productId:item.productId,productName:item.productName,quantity:item.approvedQuantity!,unitPrice:item.unitPrice!,unitCost:prescriptionCosts.get(item.productId!)??null,lineTotal:(Number(item.unitPrice)*Number(item.approvedQuantity)).toFixed(2)})));
              orderTotal=prescriptionVat.payable;
            }
          }
          const reviewVersion=record.reviewVersion+1;
          await tx.update(prescriptions).set({status:nextStatus,orderId,pharmacistNotes:parsed.data.pharmacistNotes||record.pharmacistNotes,reviewedBy:auth.session.userId,reviewedAt:new Date(),reviewVersion}).where(eq(prescriptions.id,downloadId));
          await tx.insert(activityLogs).values({actorId:auth.session.userId,action:`PRESCRIPTION_${action}`,entityType:"prescription",entityId:String(downloadId),metadata:{from:record.status,to:nextStatus,orderId,itemCount:normalizedItems?.length}});
          const savedItems=await tx.select().from(prescriptionRequestItems).where(eq(prescriptionRequestItems.prescriptionId,downloadId)).orderBy(prescriptionRequestItems.id);
          return{customer,customerId:record.customerId,status:nextStatus,reviewVersion,orderId,orderNumber,orderTotal,items:savedItems};
        });
        const trackUrl=`${storefrontOrigin()}/account/prescriptions/${downloadId}`;
        const push={userId:result.customerId,path:`/account/prescriptions/${downloadId}`};
        if(action==="REQUEST_CLARIFICATION")void notifyPrescriptionCustomer("PRESCRIPTION_CLARIFICATION","CLARIFICATION_NEEDED",result.customer,{subject:"Action required for your prescription",message:`Hello ${result.customer.firstName},\n\nA pharmacist needs more information before completing your prescription request.\n\n${parsed.data.pharmacistNotes}`,action:{label:"Review prescription request",url:trackUrl}},push);
        if(action==="APPROVE")void notifyPrescriptionCustomer("PRESCRIPTION_APPROVED","APPROVED",result.customer,{subject:"Your prescription is approved and ready",message:`Hello ${result.customer.firstName},\n\nYour prescription has been approved. The confirmed medicines total KES ${Number(result.orderTotal).toLocaleString()}. Review the proposed order, choose delivery or pickup and proceed to payment.`,action:{label:"Review and pay",url:trackUrl}},push);
        if(action==="DECLINE")void notifyPrescriptionCustomer("PRESCRIPTION_DECLINED","DECLINED",result.customer,{subject:"Prescription review update",message:`Hello ${result.customer.firstName},\n\nThis prescription request could not be approved.\n\n${parsed.data.pharmacistNotes}`,action:{label:"View prescription request",url:trackUrl}},push);
        return json({ok:true,...result});
      }catch(error){if(error instanceof PrescriptionWorkflowError)return json({error:error.message},{status:error.status});console.error("Prescription review failed",{prescriptionId:downloadId,action,error});return json({error:"The prescription review could not be saved."},{status:500});}
    }
    const [record] = await db.select().from(prescriptions).where(eq(prescriptions.id, downloadId)).limit(1);
    if (!record) return json({ error: "Prescription not found." }, { status: 404 });
    if (auth.session.role === "CUSTOMER" && record.customerId !== auth.session.userId) return json({ error: "Not found." }, { status: 404 });
    try {
      const buffer = await readFile(path.join(storageRoot(), "prescriptions", path.basename(record.storageKey)));
      return new Response(buffer, { headers: { "Content-Type": record.mimeType, "Content-Disposition": `inline; filename="${safeFilename(record.originalFilename)}"`, "Cache-Control": "private, no-store" } });
    } catch { return json({ error: "Prescription file is missing." }, { status: 404 }); }
  }
  const auth = await requireSession(request, ["CUSTOMER"], true);
  if ("response" in auth) return auth.response;
  if (request.method !== "POST") return json({ error: "Method not allowed." }, { status: 405 });
  if (await prescriptionLimited(getSharedCache(), auth.session.userId)) return json({ error: "You have sent several prescriptions already. Try again in 15 minutes." }, { status: 429, headers: { "Retry-After": "900" } });
  const form = await request.formData();
  const file = form.get("prescription");
  if (!(file instanceof File)) return json({ error: "Choose a prescription file." }, { status: 400 });
  let submittedItems: unknown = [];
  try { submittedItems = JSON.parse(String(form.get("items") || "[]")); }
  catch { return json({ error: "The linked prescription medicines are invalid." }, { status: 400 }); }
  const uploadItems = z.array(z.object({ productId: z.number().int().positive(), quantity: z.number().int().min(1).max(99) })).max(50).safeParse(submittedItems);
  if (!uploadItems.success || new Set(uploadItems.data.map((item) => item.productId)).size !== uploadItems.data.length) return json({ error: "The linked prescription medicines are invalid." }, { status: 400 });
  const validated = await validatePrescriptionUpload(file);
  if (!validated.ok) return json({ error: validated.error }, { status: validated.status });
  const { extension, bytes } = validated;
  const db = getDb();
  const linkedProducts = uploadItems.data.length ? await db.select({ id: products.id, name: products.name, prescriptionRequired: products.prescriptionRequired, isActive: products.isActive }).from(products).where(inArray(products.id, uploadItems.data.map((item) => item.productId))) : [];
  if (linkedProducts.length !== uploadItems.data.length || linkedProducts.some((product) => !product.isActive || !product.prescriptionRequired)) return json({ error: "Only active prescription medicines can be linked from the cart." }, { status: 409 });
  const directory = path.join(storageRoot(), "prescriptions");
  await mkdir(directory, { recursive: true });
  const storedName = `${randomUUID()}${extension}`;
  const storedPath = path.join(directory, storedName);
  await writeFile(storedPath, bytes, { flag: "wx" });
  try {
    const [sender] = await db.select({ firstName: users.firstName, lastName: users.lastName, phone: users.phone }).from(users).where(eq(users.id, auth.session.userId)).limit(1);
    const senderName = `${sender?.firstName || auth.session.firstName} ${sender?.lastName || ""}`.trim().slice(0, 200);
    const displayName = `Prescription - ${senderName} - ${new Date().toLocaleDateString("en-KE", { day: "2-digit", month: "short", year: "numeric" })}${extension}`;
    const created = await db.transaction(async (tx) => {
      const [requestRow] = await tx.insert(prescriptions).values({ customerId: auth.session.userId, senderName, storageKey: storedName, originalFilename: displayName, mimeType: file.type, sizeBytes: bytes.length, status: "UNDER_REVIEW" });
      if (linkedProducts.length) await tx.insert(prescriptionRequestItems).values(linkedProducts.map((product) => ({ prescriptionId: requestRow.insertId, productId: product.id, productName: product.name, requestedQuantity: uploadItems.data.find((item) => item.productId === product.id)!.quantity, availability: "PENDING" as const, source: "CUSTOMER_CART" as const })));
      await tx.insert(activityLogs).values({ actorId: auth.session.userId, action: "PRESCRIPTION_REQUEST_CREATED", entityType: "prescription", entityId: String(requestRow.insertId), metadata: { linkedProductIds: linkedProducts.map((product) => product.id) } });
      return requestRow;
    });
    void notifyPrescriptionCustomer("PRESCRIPTION_RECEIVED", "RECEIVED", { email: auth.session.email, firstName: auth.session.firstName, phone: sender?.phone }, { subject: "Prescription under pharmacist review", message: `Hello ${auth.session.firstName},\n\nWe received your prescription and placed it under pharmacist review.${linkedProducts.length ? ` ${linkedProducts.length} prescription ${linkedProducts.length === 1 ? "medicine was" : "medicines were"} linked from your cart; prices will be confirmed by the pharmacist.` : " The pharmacist will identify the medicines, availability, quantities and prices."}`, action: { label: "Track prescription", url: `${storefrontOrigin()}/account/prescriptions/${created.insertId}` } });
    if (process.env.NOTIFICATION_EMAIL && (await notificationSettings()).notifyNewPrescription) void sendEmailQueued({ to: process.env.NOTIFICATION_EMAIL, subject: "New prescription under review", message: `A new prescription request is ready for pharmacist review. Reference: ${created.insertId}.`, channel: "orders" });
    return json({ ok: true, id: created.insertId, linkedProductIds: linkedProducts.map((product) => product.id) }, { status: 201 });
  } catch (error) {
    await unlink(storedPath).catch(() => undefined);
    console.error("Prescription request creation failed", error);
    return json({ error: "The prescription could not be saved. Please try again." }, { status: 500 });
  }
}

type CartExtraLine = { productId: number; productName: string; quantity: number; unitPrice: number; lineTotal: number; offerId: number | null; offerTitle: string | null };

/**
 * Prices a customer's own cart so it can be paid for together with a prescription.
 *
 * Same rules as an ordinary web order: prices and bundles are re-resolved from the live
 * catalogue, and anything that needs a prescription is refused (it has to go through a
 * pharmacist, not through a cart). An empty cart is fine and simply adds nothing.
 */
async function priceCartExtras(
  db: ReturnType<typeof getDb>,
  items: Array<{ productId: number; quantity: number }>,
  offerItems: Array<{ offerId: number }>,
): Promise<{ lines: CartExtraLine[]; subtotal: number; costs: Map<number, string> } | { error: string; code: string; status: number }> {
  if (!items.length && !offerItems.length) return { lines: [], subtotal: 0, costs: new Map() };
  const ids = [...new Set(items.map((item) => item.productId))];
  const catalog = ids.length ? await db.select().from(products).where(and(inArray(products.id, ids), eq(products.isActive, true))) : [];
  if (catalog.length !== ids.length) return { error: "One or more products in your cart are unavailable. Update your cart and try again.", code: "CART_UNAVAILABLE", status: 409 };
  const liveOffers = await loadLiveOffers();
  const offerPrices = offerPriceMap(liveOffers);
  const bundles = bundleOrderLines(liveOffers, offerItems);
  if ("error" in bundles) return { error: bundles.error, code: "OFFER_UNAVAILABLE", status: 409 };
  const needsPrescription = catalog.some((product) => product.prescriptionRequired) || offerItems.some((requested) => liveOffers.find((offer) => offer.id === requested.offerId)?.items.some((item) => item.prescriptionRequired));
  if (needsPrescription) return { error: "Prescription medicines in your cart have to be sent to the pharmacist first. Remove them from your cart to pay for this prescription.", code: "PRESCRIPTION_REVIEW_REQUIRED", status: 409 };
  const lines: CartExtraLine[] = [
    ...items.map((item) => {
      const product = catalog.find((entry) => entry.id === item.productId)!;
      const unitPrice = offerPrices.get(product.id) ?? Number(product.discountPrice ?? product.price);
      return { productId: product.id, productName: product.name, quantity: item.quantity, unitPrice, lineTotal: unitPrice * item.quantity, offerId: null, offerTitle: null };
    }),
    ...bundles.lines.map((line) => ({ productId: line.productId, productName: line.productName, quantity: line.quantity, unitPrice: line.unitPrice, lineTotal: line.total, offerId: line.offerId, offerTitle: line.offerTitle })),
  ];
  const costs = await productCosts(lines.map((line) => line.productId));
  return { lines, subtotal: lines.reduce((sum, line) => sum + line.lineTotal, 0), costs };
}

export async function handlePrescriptionCheckout(request: Request, prescriptionId: number) {
  const auth = await requireSession(request, ["CUSTOMER"], true);
  if ("response" in auth) return auth.response;
  if (request.method !== "POST") return json({ error: "Method not allowed." }, { status: 405 });
  const parsed = z.object({
    checkoutToken: z.string().uuid(), fulfilmentMethod: z.enum(["DELIVERY", "PICKUP"]), paymentMethod: z.enum(["MPESA_EXPRESS", "MANUAL_MPESA"]),
    phone: z.string().trim().min(9).max(30), billingPhone: z.string().trim().min(9).max(30).optional(), manualPaymentMessage: z.string().trim().max(2500).optional(),
    deliveryAddress: z.string().trim().max(1000).optional(), deliveryArea: z.string().trim().max(160).optional(), deliveryLatitude: z.number().min(-90).max(90).optional(), deliveryLongitude: z.number().min(-180).max(180).optional(),
    // The customer's own cart, paid for together with the prescription. The pharmacist's
    // lines stay exactly as approved; these are added beside them.
    items: z.array(z.object({ productId: z.number().int().positive(), quantity: z.number().int().min(1).max(99) })).max(100).optional().default([]),
    offerItems: z.array(z.object({ offerId: z.number().int().positive() })).max(10).optional().default([]),
  }).safeParse(await body(request));
  if (!parsed.success) return json({ error: parsed.error.issues[0]?.message || "Check the checkout details." }, { status: 400 });
  if (parsed.data.fulfilmentMethod === "DELIVERY" && !parsed.data.deliveryAddress) return json({ error: "Delivery address is required." }, { status: 400 });
  const db = getDb();
  // Priced here from the live catalogue and offers, never from the browser. Prescription
  // medicines cannot ride along: those only ever go through a pharmacist.
  const extras = await priceCartExtras(db, parsed.data.items, parsed.data.offerItems);
  if ("error" in extras) return json({ error: extras.error, code: extras.code }, { status: extras.status });
  const [settings] = await db.select({ onlineMpesaEnabled: siteSettings.onlineMpesaEnabled, onlineManualEnabled: siteSettings.onlineManualEnabled, mpesaTillNumber: siteSettings.mpesaTillNumber }).from(siteSettings).limit(1);
  if (parsed.data.paymentMethod === "MPESA_EXPRESS" && (!settings?.onlineMpesaEnabled || !mpesaConfiguration())) return json({ error: "M-Pesa Express is currently unavailable. Choose manual M-Pesa payment." }, { status: 409 });
  if (parsed.data.paymentMethod === "MANUAL_MPESA" && (!settings?.onlineManualEnabled || !settings.mpesaTillNumber)) return json({ error: "Manual M-Pesa payment is currently unavailable." }, { status: 409 });
  if (parsed.data.paymentMethod === "MANUAL_MPESA" && (parsed.data.manualPaymentMessage || "").length < 10) return json({ error: "Paste the complete M-Pesa payment message." }, { status: 400 });
  const manualReceipt = parsed.data.paymentMethod === "MANUAL_MPESA" ? extractMpesaReceipt(parsed.data.manualPaymentMessage || "") : null;
  // Delivery is priced before the transaction opens: the quote may call Google for a
  // routed distance, and a network round trip must never be held inside a row lock.
  let deliveryQuote: Awaited<ReturnType<typeof resolveDeliveryQuote>> | null = null;
  if (parsed.data.fulfilmentMethod === "DELIVERY") {
    if (parsed.data.deliveryLatitude === undefined || parsed.data.deliveryLongitude === undefined) {
      return json({ error: "Pin your delivery location on the map so the delivery fee can be calculated.", code: "DELIVERY_LOCATION_REQUIRED" }, { status: 400 });
    }
    const [proposal] = await db.select({ id: orders.id }).from(orders).innerJoin(prescriptions, eq(prescriptions.orderId, orders.id)).where(and(eq(prescriptions.id, prescriptionId), eq(prescriptions.customerId, auth.session.userId))).limit(1);
    if (!proposal) return json({ error: "This prescription is not ready for checkout." }, { status: 409 });
    // Only the pharmacist's lines: anything the customer added on an earlier attempt is
    // about to be replaced by what they are sending now.
    const proposalLines = await db.select({ productId: orderItems.productId, quantity: orderItems.quantity, lineTotal: orderItems.lineTotal }).from(orderItems).where(and(eq(orderItems.orderId, proposal.id), eq(orderItems.addedByCustomer, false)));
    deliveryQuote = await resolveDeliveryQuote({
      point: { latitude: parsed.data.deliveryLatitude, longitude: parsed.data.deliveryLongitude },
      lines: [...proposalLines, ...extras.lines].flatMap((line) => (line.productId ? [{ productId: line.productId, quantity: line.quantity }] : [])),
      subtotal: proposalLines.reduce((sum, line) => sum + Number(line.lineTotal), 0) + extras.subtotal,
    });
    if (!deliveryQuote.quote.available) return json({ error: deliveryQuote.quote.message, code: "DELIVERY_UNAVAILABLE" }, { status: 409 });
  }
  try {
    const outcome = await db.transaction(async (tx) => {
      const [requestRow] = await tx.select().from(prescriptions).where(and(eq(prescriptions.id, prescriptionId), eq(prescriptions.customerId, auth.session.userId))).limit(1).for("update");
      if (!requestRow || requestRow.status !== "APPROVED" || !requestRow.orderId) throw new PrescriptionWorkflowError("This prescription is not ready for checkout.");
      const [order] = await tx.select().from(orders).where(and(eq(orders.id, requestRow.orderId), eq(orders.customerId, auth.session.userId))).limit(1).for("update");
      if (!order) throw new PrescriptionWorkflowError("The proposed order could not be found.", 404);
      if (order.paymentStatus === "PAID") return { duplicate: true, order, paymentId: null };
      if (order.status !== "AWAITING_PAYMENT") throw new PrescriptionWorkflowError("This prescription order is no longer awaiting payment.");
      const proposalLines=await tx.select({productId:orderItems.productId,productName:orderItems.productName,quantity:orderItems.quantity,lineTotal:orderItems.lineTotal}).from(orderItems).where(and(eq(orderItems.orderId,order.id),eq(orderItems.addedByCustomer,false)));
      if(!proposalLines.length)throw new PrescriptionWorkflowError("The proposed order has no medicines. Ask the pharmacy to review it again.");
      const productIds=proposalLines.flatMap((line)=>line.productId?[line.productId]:[]);
      const stockRows=productIds.length?await tx.select({productId:branchInventory.productId,available:sql<number>`sum(greatest(${branchInventory.quantityAvailable} - ${branchInventory.quantityReserved}, 0))`}).from(branchInventory).where(inArray(branchInventory.productId,productIds)).groupBy(branchInventory.productId):[];
      const stock=new Map(stockRows.map((row)=>[row.productId,Number(row.available)]));
      const changed=proposalLines.filter((line)=>!line.productId||(stock.get(line.productId)||0)<line.quantity);
      if(changed.length){
        const note=`Availability changed for ${changed.map((line)=>line.productName).join(", ")}. A pharmacist is rechecking the proposal before payment.`;
        await tx.update(prescriptions).set({status:"MORE_INFORMATION_REQUIRED",pharmacistNotes:note,reviewVersion:requestRow.reviewVersion+1}).where(eq(prescriptions.id,prescriptionId));
        await tx.insert(activityLogs).values({actorId:auth.session.userId,action:"PRESCRIPTION_CHECKOUT_STOCK_REVIEW",entityType:"prescription",entityId:String(prescriptionId),metadata:{orderId:order.id,products:changed.map((line)=>line.productName)}});
        return{availabilityChanged:true as const,note,order};
      }
      const deliveryFee = deliveryQuote?.quote.fee ?? 0;
      // The pharmacist's lines plus whatever the customer added from their cart, taxed as
      // one basket the way any other online order is.
      const goods = proposalLines.reduce((sum, line) => sum + Number(line.lineTotal), 0) + extras.subtotal;
      const goodsVat = await onlineVatFor(goods);
      const total = Math.round((goods + goodsVat.amount + deliveryFee) * 100) / 100;
      if (parsed.data.paymentMethod === "MPESA_EXPRESS" && !Number.isInteger(total)) throw new PrescriptionWorkflowError("M-Pesa Express requires a whole-shilling total. Choose manual M-Pesa.");
      if (order.checkoutToken === parsed.data.checkoutToken) {
        const [payment] = await tx.select().from(paymentTransactions).where(eq(paymentTransactions.orderId, order.id)).orderBy(desc(paymentTransactions.createdAt)).limit(1);
        return { duplicate: true, order: { ...order, total: total.toFixed(2) }, paymentId: payment?.id || null };
      }
      const attempts = await tx.select().from(paymentTransactions).where(eq(paymentTransactions.orderId, order.id)).orderBy(desc(paymentTransactions.createdAt));
      if (attempts.some((payment) => ["INITIATED", "PENDING", "REQUIRES_REVIEW"].includes(payment.status))) throw new PrescriptionWorkflowError("A payment for this prescription is already awaiting confirmation.");
      // Replace, not append: a customer who tried to pay, changed their cart and came back
      // must not be charged for the lines from the first attempt as well.
      await tx.delete(orderItems).where(and(eq(orderItems.orderId, order.id), eq(orderItems.addedByCustomer, true)));
      if (extras.lines.length) await tx.insert(orderItems).values(extras.lines.map((line) => ({ orderId: order.id, productId: line.productId, productName: line.productName, quantity: line.quantity, unitPrice: line.unitPrice.toFixed(2), lineTotal: line.lineTotal.toFixed(2), unitCost: extras.costs.get(line.productId) ?? null, offerId: line.offerId, offerTitle: line.offerTitle, addedByCustomer: true })));
      await tx.update(orders).set({ subtotal: goods.toFixed(2), vat: goodsVat.amount.toFixed(2), vatRate: goodsVat.rate.toFixed(2), checkoutToken: parsed.data.checkoutToken, phone: parsed.data.phone, fulfilmentMethod: parsed.data.fulfilmentMethod, deliveryAddress: parsed.data.deliveryAddress || null, deliveryArea: parsed.data.deliveryArea || null, deliveryLatitude: parsed.data.deliveryLatitude?.toString() || null, deliveryLongitude: parsed.data.deliveryLongitude?.toString() || null, paymentMethod: parsed.data.paymentMethod, paymentStatus: "PENDING", paymentReference: manualReceipt, deliveryFee: deliveryFee.toFixed(2), total: total.toFixed(2), suggestedBranchId: deliveryQuote?.branch?.id ?? order.suggestedBranchId, deliveryDistanceKm: deliveryQuote ? deliveryQuote.quote.distanceKm.toFixed(2) : null, deliveryDurationMinutes: deliveryQuote?.durationMinutes ?? null, deliveryBandId: deliveryQuote?.quote.band?.id ?? null, deliveryCourier: deliveryQuote?.quote.courier ?? null }).where(eq(orders.id, order.id));
      const [payment] = await tx.insert(paymentTransactions).values({ orderId: order.id, method: parsed.data.paymentMethod, channel: "ONLINE", status: parsed.data.paymentMethod === "MANUAL_MPESA" ? "REQUIRES_REVIEW" : "INITIATED", amount: total.toFixed(2), phone: parsed.data.billingPhone || parsed.data.phone, receiptNumber: manualReceipt, manualMessage: parsed.data.manualPaymentMessage || null });
      await tx.insert(activityLogs).values({ actorId: auth.session.userId, action: "PRESCRIPTION_CHECKOUT_STARTED", entityType: "order", entityId: String(order.id), metadata: { prescriptionId, paymentMethod: parsed.data.paymentMethod, total, addedItems: extras.lines.length } });
      return { duplicate: false, order: { ...order, checkoutToken: parsed.data.checkoutToken, total: total.toFixed(2) }, paymentId: payment.insertId };
    });
    if("availabilityChanged" in outcome){
      const [buyer]=await db.select({phone:users.phone}).from(users).where(eq(users.id,auth.session.userId)).limit(1);
      void notifyPrescriptionCustomer("PRESCRIPTION_RECHECK","RECHECK",{email:auth.session.email,firstName:auth.session.firstName,phone:buyer?.phone},{subject:"Your prescription proposal needs a new availability check",message:`Hello ${auth.session.firstName},\n\n${outcome.note}\n\nYou have not been charged.`,action:{label:"View prescription update",url:`${storefrontOrigin()}/account/prescriptions/${prescriptionId}`}});
      return json({error:outcome.note},{status:409});
    }
    if (outcome.duplicate) return json({ ok: true, id: outcome.order.id, orderNumber: outcome.order.orderNumber, total: Number(outcome.order.total), paymentStatus: outcome.order.paymentStatus, duplicate: true });
    let paymentStatus: "PENDING" | "FAILED" = "PENDING";
    let paymentMessage = parsed.data.paymentMethod === "MANUAL_MPESA" ? "Payment proof submitted for administrator approval." : "Check your phone and enter your M-Pesa PIN.";
    if (parsed.data.paymentMethod === "MPESA_EXPRESS") {
      try {
        const stk = await initiateStkPush({ orderNumber: outcome.order.orderNumber, phone: parsed.data.billingPhone || parsed.data.phone, amount: Number(outcome.order.total) });
        await db.update(paymentTransactions).set({ status: "PENDING", checkoutRequestId: stk.checkoutRequestId, merchantRequestId: stk.merchantRequestId, phone: stk.phone, resultDescription: stk.customerMessage, providerPayload: stk.providerPayload }).where(eq(paymentTransactions.id, outcome.paymentId!));
        await replayStoredStkCallback(stk.checkoutRequestId);
        paymentMessage = stk.customerMessage;
      } catch (error) {
        paymentStatus = "FAILED";
        paymentMessage = error instanceof Error ? error.message : "M-Pesa Express could not start.";
        await db.update(paymentTransactions).set({ status: "FAILED", resultDescription: paymentMessage }).where(eq(paymentTransactions.id, outcome.paymentId!));
        await db.update(orders).set({ paymentStatus: "FAILED" }).where(eq(orders.id, outcome.order.id));
      }
    } else if (manualReceipt && outcome.paymentId) {
      void requestKnownTransactionStatus(outcome.paymentId).catch((error) => console.warn("Transaction Status request could not be started", { transactionId: outcome.paymentId, error }));
    }
    return json({ ok: true, id: outcome.order.id, orderNumber: outcome.order.orderNumber, total: Number(outcome.order.total), paymentStatus, paymentMethod: parsed.data.paymentMethod, paymentMessage }, { status: 202 });
  } catch (error) {
    if (error instanceof PrescriptionWorkflowError) return json({ error: error.message }, { status: error.status });
    console.error("Prescription checkout failed", { prescriptionId, error });
    return json({ error: "Prescription checkout could not be started." }, { status: 500 });
  }
}

export async function handleInventory(request: Request, id: number) {
  const auth = await requireTeamPermission(request, "INVENTORY_UPDATE");
  if ("response" in auth) return auth.response;
  if (request.method !== "PATCH") return json({ error: "Method not allowed." }, { status: 405 });
  const parsed = z.object({ quantityAvailable: z.number().int().nonnegative(), quantityReserved: z.number().int().nonnegative(), reorderLevel: z.number().int().nonnegative() }).safeParse(await body(request));
  if (!Number.isInteger(id) || !parsed.success) return json({ error: "Enter valid non-negative stock quantities." }, { status: 400 });
  const [record] = await getDb().select({ id: branchInventory.id, branchId: branchInventory.branchId, productId: branchInventory.productId, quantityAvailable: branchInventory.quantityAvailable, quantityReserved: branchInventory.quantityReserved, reorderLevel: branchInventory.reorderLevel }).from(branchInventory).where(eq(branchInventory.id, id)).limit(1);
  if (!record) return json({ error: "Inventory record not found." }, { status: 404 });
  if (auth.session.role === "STAFF" && (!auth.session.homeBranchId || record.branchId !== auth.session.homeBranchId)) return json({ error: "You can update inventory only for your assigned shop." }, { status: 403 });
  await getDb().transaction(async (tx)=>{
    await tx.update(branchInventory).set({ ...parsed.data, updatedBy: auth.session.userId }).where(eq(branchInventory.id, id));
    await tx.insert(activityLogs).values({ actorId: auth.session.userId, action: "INVENTORY_UPDATED", entityType: "branch_inventory", entityId: String(id), metadata: { branchId: record.branchId, productId: record.productId, before: { quantityAvailable: record.quantityAvailable, quantityReserved: record.quantityReserved, reorderLevel: record.reorderLevel }, after: parsed.data, actorRole: auth.session.role } });
  });
  return json({ ok: true });
}

export async function handleSettings(request: Request) {
  const db = getDb();
  if (request.method === "GET") {
    const [settings] = await db.select({ pharmacyName: siteSettings.pharmacyName, phone: siteSettings.phone, whatsapp: siteSettings.whatsapp, supportEmail: siteSettings.supportEmail, address: siteSettings.address, openingHours: siteSettings.openingHours, deliveryMessage: siteSettings.deliveryMessage, freeDeliveryThreshold: siteSettings.freeDeliveryThreshold,licenceTitle:siteSettings.licenceTitle,licenceNumber:siteSettings.licenceNumber,licenceImageUrl:siteSettings.licenceImageUrl,onlineMpesaEnabled:siteSettings.onlineMpesaEnabled,onlineManualEnabled:siteSettings.onlineManualEnabled,posCashEnabled:siteSettings.posCashEnabled,posMpesaEnabled:siteSettings.posMpesaEnabled,posManualEnabled:siteSettings.posManualEnabled,mpesaTillNumber:siteSettings.mpesaTillNumber,mpesaAccountName:siteSettings.mpesaAccountName,notifyNewOrder:siteSettings.notifyNewOrder,notifyOrderStatusChange:siteSettings.notifyOrderStatusChange,notifyCustomerReceivedOrder:siteSettings.notifyCustomerReceivedOrder,notifyNewPrescription:siteSettings.notifyNewPrescription,notifyNewConsultation:siteSettings.notifyNewConsultation,notifyNewCustomer:siteSettings.notifyNewCustomer,notifyTillPayment:siteSettings.notifyTillPayment,customerNotifications:siteSettings.customerNotifications }).from(siteSettings).limit(1);
    return json({ settings: settings ?? null });
  }
  const auth = await requireSession(request, [...admins]);
  if ("response" in auth) return auth.response;
  const parsed = z.object({
    pharmacyName: z.string().trim().min(2).max(150), phone: z.string().trim().max(30), whatsapp: z.string().trim().max(30), supportEmail: z.string().trim().email().or(z.literal("")),
    address: z.string().trim().max(1000), openingHours: z.string().trim().max(255), deliveryMessage: z.string().trim().min(2).max(255), freeDeliveryThreshold: z.coerce.number().nonnegative().optional(),
    facebookUrl: z.string().trim().url().or(z.literal("")), instagramUrl: z.string().trim().url().or(z.literal("")), xUrl: z.string().trim().url().or(z.literal("")), tiktokUrl: z.string().trim().url().or(z.literal("")), licenceTitle:z.string().trim().max(190),licenceNumber:z.string().trim().max(120),licenceImageUrl:z.string().trim().max(500), requireTeamTwoFactor: z.boolean(),
    onlineMpesaEnabled:z.boolean(),onlineManualEnabled:z.boolean(),onlineCodEnabled:z.boolean(),posCashEnabled:z.boolean(),posMpesaEnabled:z.boolean(),posManualEnabled:z.boolean(),mpesaTillNumber:z.string().trim().max(30),mpesaAccountName:z.string().trim().max(150),
    notifyNewOrder:z.boolean(),notifyOrderStatusChange:z.boolean(),notifyCustomerReceivedOrder:z.boolean(),notifyNewPrescription:z.boolean(),notifyNewConsultation:z.boolean(),notifyNewCustomer:z.boolean(),notifyTillPayment:z.boolean(),
    // Per-event email and SMS switches for customer messages. Unknown events are dropped.
    customerNotifications:z.record(z.string(),z.object({email:z.boolean().optional(),sms:z.boolean().optional()})).transform(parseNotificationPreferences),
    // Disclosure only: shelf prices already include VAT, so this changes the receipt
    // and nothing a customer is charged. 0 keeps the line off the receipt.
    taxNumber:z.string().trim().max(60),vatEnabled:z.boolean(),vatRate:z.coerce.number().min(0).max(MAX_VAT_RATE),
  })
    // Partial so each section of the settings screen can save on its own. A section
    // sends only its own fields; anything absent is left exactly as it was, which is
    // what stops one section's save from blanking another's values.
    .partial()
    .safeParse(await body(request));
  if (!parsed.success) return json({ error: parsed.error.issues[0]?.message ?? "Invalid settings." }, { status: 400 });
  const data = parsed.data;
  // Only keys the caller actually sent are written. Spreading the parsed object would
  // reintroduce defaults for absent fields and quietly overwrite other sections.
  const sent = new Set(Object.keys(data));
  const values = { ...data, phone: data.phone || null, whatsapp: data.whatsapp || null, supportEmail: data.supportEmail || null, address: data.address || null, openingHours: data.openingHours || null, freeDeliveryThreshold: data.freeDeliveryThreshold?.toString() ?? null, taxNumber: data.taxNumber === undefined ? undefined : data.taxNumber.toUpperCase() || null, vatRate: data.vatRate === undefined ? undefined : parseVatRate(data.vatRate).toFixed(2), facebookUrl: data.facebookUrl || null, instagramUrl: data.instagramUrl || null, xUrl: data.xUrl || null, tiktokUrl: data.tiktokUrl || null, mpesaTillNumber:data.mpesaTillNumber||null,mpesaAccountName:data.mpesaAccountName||null, updatedBy: auth.session.userId };
  // updatedBy is derived here rather than sent, so it survives the prune; every other
  // key the caller did not send is dropped so one section cannot blank another's.
  for (const key of Object.keys(values)) if (key !== "updatedBy" && !sent.has(key)) delete (values as Record<string, unknown>)[key];
  if (!sent.size) return json({ error: "Nothing to save." }, { status: 400 });
  const [current] = await db.select({ id: siteSettings.id }).from(siteSettings).limit(1);
  if (current) await db.update(siteSettings).set(values).where(eq(siteSettings.id, current.id)); else await db.insert(siteSettings).values(values);
  return json({ ok: true });
}

/**
 * Adds a customer to the list by hand: a walk-in, a phone or WhatsApp customer, or someone from an old
 * list. Only a name is required, with a phone number or an email to reach them by. No password is set
 * and nothing is sent to them; they can register online later with the same phone number or email.
 */
export async function handleCustomers(request: Request) {
  const auth = await requireSession(request, [...admins]);
  if ("response" in auth) return auth.response;
  if (request.method !== "POST") return json({ error: "Method not allowed." }, { status: 405 });
  const parsed = z.object({
    name: z.string().trim().min(2).max(200),
    phone: z.string().trim().max(30).optional().default(""),
    email: z.string().trim().toLowerCase().max(190).optional().default(""),
    marketingConsent: z.boolean().optional().default(false),
  }).safeParse(await body(request));
  if (!parsed.success) return json({ error: "Enter the customer's name." }, { status: 400 });
  const { name, marketingConsent } = parsed.data;
  const phone = parsed.data.phone ? localKenyanPhone(parsed.data.phone) : null;
  if (parsed.data.phone && !phone) return json({ error: "Enter a Kenyan mobile number, for example 0712 345 678." }, { status: 400 });
  const email = parsed.data.email || null;
  if (email && (!z.string().email().safeParse(email).success || isPlaceholderEmail(email))) return json({ error: "Enter a valid email address, or leave it empty." }, { status: 400 });
  if (!phone && !email) return json({ error: "Add a phone number or an email address, so the customer can be reached." }, { status: 400 });
  const { firstName, lastName } = splitFullName(name);
  const db = getDb();
  const conditions = [...(phone ? [inArray(users.phone, phoneVariants(phone))] : []), ...(email ? [eq(users.email, email)] : [])];
  const [existing] = await db.select({ id: users.id, firstName: users.firstName, lastName: users.lastName, role: users.role, phone: users.phone, email: users.email }).from(users).where(or(...conditions)).limit(1);
  if (existing) {
    const by = email && existing.email === email ? "email address" : "phone number";
    const who = existing.role === "CUSTOMER" ? `${existing.firstName} ${existing.lastName}`.trim() : "a staff account";
    return json({ error: `That ${by} already belongs to ${who}.`, existingId: existing.role === "CUSTOMER" ? existing.id : null }, { status: 409 });
  }
  let created: { insertId: number };
  try {
    [created] = await db.insert(users).values({
      firstName, lastName, phone, email: email ?? placeholderEmail(randomUUID()),
      // Nobody knows this password: the customer sets their own by registering or resetting it.
      passwordHash: await bcrypt.hash(randomUUID() + randomUUID(), 12),
      role: "CUSTOMER", isActive: true, twoFactorEnabled: false, forcePasswordChange: false,
      marketingConsent, marketingConsentAt: marketingConsent ? new Date() : null,
    });
  } catch (error) {
    console.error("Adding a customer failed", error);
    return json({ error: "That phone number or email address is already in use." }, { status: 409 });
  }
  await db.insert(activityLogs).values({ actorId: auth.session.userId, action: "CUSTOMER_ADDED", entityType: "user", entityId: String(created.insertId), metadata: { name, hasPhone: Boolean(phone), hasEmail: Boolean(email), marketingConsent, actorRole: auth.session.role } });
  return json({ ok: true, id: created.insertId }, { status: 201 });
}

const strongPassword = z.string().min(8).regex(/[a-z]/).regex(/[A-Z]/).regex(/[0-9]/);

/** Customers that could become staff, by name, phone or email. Asked in the body, to keep them out of address logs. */
export async function handleStaffCandidates(request: Request) {
  const auth = await requireSession(request, [...admins]);
  if ("response" in auth) return auth.response;
  if (request.method !== "POST") return json({ error: "Method not allowed." }, { status: 405 });
  const asked = await body(request) as { q?: unknown } | null;
  const search = typeof asked?.q === "string" ? asked.q.trim().slice(0, 100) : "";
  if (search.length < 2) return json({ error: "Type at least two letters of the name, or the phone number or email." }, { status: 400 });
  const text = `%${search.replace(/[\\%_]/g, "\\$&")}%`;
  const phone = /^[\d\s+-]+$/.test(search) ? search.replace(/\D/g, "").replace(/^(254|0)/, "") : "";
  const found = await getDb().select({ id: users.id, firstName: users.firstName, lastName: users.lastName, email: users.email, phone: users.phone }).from(users)
    .where(and(eq(users.role, "CUSTOMER"), eq(users.isActive, true), isNull(users.deletedAt), sql`(concat_ws(' ', ${users.firstName}, ${users.lastName}) like ${text} or ${users.email} like ${text}${phone.length >= 4 ? sql` or ${users.phone} like ${`%${phone}%`}` : sql``})`))
    .orderBy(asc(users.firstName), asc(users.lastName)).limit(20);
  return json({ customers: found.map((row) => ({ ...row, email: isPlaceholderEmail(row.email) ? null : row.email })) });
}

/** Gives a customer's own account a staff role. Their orders stay theirs; they sign in with the same email. */
async function makeCustomerStaff(session: { userId: number; role: Parameters<typeof canGrantTeamRole>[0] }, asked: unknown) {
  const parsed = z.object({ customerId: z.coerce.number().int().positive(), role: z.enum(["STAFF", "ADMIN"]), homeBranchId: z.coerce.number().int().positive().nullable().optional(), email: z.string().trim().toLowerCase().email().max(190).optional().or(z.literal("")), password: strongPassword.optional().or(z.literal("")) }).safeParse(asked);
  if (!parsed.success) return json({ error: "Check the details. A password needs 8 characters with a capital letter, a small letter and a number." }, { status: 400 });
  const { customerId, role, password } = parsed.data;
  if (!canGrantTeamRole(session.role, role)) return json({ error: "Only the pharmacy owner can create administrator accounts." }, { status: 403 });
  const homeBranchId = role === "STAFF" ? parsed.data.homeBranchId ?? null : null;
  const db = getDb();
  if (role === "STAFF") {
    const [branch] = homeBranchId ? await db.select({ id: branches.id }).from(branches).where(and(eq(branches.id, homeBranchId), eq(branches.isActive, true))).limit(1) : [];
    if (!branch) return json({ error: "Assign this staff account to an active shop." }, { status: 400 });
  }
  const passwordHash = password ? await hash(password, 12) : null;
  try {
    return await db.transaction(async (tx) => {
      const [person] = await tx.select({ firstName: users.firstName, lastName: users.lastName, email: users.email, phone: users.phone, role: users.role, isActive: users.isActive }).from(users).where(and(eq(users.id, customerId), isNull(users.deletedAt))).limit(1).for("update");
      if (!person) return json({ error: "Customer not found." }, { status: 404 });
      if (person.role !== "CUSTOMER") return json({ error: "This person already has a staff account." }, { status: 409 });
      if (!person.isActive) return json({ error: "This customer's account is suspended." }, { status: 409 });
      // Added by the shop with only a phone number: there is no email to sign in with and nobody knows the password.
      const needsSignIn = isPlaceholderEmail(person.email);
      if (needsSignIn && (!parsed.data.email || isPlaceholderEmail(parsed.data.email) || !passwordHash)) return json({ error: "This customer has never signed in. Enter their email address and a temporary password." }, { status: 400 });
      const email = needsSignIn ? parsed.data.email! : person.email;
      await tx.update(users).set({ role, homeBranchId, email, ...(passwordHash ? { passwordHash, forcePasswordChange: true } : {}) }).where(eq(users.id, customerId));
      await tx.delete(staffPermissions).where(eq(staffPermissions.userId, customerId));
      if (role === "STAFF") await tx.insert(staffPermissions).values(DEFAULT_STAFF_PERMISSIONS.map((permission) => ({ userId: customerId, permission, grantedBy: session.userId })));
      await tx.update(authSessions).set({ revokedAt: new Date() }).where(and(eq(authSessions.userId, customerId), isNull(authSessions.revokedAt)));
      await tx.insert(activityLogs).values({ actorId: session.userId, action: "CUSTOMER_MADE_STAFF", entityType: "USER", entityId: String(customerId), metadata: { actorRole: session.role, targetRole: role, homeBranchId, passwordSet: Boolean(passwordHash), emailAdded: needsSignIn } });
      return json({ id: customerId, firstName: person.firstName, lastName: person.lastName, email, phone: person.phone }, { status: 201 });
    });
  } catch (error) {
    console.error("Making a customer staff failed", error);
    return json({ error: "This could not be saved. The email address may belong to another account." }, { status: 409 });
  }
}

export async function handleStaff(request: Request, id?: number) {
  const auth = await requireSession(request, [...admins]);
  if ("response" in auth) return auth.response;
  const db = getDb();
  if (request.method === "GET" && !id) return json({ staff: await db.select({ id: users.id, firstName: users.firstName, lastName: users.lastName, email: users.email, phone: users.phone, role: users.role, homeBranchId: users.homeBranchId, isActive: users.isActive, twoFactorEnabled: users.twoFactorEnabled }).from(users).where(and(ne(users.role, "CUSTOMER"), isNull(users.deletedAt))).orderBy(desc(users.createdAt)) });
  if (request.method === "POST" && !id) {
    const asked = await body(request) as { customerId?: unknown } | null;
    if (asked?.customerId !== undefined) return makeCustomerStaff(auth.session, asked);
    const parsed = z.object({ firstName: z.string().trim().min(2).max(100), lastName: z.string().trim().min(2).max(100), email: z.string().trim().email(), phone: z.string().trim().max(30).optional().default(""), role: z.enum(["STAFF", "ADMIN"]), homeBranchId: z.coerce.number().int().positive().nullable().optional(), password: strongPassword }).safeParse(asked);
    if (!parsed.success) return json({ error: "Enter valid staff details and a strong password." }, { status: 400 });
    if (!canGrantTeamRole(auth.session.role, parsed.data.role)) return json({ error: "Only the pharmacy owner can create administrator accounts." }, { status: 403 });
    if (parsed.data.role === "STAFF") {
      if (!parsed.data.homeBranchId) return json({ error: "Assign this staff account to an active shop." }, { status: 400 });
      const [branch] = await db.select({ id: branches.id }).from(branches).where(and(eq(branches.id, parsed.data.homeBranchId), eq(branches.isActive, true))).limit(1);
      if (!branch) return json({ error: "The selected shop is inactive or unavailable." }, { status: 400 });
    }
    try {
      const { password, ...values } = parsed.data;
      const createdId = await db.transaction(async (tx) => {
        const [created] = await tx.insert(users).values({ ...values, homeBranchId: values.role === "STAFF" ? values.homeBranchId : null, phone: values.phone || null, passwordHash: await hash(password, 12), isActive: true, forcePasswordChange: true });
        if (values.role === "STAFF") await tx.insert(staffPermissions).values(DEFAULT_STAFF_PERMISSIONS.map((permission) => ({ userId: created.insertId, permission, grantedBy: auth.session.userId })));
        await tx.insert(activityLogs).values({ actorId: auth.session.userId, action: "STAFF_ACCOUNT_CREATED", entityType: "USER", entityId: String(created.insertId), metadata: { actorRole: auth.session.role, targetRole: values.role, homeBranchId: values.role === "STAFF" ? values.homeBranchId : null } });
        return created.insertId;
      });
      return json({ id: createdId }, { status: 201 });
    } catch {
      return json({ error: "That email address or phone is already registered." }, { status: 409 });
    }
  }
  if (request.method === "PATCH" && id) {
    const parsed = z.object({ firstName: z.string().trim().min(2).max(100).optional(), lastName: z.string().trim().min(2).max(100).optional(), phone: z.string().trim().max(30).optional(), role: z.enum(["STAFF", "ADMIN"]).optional(), homeBranchId: z.coerce.number().int().positive().nullable().optional(), isActive: z.boolean().optional(), password: z.string().min(8).regex(/[a-z]/).regex(/[A-Z]/).regex(/[0-9]/).optional() }).safeParse(await body(request));
    if (!parsed.success) return json({ error: "Check the staff details." }, { status: 400 });
    const [target] = await db.select({ id: users.id, role: users.role, homeBranchId: users.homeBranchId, isActive: users.isActive }).from(users).where(and(eq(users.id, id), isNull(users.deletedAt))).limit(1);
    if (!target) return json({ error: "Staff account not found." }, { status: 404 });
    if (!canManageTeamAccount(auth.session.role, target.role)) return json({ error: target.role === "SUPER_ADMIN" ? "The pharmacy owner account cannot be changed here." : "Only the pharmacy owner can manage administrator accounts." }, { status: 403 });
    if (parsed.data.role && !canGrantTeamRole(auth.session.role, parsed.data.role)) return json({ error: "Only the pharmacy owner can grant administrator access." }, { status: 403 });
    const { password, ...values } = parsed.data;
    if (id === auth.session.userId && values.isActive === false) return json({ error: "You cannot suspend your own account." }, { status: 400 });
    const resultingRole = values.role ?? target.role;
    const resultingBranchId = values.homeBranchId === undefined ? target.homeBranchId : values.homeBranchId;
    if (resultingRole === "STAFF") {
      if (!resultingBranchId) return json({ error: "Assign this staff account to an active shop." }, { status: 400 });
      const [branch] = await db.select({ id: branches.id }).from(branches).where(and(eq(branches.id, resultingBranchId), eq(branches.isActive, true))).limit(1);
      if (!branch) return json({ error: "The selected shop is inactive or unavailable." }, { status: 400 });
    }
    const sessionsMustBeRevoked = Boolean(password) || values.role !== undefined || values.homeBranchId !== undefined || values.isActive !== undefined;
    await db.transaction(async (tx) => {
      await tx.update(users).set({ ...values, homeBranchId: resultingRole === "STAFF" ? resultingBranchId : null, phone: values.phone === "" ? null : values.phone, ...(password ? { passwordHash: await hash(password, 12), forcePasswordChange: true } : {}) }).where(eq(users.id, id));
      if (target.role !== resultingRole) {
        await tx.delete(staffPermissions).where(eq(staffPermissions.userId, id));
        if (resultingRole === "STAFF") await tx.insert(staffPermissions).values(DEFAULT_STAFF_PERMISSIONS.map((permission) => ({ userId: id, permission, grantedBy: auth.session.userId })));
      }
      if (values.isActive === false) await tx.delete(twoFactorChallenges).where(eq(twoFactorChallenges.userId, id));
      if (sessionsMustBeRevoked) await tx.update(authSessions).set({ revokedAt: new Date() }).where(and(eq(authSessions.userId, id), isNull(authSessions.revokedAt)));
      await tx.insert(activityLogs).values({ actorId: auth.session.userId, action: "STAFF_ACCOUNT_UPDATED", entityType: "USER", entityId: String(id), metadata: { actorRole: auth.session.role, before: { role: target.role, homeBranchId: target.homeBranchId, isActive: target.isActive }, after: { role: resultingRole, homeBranchId: resultingRole === "STAFF" ? resultingBranchId : null, isActive: values.isActive ?? target.isActive }, passwordReset: Boolean(password), sessionsRevoked: sessionsMustBeRevoked } });
    });
    return json({ ok: true });
  }
  if (request.method === "DELETE" && id) {
    if (id === auth.session.userId) return json({ error: "You cannot delete your own account." }, { status: 400 });
    const [target] = await db.select({ role: users.role }).from(users).where(and(eq(users.id, id), isNull(users.deletedAt))).limit(1);
    if (!target) return json({ error: "Staff account not found." }, { status: 404 });
    if (!canManageTeamAccount(auth.session.role, target.role)) return json({ error: target.role === "SUPER_ADMIN" ? "The pharmacy owner account cannot be deleted here." : "Only the pharmacy owner can delete administrator accounts." }, { status: 403 });
    await db.transaction(async tx => {
      await tx.delete(twoFactorChallenges).where(eq(twoFactorChallenges.userId, id));
      await tx.update(authSessions).set({ revokedAt: new Date() }).where(and(eq(authSessions.userId, id), isNull(authSessions.revokedAt)));
      await tx.update(users).set({ isActive: false, twoFactorEnabled: false, deletedAt: new Date(), passwordHash: await hash(randomUUID() + randomUUID(), 12) }).where(eq(users.id, id));
      await tx.insert(activityLogs).values({ actorId: auth.session.userId, action: "STAFF_ACCOUNT_DELETED", entityType: "USER", entityId: String(id), metadata: { actorRole: auth.session.role, formerRole: target.role } });
    });
    return json({ ok: true });
  }
  return json({ error: "Method not allowed." }, { status: 405 });
}

export async function handleStaffPermissions(request: Request, id: number) {
  const auth = await requireSession(request, [...admins]);
  if ("response" in auth) return auth.response;
  if (request.method !== "PATCH") return json({ error: "Method not allowed." }, { status: 405 });
  const parsed = z.object({ permissions: z.array(z.string()).max(STAFF_PERMISSION_VALUES.length) }).safeParse(await body(request));
  if (!parsed.success) return json({ error: "Choose valid staff permissions." }, { status: 400 });
  const requested = normalizeStaffPermissions(parsed.data.permissions);
  if (requested.length !== new Set(parsed.data.permissions).size) return json({ error: "One or more permissions are invalid or duplicated." }, { status: 400 });
  const db = getDb();
  const [target] = await db.select({ id: users.id, role: users.role, firstName: users.firstName, lastName: users.lastName }).from(users).where(and(eq(users.id, id), isNull(users.deletedAt))).limit(1);
  if (!target) return json({ error: "Staff account not found." }, { status: 404 });
  if (target.role !== "STAFF") return json({ error: "Granular permissions apply to staff accounts. Administrators already have full access." }, { status: 409 });
  if (!canManageTeamAccount(auth.session.role, target.role)) return json({ error: "You cannot manage permissions for this account." }, { status: 403 });
  const before = normalizeStaffPermissions((await db.select({ permission: staffPermissions.permission }).from(staffPermissions).where(eq(staffPermissions.userId, id))).map((row) => row.permission));
  // Administrators do not see profit themselves, so they cannot hand it out.
  if (auth.session.role !== "SUPER_ADMIN" && before.includes("PROFIT_VIEW") !== requested.includes("PROFIT_VIEW")) return json({ error: "Only the owner can give or take the \"See profit\" permission." }, { status: 403 });
  await db.transaction(async (tx) => {
    await tx.delete(staffPermissions).where(eq(staffPermissions.userId, id));
    if (requested.length) await tx.insert(staffPermissions).values(requested.map((permission) => ({ userId: id, permission, grantedBy: auth.session.userId })));
    await tx.update(authSessions).set({ revokedAt: new Date() }).where(and(eq(authSessions.userId, id), isNull(authSessions.revokedAt)));
    await tx.insert(activityLogs).values({ actorId: auth.session.userId, action: "STAFF_PERMISSIONS_UPDATED", entityType: "USER", entityId: String(id), metadata: { actorRole: auth.session.role, staffName: `${target.firstName} ${target.lastName}`, before, after: requested, sessionsRevoked: true } });
  });
  return json({ ok: true, permissions: requested, message: "Permissions saved. The staff member must sign in again." });
}

export async function handleStores(request: Request, id?: number) {
  const auth = await requireSession(request, [...admins]);
  if ("response" in auth) return auth.response;
  const db = getDb();
  if (request.method === "GET" && !id) return json({ stores: await db.select().from(branches).orderBy(desc(branches.createdAt)) });
  const schema = z.object({ name: z.string().trim().min(2).max(150), code: z.string().trim().min(2).max(30).transform((value) => value.toUpperCase()), phone: z.string().trim().min(7).max(30), email: z.string().trim().email().or(z.literal("")), address: z.string().trim().min(4), latitude:z.coerce.number().min(-90).max(90).nullable().optional(), longitude:z.coerce.number().min(-180).max(180).nullable().optional(), openingHours:z.record(z.string(),z.string()).nullable().optional(), deliveryAreas:z.array(z.string().trim().min(1).max(120)).max(100).optional() });
  if (request.method === "POST" && !id) {
    const parsed = schema.safeParse(await body(request));
    if (!parsed.success) return json({ error: parsed.error.issues[0]?.message || "Check the store details." }, { status: 400 });
    try {
      const created = await db.transaction(async (tx) => { const [store] = await tx.insert(branches).values({ ...parsed.data, latitude:parsed.data.latitude?.toString()??null,longitude:parsed.data.longitude?.toString()??null,email: parsed.data.email || null, isActive: true }); const catalogue = await tx.select({ id: products.id }).from(products); if (catalogue.length) await tx.insert(branchInventory).values(catalogue.map((product) => ({ branchId: store.insertId, productId: product.id, quantityAvailable: 0, quantityReserved: 0, reorderLevel: 5, updatedBy: auth.session.userId }))); return store; });
      return json({ id: created.insertId }, { status: 201 });
    } catch { return json({ error: "That store code is already in use." }, { status: 409 }); }
  }
  if (request.method === "PATCH" && id) {
    const parsed = schema.partial().extend({ isActive: z.boolean().optional() }).safeParse(await body(request));
    if (!parsed.success) return json({ error: parsed.error.issues[0]?.message || "Check the store details." }, { status: 400 });
    await db.update(branches).set({ ...parsed.data, latitude:parsed.data.latitude===undefined?undefined:parsed.data.latitude?.toString()??null,longitude:parsed.data.longitude===undefined?undefined:parsed.data.longitude?.toString()??null,email: parsed.data.email === "" ? null : parsed.data.email }).where(eq(branches.id, id));
    return json({ ok: true });
  }
  return json({ error: "Method not allowed." }, { status: 405 });
}

/** A recipient whose name fields are safe to drop into HTML. */
function safeName<T extends { firstName?: string | null; lastName?: string | null; fullName?: string | null }>(customer: T) {
  const clean = (value: string | null | undefined) =>
    value === null || value === undefined ? value : String(value).replace(/[<>&"]/g, "");
  return { ...customer, firstName: clean(customer.firstName), lastName: clean(customer.lastName), fullName: clean(customer.fullName) };
}

export async function handleCampaigns(request: Request) {
  const auth = await requireTeamPermission(request, "CAMPAIGNS_MANAGE");
  if ("response" in auth) return auth.response;
  const parsed = z.object({ name:z.string().trim().min(2).max(180),channel:z.enum(["EMAIL","SMS","EMAIL_AND_SMS"]),subject:z.string().trim().max(220).optional().default(""),message:z.string().trim().min(2).max(3000),audience:z.enum(["MARKETING_CUSTOMERS","ORDER_CUSTOMERS","ALL_CONTACTS"]).default("MARKETING_CUSTOMERS"),lookbackDays:z.coerce.number().int().min(0).max(3650).default(0) }).safeParse(await body(request));
  if (!parsed.success) return json({ error: parsed.error.issues[0]?.message || "Invalid campaign." }, { status: 400 });
  const db = getDb();
  const [settings] = await db.select().from(siteSettings).limit(1);
  const since=parsed.data.lookbackDays?new Date(Date.now()-parsed.data.lookbackDays*86400000):null;
  const [registered,orderContacts]=await Promise.all([
    parsed.data.audience!=="ORDER_CUSTOMERS"?db.select({email:users.email,phone:users.phone,firstName:users.firstName,lastName:users.lastName,fullName:sql<string|null>`null`}).from(users).where(and(eq(users.role,"CUSTOMER"),eq(users.isActive,true),eq(users.marketingConsent,true),...(since?[gte(users.createdAt,since)]:[]))):Promise.resolve([]),
    // Everyone who has bought, online, at the till or as a walk-in, including the M-Pesa number that paid.
    parsed.data.audience!=="MARKETING_CUSTOMERS"?loadSaleContactRows(since).then((rows)=>rows.map((row)=>({email:row.email,phone:row.phone,firstName:null,lastName:null,fullName:row.name||row.payerName||null}))):Promise.resolve([]),
  ]);
  // One message per person: the same number however written, or the same email, is one person; "Walk-in"
  // and numbers that are not Kenyan mobiles are left out.
  const customers=campaignContacts([...registered,...orderContacts]);
  const wantsEmail = parsed.data.channel !== "SMS", wantsSms = parsed.data.channel !== "EMAIL";
  if(wantsEmail&&(!process.env.SMTP_HOST||!process.env.SMTP_USER||!process.env.SMTP_PASSWORD))return json({error:"Configure the cPanel SMTP mailbox in api-service/.env first."},{status:400});
  // Credentials live in the API environment, not in settings: nobody in the admin has
  // to hold them, and marketing cannot be sent under the transactional sender ID.
  if (wantsSms && !smsConfiguration()) return json({ error: "Bulk SMS is not configured. Add the Celcom credentials and a promotional sender ID to the API environment." }, { status: 400 });
  const {audience:_audience,lookbackDays:_lookbackDays,...campaignData}=parsed.data;
  const [created] = await db.insert(campaigns).values({ ...campaignData, subject: parsed.data.subject || null, status: "SENDING", recipientCount: customers.length, createdBy: auth.session.userId });
  let successCount = 0, failureCount = 0;
  try {
    // Content blocks are fetched once and reused for every recipient; only the merge
    // fields differ per person, so nothing is queried per customer.
    const contentIndex = await loadCampaignContent(extractContentReferences(parsed.data.message), storefrontOrigin());
    const resolveContent = campaignContentResolver(contentIndex);
    const mergeContext = { pharmacyName: settings?.pharmacyName, pharmacyPhone: settings?.phone, storefrontUrl: storefrontOrigin().replace(/^https?:\/\//, "") };
    const personalised = isPersonalised(parsed.data.message);

    if (wantsEmail) {
      const withEmail = customers.filter((customer) => Boolean(customer.email));
      const subject = parsed.data.subject || parsed.data.name;
      if (personalised) {
        // Every body differs, so a single bulk send is impossible — each is composed
        // and sent for its own recipient.
        for (const customer of withEmail) {
          const body = renderContentBlocks(renderMergeFields(campaignBodyHtml(parsed.data.message), safeName(customer), mergeContext), "EMAIL", resolveContent);
          const outcome = await sendEmail({ to: customer.email as string, subject, message: stripHtml(body), html: campaignEmailHtml(body, mergeContext.pharmacyName || "Healthfield Pharmacy") });
          if (outcome.sent) successCount += 1; else failureCount += 1;
        }
      } else {
        const body = renderContentBlocks(renderMergeFields(campaignBodyHtml(parsed.data.message), {}, mergeContext), "EMAIL", resolveContent);
        const html = campaignEmailHtml(body, mergeContext.pharmacyName || "Healthfield Pharmacy");
        for (const customer of withEmail) {
          const outcome = await sendEmail({ to: customer.email as string, subject, message: stripHtml(body), html });
          if (outcome.sent) successCount += 1; else failureCount += 1;
        }
      }
    }
    if (wantsSms) {
      // marketingSms guarantees the opt-out, and MARKETING routes the send through the
      // promotional sender ID rather than the transactional one.
      const compose = (customer: MergeRecipient) =>
        marketingSms(renderContentBlocks(renderMergeFields(parsed.data.message, customer, mergeContext), "SMS", resolveContent));
      if (personalised) {
        // One request per recipient, because each body carries a different name. This
        // costs more API calls than a bulk send, which is the price of personalisation.
        for (const customer of customers.filter((entry) => Boolean(entry.phone))) {
          const outcome = await sendSms({ to: customer.phone as string, message: compose(customer), purpose: "MARKETING", campaignId: created.insertId });
          successCount += outcome.sent;
          failureCount += outcome.failed;
        }
      } else {
        const outcome = await sendSms({
          to: customers.map((customer) => customer.phone),
          message: compose({}),
          purpose: "MARKETING",
          campaignId: created.insertId,
        });
        successCount += outcome.sent;
        failureCount += outcome.failed;
        if (outcome.skipped) console.warn("Campaign SMS skipped", { campaign: parsed.data.name, reason: outcome.skipped });
      }
    }
    await db.update(campaigns).set({ status: failureCount ? "FAILED" : "SENT", successCount, failureCount, sentAt: new Date() }).where(eq(campaigns.id, created.insertId));
  } catch { failureCount = customers.length; await db.update(campaigns).set({ status: "FAILED", successCount, failureCount }).where(eq(campaigns.id, created.insertId)); }
  return json({ ok: failureCount === 0, id: created.insertId, recipientCount: customers.length, successCount, failureCount }, { status: failureCount ? 502 : 201 });
}

/**
 * Applies the patient's buy-now selection to an approved prescription.
 *
 * The prescription and its authorised quantities are never altered. This only
 * rewrites the unpaid proposal order, so a patient who cannot afford everything can
 * pay for part of it now and return for the rest later, while a course-bound line
 * stays all-or-nothing.
 */
export async function handlePrescriptionSelection(request: Request, prescriptionId: number) {
  const auth = await requireSession(request, ["CUSTOMER"]);
  if ("response" in auth) return auth.response;
  if (request.method !== "PATCH") return json({ error: "Method not allowed." }, { status: 405 });
  const parsed = z.object({
    selections: z.array(z.object({ id: z.number().int().positive(), quantity: z.number().int().min(0).max(99) })).max(50),
  }).safeParse(await body(request));
  if (!parsed.success) return json({ error: parsed.error.issues[0]?.message || "Check the medicines you selected." }, { status: 400 });

  const db = getDb();
  try {
    const result = await db.transaction(async (tx) => {
      const [record] = await tx.select().from(prescriptions).where(and(eq(prescriptions.id, prescriptionId), eq(prescriptions.customerId, auth.session.userId))).limit(1).for("update");
      if (!record || record.status !== "APPROVED" || !record.orderId) throw new PrescriptionWorkflowError("This prescription is not ready for checkout.");
      const [order] = await tx.select().from(orders).where(eq(orders.id, record.orderId)).limit(1).for("update");
      if (!order) throw new PrescriptionWorkflowError("The proposed order could not be found.", 404);
      if (order.paymentStatus === "PAID") throw new PrescriptionWorkflowError("This order is already paid and cannot be changed.");
      if (order.status !== "AWAITING_PAYMENT") throw new PrescriptionWorkflowError("This order is no longer awaiting payment.");
      // Same guard the pharmacist repricing path uses: never move the total out from
      // under a payment that Safaricom may still confirm.
      const attempts = await tx.select({ status: paymentTransactions.status }).from(paymentTransactions).where(eq(paymentTransactions.orderId, order.id));
      if (attempts.some((payment) => !["FAILED", "CANCELLED"].includes(payment.status)))
        throw new PrescriptionWorkflowError("A payment on this order is still being confirmed. Wait for it to finish before changing the medicines.");

      const items = await tx.select().from(prescriptionRequestItems).where(eq(prescriptionRequestItems.prescriptionId, prescriptionId)).orderBy(prescriptionRequestItems.id);
      const payable = items.filter((item) => item.availability !== "UNAVAILABLE" && item.approvedQuantity && item.unitPrice && item.productId);
      const resolved = resolveDispenseSelection(
        payable.map((item) => ({ id: item.id, approvedQuantity: Number(item.approvedQuantity), dispenseRule: item.dispenseRule as DispenseRule, minimumQuantity: item.minimumQuantity })),
        parsed.data.selections,
      );

      const chosen = resolved.filter((line) => !line.deferred);
      const lines = chosen.map((line) => {
        const item = payable.find((entry) => entry.id === line.id)!;
        return { item, quantity: line.quantity, lineTotal: Number(item.unitPrice) * line.quantity };
      });
      const productIds = lines.map((line) => line.item.productId!);
      const stockRows = productIds.length
        ? await tx.select({ productId: branchInventory.productId, available: sql<number>`sum(greatest(${branchInventory.quantityAvailable} - ${branchInventory.quantityReserved}, 0))` }).from(branchInventory).where(inArray(branchInventory.productId, productIds)).groupBy(branchInventory.productId)
        : [];
      const stock = new Map(stockRows.map((row) => [row.productId, Number(row.available)]));
      // Same snapshot rule as every other order line.
      const costRows = productIds.length
        ? await tx.select({ id: products.id, costPrice: products.costPrice }).from(products).where(inArray(products.id, productIds))
        : [];
      const checkoutCosts = new Map(costRows.flatMap((row) => (row.costPrice == null ? [] : [[row.id, row.costPrice] as const])));
      const short = lines.filter((line) => (stock.get(line.item.productId!) || 0) < line.quantity);
      if (short.length) throw new PrescriptionWorkflowError(`Only limited stock remains for ${short.map((line) => line.item.productName).join(", ")}. Reduce the quantity or ask the pharmacy to recheck.`);

      for (const line of resolved)
        await tx.update(prescriptionRequestItems).set({ selectedQuantity: line.quantity, deferred: line.deferred }).where(eq(prescriptionRequestItems.id, line.id));

      const subtotal = lines.reduce((sum, line) => sum + line.lineTotal, 0);
      const selectionVat = await onlineVatFor(subtotal);
      await tx.delete(orderItems).where(eq(orderItems.orderId, order.id));
      await tx.insert(orderItems).values(lines.map((line) => ({
        orderId: order.id,
        productId: line.item.productId,
        productName: line.item.productName,
        quantity: line.quantity,
        unitPrice: line.item.unitPrice!,
        lineTotal: line.lineTotal.toFixed(2),
        unitCost: checkoutCosts.get(line.item.productId!) ?? null,
      })));
      // The checkout token is cleared so a stale tab cannot pay the previous total.
      await tx.update(orders).set({ checkoutToken: null, subtotal: subtotal.toFixed(2), vat: selectionVat.amount.toFixed(2), vatRate: selectionVat.rate.toFixed(2), total: selectionVat.payable.toFixed(2) }).where(eq(orders.id, order.id));
      await tx.insert(activityLogs).values({
        actorId: auth.session.userId, action: "PRESCRIPTION_SELECTION_UPDATED", entityType: "prescription", entityId: String(prescriptionId),
        metadata: { orderId: order.id, buyingNow: chosen.length, deferred: resolved.length - chosen.length, subtotal },
      });
      return { subtotal, buyingNow: chosen.length, deferred: resolved.length - chosen.length };
    });
    return json({ ok: true, ...result });
  } catch (error) {
    if (error instanceof DispensingError) return json({ error: error.message }, { status: error.status });
    if (error instanceof PrescriptionWorkflowError) return json({ error: error.message }, { status: error.status });
    console.error("Prescription selection failed", { prescriptionId, error });
    return json({ error: "The selection could not be saved. Please try again." }, { status: 500 });
  }
}
