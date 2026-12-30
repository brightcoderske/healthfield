/**
 * Limits that follow the account or the phone number instead of the internet address.
 *
 * An address arrives in a header the sender can write, so counting by address alone lets one
 * person look like thousands. These counts cannot be escaped that way.
 */
import { createHash } from "node:crypto";
import type { SharedCache } from "./cache.ts";

type Limits = Pick<SharedCache, "get" | "set" | "rateLimited" | "fallback">;
const WINDOW = 15 * 60;
const FAMILIAR_FOR = 60 * 60 * 24 * 60;
// Hashed so no email address or phone number is ever stored as a key.
const mark = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 32);

export const LOGIN_ATTEMPTS = 20;
export const EMAILS_SENT = 5;
export const ORDERS_PLACED = 10;
export const PRESCRIPTIONS_SENT = 15;

const familiarKey = (email: string, ip: string) => `login-familiar:${mark(`${email}|${ip}`)}`;

/**
 * Counts one sign-in attempt on an account. An address that has signed in to this account
 * before is counted on its own, so a stranger guessing passwords uses up the strangers' tries
 * and does not lock the real person out.
 */
export async function loginLimited(cache: Limits, email: string, ip: string): Promise<boolean> {
  const key = familiarKey(email, ip);
  const familiar = (await cache.get(key)) ?? (await cache.fallback.get(key));
  return cache.rateLimited(`login-account:${mark(familiar ? `${email}|${ip}` : email)}`, LOGIN_ATTEMPTS, WINDOW);
}
/** Also kept in this process's memory, so it holds where there is no Redis. */
export async function rememberLogin(cache: Limits, email: string, ip: string) {
  const key = familiarKey(email, ip);
  await cache.fallback.set(key, "1", FAMILIAR_FOR);
  await cache.set(key, "1", FAMILIAR_FOR);
}

/** Password-reset and verification emails, so nobody's inbox can be flooded from our address. */
export const emailLimited = (cache: Limits, action: string, email: string) => cache.rateLimited(`${action}-account:${mark(email)}`, EMAILS_SENT, WINDOW);

/** New orders for one phone number, however the number was typed. */
export const orderLimited = (cache: Limits, phone: string) => cache.rateLimited(`order-phone:${mark(phone.replace(/\D/g, "").slice(-9))}`, ORDERS_PLACED, WINDOW);

export const prescriptionLimited = (cache: Limits, userId: number) => cache.rateLimited(`prescription-user:${userId}`, PRESCRIPTIONS_SENT, WINDOW);
