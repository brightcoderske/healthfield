/** Prices arrive as numbers or as decimal strings depending on the view; both must be safe. */
export function amount(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number.parseFloat(String(value ?? ""));
  return Number.isFinite(parsed) ? parsed : 0;
}

// Written by hand because Intl differs between Android and iPhone engines.
export function ksh(value: unknown): string {
  const [whole, cents] = amount(value).toFixed(2).split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `KES ${grouped}${cents === "00" ? "" : `.${cents}`}`;
}

export function sellingPrice(item: { price: unknown; discountPrice?: unknown }): number {
  const price = amount(item.price);
  const discount = amount(item.discountPrice);
  return discount > 0 && discount < price ? discount : price;
}

const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function shortDate(value: unknown): string {
  const date = new Date(String(value ?? ""));
  return Number.isNaN(date.getTime()) ? "" : `${date.getDate()} ${months[date.getMonth()]} ${date.getFullYear()}`;
}

const statuses: Record<string, string> = {
  NEW: "Received", AWAITING_PAYMENT: "Awaiting payment", CONFIRMED: "Confirmed", UNDER_REVIEW: "Under review",
  BEING_FULFILLED: "Being prepared", PARTIALLY_READY: "Partly ready", READY_FOR_DISPATCH: "Ready for dispatch",
  OUT_FOR_DELIVERY: "Out for delivery", READY_FOR_PICKUP: "Ready for pickup", COMPLETED: "Completed", CANCELLED: "Cancelled",
};
export const orderStatus = (status: unknown) => statuses[String(status)] ?? "Processing";

/** Product descriptions are written as HTML in the admin; the app shows them as plain text. */
export function plainText(html: unknown): string {
  return String(html ?? "")
    .replace(/<li[^>]*>/gi, "\n• ")
    .replace(/<\/(p|div|h[1-6]|ul|ol)>|<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#0?39;|&rsquo;/g, "'").replace(/&amp;/g, "&")
    .replace(/[ \t]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** The small copy the API keeps beside each stored picture, so phones do not download originals. */
export function smallImage(url: string | null | undefined, width: 400 | 800 = 400): string | null {
  if (!url) return null;
  const stored = /^(.*\/uploads\/products\/[a-zA-Z0-9-]+)\.(?:jpe?g|png|webp|avif|bmp|tiff?)(?:\?.*)?$/i.exec(url);
  return stored ? `${stored[1]}-${width}.webp` : url;
}

/** One card per product: its colours and sizes are chosen on the product page. */
export function onePerGroup<T extends { id: number; variantOf?: number | null }>(products: T[]): T[] {
  const seen = new Set<number>();
  return products.filter((product) => {
    const group = product.variantOf ?? product.id;
    if (seen.has(group)) return false;
    seen.add(group);
    return true;
  });
}

/** Reads a saved basket. Anything unreadable is dropped rather than allowed to break the app. */
export function readCart(saved: string | null): Record<number, number> {
  try {
    const parsed: unknown = JSON.parse(saved || "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed)
      .map(([id, quantity]) => [Number(id), Math.min(99, Math.floor(Number(quantity)))] as const)
      .filter(([id, quantity]) => Number.isInteger(id) && id > 0 && quantity > 0));
  } catch {
    return {};
  }
}

const prescriptionStatuses: Record<string, string> = {
  RECEIVED: "Received", UNDER_REVIEW: "Being reviewed", MORE_INFORMATION_REQUIRED: "More information needed", APPROVED: "Approved", DECLINED: "Not approved",
};
export const prescriptionStatus = (status: unknown) => prescriptionStatuses[String(status)] ?? "Being reviewed";

/** Tax on top of the shelf price, rounded to the cent the way the server does it. */
export function vatOn(subtotal: number, vat: { enabled?: boolean; rate?: unknown } | undefined): number {
  return vat?.enabled ? Math.round(subtotal * amount(vat.rate)) / 100 : 0;
}

/** The same basket always reads the same, whatever order things were added in. */
export const cartSignature = (cart: Record<number, number>) => Object.entries(cart).map(([id, quantity]) => `${id}x${quantity}`).sort().join(",");
