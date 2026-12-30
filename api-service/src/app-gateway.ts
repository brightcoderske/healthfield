/**
 * The entrance the mobile app uses: /v1/app/<something>.
 *
 * Every other API route needs API_SHARED_SECRET, which only our own servers hold. The mobile
 * app cannot hold it: anything shipped inside an app can be read out of it. So the app gets
 * this short list of customer routes instead, open to anyone the way the website itself is,
 * and signs customers in with the same session tokens. Nothing for staff, the admin or the
 * till is reachable here, and anything not on the list does not exist.
 *
 * The website reads several of these views on the server and shows only part of them, so they
 * carry things a customer must never receive (what the shop paid for a product, who served an
 * order). Those answers are therefore rebuilt from a list of allowed fields: a column added to
 * the database later stays private until someone adds it here.
 *
 * Needs no database or server, so the rules can be tested on their own.
 */
import { richTextToSafeHtml } from "../../lib/rich-text-content.ts";

export const APP_PREFIX = "/v1/app/";

type Row = Record<string, unknown>;
type Shape = (data: Row) => Row;
export type AppRoute = { pathname: string; shape?: Shape };

const pick = (value: unknown, fields: readonly string[]): Row => {
  const source = (value && typeof value === "object" ? value : {}) as Row;
  return Object.fromEntries(fields.filter((field) => field in source).map((field) => [field, source[field]]));
};
const pickAll = (value: unknown, fields: readonly string[]) => (Array.isArray(value) ? value.map((row) => pick(row, fields)) : []);

const cardFields = ["id", "name", "imageUrl", "price", "discountPrice", "packSize", "prescriptionRequired", "brand", "categoryId", "shortDescription", "groupName", "variantOf", "variantLabel", "variantName", "variantOrder", "rating", "reviewCount", "onOffer", "isFeatured"] as const;
const productFields = [...cardFields, "description", "productForm", "strength", "activeIngredient"] as const;
const variantFields = ["id", "variantLabel", "variantOrder", "price", "discountPrice", "imageUrl"] as const;
const orderFields = ["id", "orderNumber", "fulfilmentMethod", "deliveryAddress", "deliveryArea", "status", "paymentStatus", "paymentMethod", "paymentReference", "amountPaid", "subtotal", "deliveryFee", "discount", "vat", "vatRate", "total", "createdAt"] as const;
const orderItemFields = ["id", "productId", "productName", "quantity", "unitPrice", "lineTotal", "offerTitle"] as const;

const home: Shape = (data) => ({
  catalog: pickAll(data.catalog, cardFields),
  categories: pickAll(data.categories, ["id", "name", "slug", "parentId", "featuredOnStorefront"]),
  conditions: pickAll(data.conditions, ["id", "name"]),
  promotions: pickAll(data.promotions, ["id", "title", "imageUrl", "productId", "offerSlug", "offerSlugs"]),
  contact: pick(data.contact, ["phone", "whatsapp", "supportEmail", "address", "openingHours", "deliveryMessage", "licenceTitle", "licenceNumber"]),
});
const list: Shape = (data) => ({ products: pickAll(data.products, cardFields), capped: Boolean(data.capped) });
// Older descriptions use the editor's own marks ({b|bold}); the app is sent what the website shows.
const withReadableDescription = (row: Row): Row => (typeof row.description === "string" ? { ...row, description: richTextToSafeHtml(row.description) } : row);
const product: Shape = (data) => ({
  product: withReadableDescription(pick(data.product, productFields)),
  optionName: data.optionName ?? null,
  variants: pickAll(data.variants, variantFields),
  rating: data.rating ?? null,
  reviewCount: data.reviewCount ?? 0,
  related: pickAll(data.related, cardFields),
});
const prescriptionFields = ["id", "status", "pharmacistNotes", "createdAt", "reviewedAt", "orderNumber", "paymentStatus"] as const;
const account: Shape = (data) => ({ orders: pickAll(data.orders, orderFields), prescriptions: pickAll(data.prescriptions, prescriptionFields) });
const prescription: Shape = (data) => ({
  request: pick(data.request, prescriptionFields),
  items: pickAll(data.items, ["id", "productName", "requestedQuantity", "approvedQuantity", "unitPrice", "availability", "pharmacistNote"]),
  order: data.order ? pick(data.order, orderFields) : null,
});
const checkout: Shape = (data) => ({
  customer: data.customer ? pick(data.customer, ["firstName", "lastName", "email", "phone"]) : null,
  vat: pick(data.vat, ["enabled", "rate"]),
  payment: pick(data.payment, ["onlineCodEnabled"]),
});
const order: Shape = (data) => ({ order: pick(data.order, orderFields), items: pickAll(data.items, orderItemFields) });

const reads: Array<[RegExp, Shape]> = [
  [/^home$/, home],
  [/^browse$/, list],
  [/^search$/, list],
  [/^products\/\d+$/, product],
  [/^account$/, account],
  [/^account\/orders\/\d+$/, order],
  [/^account\/prescriptions\/\d+$/, prescription],
  [/^checkout$/, checkout],
];
const signIn = new Set(["login", "register", "forgot-password", "resend-verification", "logout"]);

/** The internal route an app request stands for, or null when the app may not make it. */
export function appRoute(method: string, pathname: string): AppRoute | null {
  if (!pathname.startsWith(APP_PREFIX)) return null;
  const path = pathname.slice(APP_PREFIX.length);
  if (method === "POST") {
    // The same three the website offers: price a delivery, place an order, send a prescription.
    // Each handler checks and prices everything itself; nothing from the phone is trusted.
    if (path === "delivery/quote" || path === "orders" || path === "prescriptions") return { pathname: `/v1/${path}` };
    const action = path.startsWith("auth/") ? path.slice(5) : "";
    return signIn.has(action) ? { pathname: `/v1/auth/${action}` } : null;
  }
  if (method !== "GET") return null;
  if (path === "auth/session") return { pathname: "/v1/auth/session" };
  const read = reads.find(([pattern]) => pattern.test(path));
  return read ? { pathname: `/v1/views/${path}`, shape: read[1] } : null;
}

/** Applies a route's allowed fields. Errors are passed on as they are: they hold only a message. */
export async function shapeForApp(route: AppRoute, response: Response): Promise<Response> {
  if (!route.shape || !response.ok) return response;
  const data = (await response.json()) as Row;
  return new Response(JSON.stringify(route.shape(data)), { status: response.status, headers: response.headers });
}
