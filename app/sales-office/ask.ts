import { nairobiDateTime } from "@/lib/pos";

export const money = (value: number) => `${value < 0 ? "−" : ""}KES ${Math.abs(value).toLocaleString("en-KE", { minimumFractionDigits: Number.isInteger(value) ? 0 : 2, maximumFractionDigits: 2 })}`;
export const when = (value: string) => nairobiDateTime(value);
export const method = (name: string) => ({ CASH: "Cash", MPESA_EXPRESS: "M-PESA prompt", MANUAL_MPESA: "M-PESA till number", MPESA: "M-PESA", SPLIT: "Cash and M-PESA", CASH_ON_DELIVERY: "Cash on delivery" })[name] ?? name.replaceAll("_", " ").toLowerCase();

/** One request that always answers with either data or words to show. */
export async function ask<T>(path: string, body?: unknown): Promise<{ data: T; error: "" } | { data: null; error: string }> {
  const response = await fetch(path, body === undefined ? { cache: "no-store" } : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
  const answer = await response?.json().catch(() => null);
  if (response?.ok && answer) return { data: answer as T, error: "" };
  return { data: null, error: answer?.error || (response?.status === 401 ? "Your sign-in has ended. Sign in again." : "This could not be loaded. Check the internet and try again.") };
}
