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
