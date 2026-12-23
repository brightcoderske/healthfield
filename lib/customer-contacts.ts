/**
 * Customers added by the pharmacy team rather than registered online. An account needs an email address
 * (sign-in, password resets and receipts all use it), so a customer added with only a phone number gets
 * a stand-in address on the reserved .invalid domain: it can never receive mail, and every sender skips
 * it. When that customer later registers online with the same phone number, the stand-in is replaced
 * by their real address. Kept pure so it can be tested.
 */
export const NO_EMAIL_DOMAIN = "no-email.invalid";

export function placeholderEmail(token: string) {
  return `customer-${token.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 24)}@${NO_EMAIL_DOMAIN}`;
}

export function isPlaceholderEmail(email: string | null | undefined) {
  return Boolean(email && email.trim().toLowerCase().endsWith(`@${NO_EMAIL_DOMAIN}`));
}

/** The address to write to or show, or null when the customer has none. */
export function realEmail(email: string | null | undefined) {
  const value = email?.trim() || "";
  return value && !isPlaceholderEmail(value) ? value : null;
}

/** "Jane Wanjiru Kamau" → first "Jane", last "Wanjiru Kamau". One word leaves the last name empty. */
export function splitFullName(name: string) {
  const words = name.trim().split(/\s+/).filter(Boolean);
  return { firstName: words[0] ?? "", lastName: words.slice(1).join(" ") };
}

/**
 * A Kenyan mobile number in the 07…/01… form customers type when they register, or null when it is not
 * one. Accepts spaces, dashes, 254… and +254….
 */
export function localKenyanPhone(value: string) {
  const digits = value.replace(/\D/g, "");
  const national = /^254[17]\d{8}$/.test(digits) ? digits.slice(3)
    : /^0[17]\d{8}$/.test(digits) ? digits.slice(1)
    : /^[17]\d{8}$/.test(digits) ? digits
    : null;
  return national ? `0${national}` : null;
}

/** The ways the same number may already be stored: as typed at registration, or in international form. */
export function phoneVariants(localPhone: string) {
  const national = localPhone.replace(/^0/, "");
  return [localPhone, `254${national}`, `+254${national}`, `+254 ${national}`, `${localPhone.slice(0, 4)} ${localPhone.slice(4, 7)} ${localPhone.slice(7)}`];
}

/** What sign-up needs to know about an account that already has the email or phone being registered. */
export type ExistingAccount = {
  id: number;
  role: string;
  lastLoginAt?: unknown;
  emailVerifiedAt: unknown;
  termsAcceptedAt: unknown;
  /** Whether any order is linked to the account. */
  hasOrders: boolean;
};

/**
 * Whether a nullable date column really holds a date. The production database stores "no date" in some
 * older columns as a zero date, which the driver reads back as an invalid Date: that is no date too.
 */
export function hasStoredDate(value: unknown) {
  if (value === null || value === undefined || value === "") return false;
  if (value instanceof Date) return !Number.isNaN(value.getTime()) && value.getTime() > 0;
  return !String(value).startsWith("0000-00-00");
}

/**
 * An entry the pharmacy added (Add customer, or from the list of people who have bought) that nobody
 * has used yet: terms never accepted and email never verified. Online registration always accepts the
 * terms, and a customer cannot sign in before verifying their email, so neither can have happened.
 * The last sign-in date is not used: on the production database it can be filled in by the database
 * itself whenever the row changes.
 */
export function isUnusedPharmacyEntry(account: ExistingAccount) {
  return account.role === "CUSTOMER" && !hasStoredDate(account.termsAcceptedAt) && !hasStoredDate(account.emailVerifiedAt);
}

export type SignUpPlan =
  | { kind: "create" }
  | { kind: "claim"; id: number; removeIds: number[] }
  | { kind: "conflict"; field: "email" | "phone" };

/**
 * Registering when the pharmacy has already added the customer. A matching email takes the entry over
 * (signing in still needs that email verified, so only its owner can finish). A matching phone number
 * takes it over only when nothing has been ordered on it, since the number alone proves nothing. Other
 * unused entries for the same person are folded in, so one person ends with one account.
 */
export function signUpPlan(emailOwner: ExistingAccount | null, phoneOwners: ExistingAccount[]): SignUpPlan {
  if (emailOwner && !isUnusedPharmacyEntry(emailOwner)) return { kind: "conflict", field: "email" };
  const others = phoneOwners.filter((account) => account.id !== emailOwner?.id);
  const foldable = (account: ExistingAccount) => isUnusedPharmacyEntry(account) && !account.hasOrders;
  if (others.some((account) => !foldable(account))) return { kind: "conflict", field: "phone" };
  if (emailOwner) return { kind: "claim", id: emailOwner.id, removeIds: others.map((account) => account.id) };
  if (!others.length) return { kind: "create" };
  return { kind: "claim", id: others[0].id, removeIds: others.slice(1).map((account) => account.id) };
}
