export const STAFF_PERMISSION_VALUES = [
  "DASHBOARD_VIEW",
  "PRODUCTS_VIEW",
  "PRODUCTS_MANAGE",
  "POS_USE",
  "POS_PRICE_EDIT",
  "POS_MULTI_TILL",
  "SALES_BACKDATE",
  "SALES_LIVE_VIEW",
  "SALES_REPORTS_VIEW",
  "PROFIT_VIEW",
  "SALES_RETURN",
  "SALES_REVERSE",
  "CUSTOMER_HISTORY_VIEW",
  "ORDERS_VIEW",
  "ORDERS_PROCESS",
  "PAST_ORDERS_VIEW",
  "RECEIPTS_VIEW",
  "PAYMENTS_REVIEW",
  "PRESCRIPTIONS_VIEW",
  "PRESCRIPTIONS_PROCESS",
  "CONSULTATIONS_VIEW",
  "CONSULTATIONS_PROCESS",
  "INVENTORY_VIEW",
  "INVENTORY_UPDATE",
  "OFFERS_MANAGE",
  "BLOGS_MANAGE",
  "SMS_VIEW",
  "CAMPAIGNS_MANAGE",
] as const;

export type StaffPermission = typeof STAFF_PERMISSION_VALUES[number];

export const STAFF_PERMISSION_GROUPS: ReadonlyArray<{
  label: string;
  permissions: ReadonlyArray<{ value: StaffPermission; label: string; description: string }>;
}> = [
  { label: "Overview and catalogue", permissions: [
    { value:"DASHBOARD_VIEW", label:"View dashboard", description:"Open the shop dashboard and shop-scoped reports." },
    { value:"PRODUCTS_VIEW", label:"View products", description:"Browse the active product catalogue and prices." },
    { value:"PRODUCTS_MANAGE", label:"Manage products", description:"Add products and edit their details, prices, options and pictures. Buying prices and bulk editing stay with the owner, deleting a product stays with administrators, and stock is changed from Inventory." },
  ] },
  { label: "Sales and orders", permissions: [
    { value:"POS_USE", label:"Use point of sale (POS)", description:"Open cashier sessions and use sales, payments, held sales, expenses and stock receiving for the assigned shop." },
    { value:"POS_PRICE_EDIT", label:"Change prices at the till", description:"Sell a product at a different price on a till sale. The product's own price is not changed, and every change is recorded with the shelf price and who made it." },
    { value:"POS_MULTI_TILL", label:"Open another till while one is running", description:"Open a second till session without closing the first, or open a till that someone else is still using. Each session keeps its own cash count." },
    { value:"SALES_BACKDATE", label:"Enter past sales", description:"Enter sales made earlier, for example during a power cut, with the day they were really made. The day they were entered and by whom is kept too." },
    { value:"SALES_RETURN", label:"Process returns", description:"Take back goods from a sale and record the money given back." },
    { value:"SALES_REVERSE", label:"Reverse sales", description:"Undo a whole sale. The sale stays on record with who reversed it and why." },
    { value:"ORDERS_VIEW", label:"View active orders", description:"Open the shared active-order queue and order details." },
    { value:"ORDERS_PROCESS", label:"Process orders", description:"Change order details, fulfilment shops and statuses." },
    { value:"PAST_ORDERS_VIEW", label:"View past orders", description:"Open dispatched, completed and cancelled orders." },
    { value:"RECEIPTS_VIEW", label:"View receipts", description:"Print or download customer order receipts." },
    { value:"PAYMENTS_REVIEW", label:"Review payments", description:"Approve or reject manual payment evidence." },
  ] },
  { label: "Reports and customers", permissions: [
    { value:"SALES_LIVE_VIEW", label:"See today's sales live", description:"Watch what the assigned shop has sold so far today, without closing any till." },
    { value:"SALES_REPORTS_VIEW", label:"View sales reports", description:"Open sales and expense reports of the assigned shop for any period." },
    { value:"PROFIT_VIEW", label:"See profit", description:"Show profit and margins in the live sales and reports this person can open. Only the owner can give or take this one." },
    { value:"CUSTOMER_HISTORY_VIEW", label:"View customer purchase history", description:"Find a customer by name, phone or M-PESA code and see the medicines they bought at any shop. Every look is recorded." },
  ] },
  { label: "Pharmacy and stock", permissions: [
    { value:"PRESCRIPTIONS_VIEW", label:"View prescriptions", description:"Open prescription documents and the shared review queue." },
    { value:"PRESCRIPTIONS_PROCESS", label:"Process prescriptions", description:"Start, save, approve, clarify or decline reviews." },
    { value:"INVENTORY_VIEW", label:"View inventory", description:"See stock for the staff member's assigned shop." },
    { value:"INVENTORY_UPDATE", label:"Update inventory", description:"Change available, reserved and reorder quantities for that shop." },
  ] },
  { label: "Consultations", permissions: [
    { value:"CONSULTATIONS_VIEW", label:"View consultations", description:"Open prescription consultation requests and their conversations." },
    { value:"CONSULTATIONS_PROCESS", label:"Conduct consultations", description:"Reply to patients and issue prescriptions, OTC advice or referrals. Grant only to registered prescribers." },
  ] },
  { label: "Storefront content", permissions: [
    { value:"OFFERS_MANAGE", label:"Manage offers", description:"Create, edit, publish and remove product offers." },
    { value:"BLOGS_MANAGE", label:"Manage blogs", description:"Create, edit, publish and remove blog articles." },
  ] },
  { label: "Customer messaging", permissions: [
    { value:"SMS_VIEW", label:"View SMS reports", description:"Open the bulk SMS delivery reports and balance, and refresh delivery status." },
    { value:"CAMPAIGNS_MANAGE", label:"Send campaigns", description:"Write and send email and SMS campaigns to customers. Each send reaches everyone in the chosen audience and uses SMS credit, so grant it sparingly." },
  ] },
];

// Existing staff keep their current operational access after migration. An owner can
// then narrow each account deliberately without a surprise lockout during rollout.
// Some permissions are never handed out by default and are granted per account:
//  - consultations, because issuing a prescription is a prescriber's act;
//  - managing products and changing prices at the till, because they change what customers pay;
//  - opening several tills, past sales, returns and reversals, because they change cash counts and past figures;
//  - live sales, profit and customers' purchases, because they are the owner's and the patients' to share;
//  - SMS reports and campaigns, because a campaign messages every customer and spends SMS credit.
const GRANTED_DELIBERATELY: readonly StaffPermission[] = [
  "CONSULTATIONS_VIEW",
  "CONSULTATIONS_PROCESS",
  "PRODUCTS_MANAGE",
  "POS_PRICE_EDIT",
  "POS_MULTI_TILL",
  "SALES_BACKDATE",
  "SALES_LIVE_VIEW",
  "PROFIT_VIEW",
  "SALES_RETURN",
  "SALES_REVERSE",
  "CUSTOMER_HISTORY_VIEW",
  "SMS_VIEW",
  "CAMPAIGNS_MANAGE",
];
export const DEFAULT_STAFF_PERMISSIONS: readonly StaffPermission[] = STAFF_PERMISSION_VALUES.filter(
  (permission) => !GRANTED_DELIBERATELY.includes(permission),
);

export const STAFF_PERMISSION_SET = new Set<string>(STAFF_PERMISSION_VALUES);

export function normalizeStaffPermissions(values: readonly string[] | null | undefined): StaffPermission[] {
  return [...new Set((values || []).filter((value): value is StaffPermission => STAFF_PERMISSION_SET.has(value)))];
}

export function hasStaffPermission(role: string, permissions: readonly string[] | undefined, permission: StaffPermission) {
  return role === "ADMIN" || role === "SUPER_ADMIN" || (role === "STAFF" && Boolean(permissions?.includes(permission)));
}

/** True when the account holds at least one of `required` (a single permission works too). */
export function hasAnyStaffPermission(
  role: string,
  permissions: readonly string[] | undefined,
  required: StaffPermission | readonly StaffPermission[],
) {
  const list: readonly StaffPermission[] = typeof required === "string" ? [required] : required;
  return list.some((permission) => hasStaffPermission(role, permissions, permission));
}

export const STAFF_PERMISSION_PATHS: ReadonlyArray<{ permission: StaffPermission; href: string }> = [
  { permission:"DASHBOARD_VIEW", href:"/staff" },
  { permission:"POS_USE", href:"/staff/sales" },
  { permission:"PRODUCTS_VIEW", href:"/staff/products" },
  { permission:"PRODUCTS_MANAGE", href:"/staff/products" },
  { permission:"INVENTORY_VIEW", href:"/staff/inventory" },
  { permission:"ORDERS_VIEW", href:"/staff/orders" },
  { permission:"PAST_ORDERS_VIEW", href:"/staff/past-orders" },
  { permission:"PRESCRIPTIONS_VIEW", href:"/staff/prescriptions" },
  { permission:"CONSULTATIONS_VIEW", href:"/staff/consultations" },
  { permission:"OFFERS_MANAGE", href:"/staff/offers" },
  { permission:"BLOGS_MANAGE", href:"/staff/blogs" },
  { permission:"SMS_VIEW", href:"/staff/sms" },
  { permission:"CAMPAIGNS_MANAGE", href:"/staff/campaigns" },
  { permission:"SALES_LIVE_VIEW", href:"/staff/reports" },
  { permission:"SALES_REPORTS_VIEW", href:"/staff/reports" },
  { permission:"SALES_RETURN", href:"/staff/reports" },
  { permission:"SALES_REVERSE", href:"/staff/reports" },
  { permission:"CUSTOMER_HISTORY_VIEW", href:"/staff/reports" },
];

/** Any one of these opens the Sales & reports page; each shows only its own part of it. */
export const SALES_OFFICE_PERMISSIONS: readonly StaffPermission[] = ["SALES_LIVE_VIEW", "SALES_REPORTS_VIEW", "SALES_RETURN", "SALES_REVERSE", "CUSTOMER_HISTORY_VIEW"];

/** Profit is the owner's; administrators do not have it, and staff only when the owner gave it to them. */
export function canSeeProfit(role: string, permissions: readonly string[] | undefined) {
  return role === "SUPER_ADMIN" || (role === "STAFF" && Boolean(permissions?.includes("PROFIT_VIEW")));
}

export function firstStaffPath(role: string, permissions: readonly string[] | undefined) {
  return STAFF_PERMISSION_PATHS.find((item) => hasStaffPermission(role, permissions, item.permission))?.href || "/unauthorized";
}
