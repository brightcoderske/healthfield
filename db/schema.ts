import {
  type AnyMySqlColumn,
  boolean,
  bigint,
  decimal,
  foreignKey,
  index,
  int,
  json,
  mysqlEnum,
  mysqlTable,
  text,
  timestamp,
  uniqueIndex,
  varchar,
} from "drizzle-orm/mysql-core";
import { sql } from "drizzle-orm";

const timestamps = {
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().onUpdateNow().notNull(),
};

export const users = mysqlTable("users", {
  id: int("id").autoincrement().primaryKey(),
  email: varchar("email", { length: 190 }).notNull(),
  phone: varchar("phone", { length: 30 }),
  passwordHash: varchar("password_hash", { length: 255 }).notNull(),
  role: mysqlEnum("role", ["CUSTOMER", "STAFF", "ADMIN", "SUPER_ADMIN"]).notNull(),
  firstName: varchar("first_name", { length: 100 }).notNull(),
  lastName: varchar("last_name", { length: 100 }).notNull(),
  isActive: boolean("is_active").default(true).notNull(),
  twoFactorEnabled: boolean("two_factor_enabled").default(false).notNull(),
  forcePasswordChange: boolean("force_password_change").default(false).notNull(),
  homeBranchId: int("home_branch_id"),
  lastLoginAt: timestamp("last_login_at"),
  termsAcceptedAt: timestamp("terms_accepted_at"),
  marketingConsent: boolean("marketing_consent").default(false).notNull(),
  marketingConsentAt: timestamp("marketing_consent_at"),
  emailVerifiedAt: timestamp("email_verified_at"),
  deletedAt: timestamp("deleted_at").default(sql`null`),
  ...timestamps,
}, (table) => [
  uniqueIndex("users_email_unique").on(table.email),
  uniqueIndex("users_phone_unique").on(table.phone),
]);

export const branches = mysqlTable("branches", {
  id: int("id").autoincrement().primaryKey(),
  name: varchar("name", { length: 150 }).notNull(),
  code: varchar("code", { length: 30 }).notNull(),
  phone: varchar("phone", { length: 30 }).notNull(),
  email: varchar("email", { length: 190 }),
  address: text("address").notNull(),
  latitude: decimal("latitude", { precision: 10, scale: 7 }),
  longitude: decimal("longitude", { precision: 10, scale: 7 }),
  openingHours: json("opening_hours").$type<Record<string, string>>(),
  deliveryAreas: json("delivery_areas").$type<string[]>(),
  isActive: boolean("is_active").default(true).notNull(),
  ...timestamps,
}, (table) => [uniqueIndex("branches_code_unique").on(table.code)]);

/** Physical or logical checkout points inside a branch. */
export const posTills = mysqlTable("pos_tills", {
  id: int("id").autoincrement().primaryKey(),
  branchId: int("branch_id").notNull().references(() => branches.id),
  code: varchar("code", { length: 50 }).notNull(),
  name: varchar("name", { length: 120 }).notNull(),
  mpesaTillNumber: varchar("mpesa_till_number", { length: 30 }),
  isActive: boolean("is_active").default(true).notNull(),
  ...timestamps,
}, (table) => [
  uniqueIndex("pos_tills_code_unique").on(table.code),
  index("pos_tills_branch_idx").on(table.branchId, table.isActive),
]);

/** A cashier's auditable opening-to-closing working period. */
export const posSessions = mysqlTable("pos_sessions", {
  id: int("id").autoincrement().primaryKey(),
  sessionNumber: varchar("session_number", { length: 50 }).notNull(),
  userId: int("user_id").notNull().references(() => users.id),
  branchId: int("branch_id").notNull().references(() => branches.id),
  tillId: int("till_id").notNull().references(() => posTills.id),
  status: mysqlEnum("status", ["OPEN", "CLOSED"]).default("OPEN").notNull(),
  openingFloat: decimal("opening_float", { precision: 12, scale: 2 }).default("0").notNull(),
  openingCash: decimal("opening_cash", { precision: 12, scale: 2 }).default("0").notNull(),
  actualCash: decimal("actual_cash", { precision: 12, scale: 2 }),
  expectedCash: decimal("expected_cash", { precision: 12, scale: 2 }),
  cashDifference: decimal("cash_difference", { precision: 12, scale: 2 }),
  closingNotes: text("closing_notes"),
  openedAt: timestamp("opened_at").defaultNow().notNull(),
  closedAt: timestamp("closed_at"),
  reportSentAt: timestamp("report_sent_at"),
  ...timestamps,
}, (table) => [
  uniqueIndex("pos_sessions_number_unique").on(table.sessionNumber),
  index("pos_sessions_user_status_idx").on(table.userId, table.status, table.openedAt),
  index("pos_sessions_till_status_idx").on(table.tillId, table.status, table.openedAt),
  index("pos_sessions_branch_date_idx").on(table.branchId, table.openedAt),
]);

export const posExpenses = mysqlTable("pos_expenses", {
  id: int("id").autoincrement().primaryKey(),
  sessionId: int("session_id").notNull().references(() => posSessions.id),
  branchId: int("branch_id").notNull().references(() => branches.id),
  recordedBy: int("recorded_by").notNull().references(() => users.id),
  category: varchar("category", { length: 100 }).notNull(),
  description: varchar("description", { length: 500 }).notNull(),
  amount: decimal("amount", { precision: 12, scale: 2 }).notNull(),
  paymentMethod: mysqlEnum("payment_method", ["CASH", "MPESA", "OTHER"]).default("CASH").notNull(),
  reference: varchar("reference", { length: 120 }),
  incurredAt: timestamp("incurred_at").defaultNow().notNull(),
  ...timestamps,
}, (table) => [index("pos_expenses_session_idx").on(table.sessionId, table.incurredAt)]);

export const categories = mysqlTable("categories", {
  id: int("id").autoincrement().primaryKey(),
  parentId: int("parent_id"),
  name: varchar("name", { length: 150 }).notNull(),
  slug: varchar("slug", { length: 170 }).notNull(),
  imageUrl: varchar("image_url", { length: 500 }),
  displayOrder: int("display_order").default(0).notNull(),
  isActive: boolean("is_active").default(true).notNull(),
  // At most six categories may be featured in the storefront "Shop by category" list.
  featuredOnStorefront: boolean("featured_on_storefront").default(false).notNull(),
  ...timestamps,
}, (table) => [uniqueIndex("categories_slug_unique").on(table.slug)]);

export const products = mysqlTable("products", {
  id: int("id").autoincrement().primaryKey(),
  categoryId: int("category_id").notNull().references(() => categories.id),
  name: varchar("name", { length: 220 }).notNull(),
  slug: varchar("slug", { length: 240 }).notNull(),
  sku: varchar("sku", { length: 80 }).notNull(),
  barcode: varchar("barcode", { length: 100 }),
  brand: varchar("brand", { length: 150 }),
  shortDescription: varchar("short_description", { length: 500 }),
  imageUrl: varchar("image_url", { length: 500 }),
  description: text("description"),
  price: decimal("price", { precision: 12, scale: 2 }).notNull(),
  discountPrice: decimal("discount_price", { precision: 12, scale: 2 }),
  // What the shop paid for a unit. Profit is the only thing that reads it; nothing a
  // customer sees is derived from it. Rows carried over from before this existed were
  // seeded by working backwards from the shelf price, so costPriceEstimated marks the
  // ones nobody has confirmed yet and a profit figure can say how much of it is guessed.
  costPrice: decimal("cost_price", { precision: 12, scale: 2 }),
  costPriceEstimated: boolean("cost_price_estimated").default(true).notNull(),
  packSize: varchar("pack_size", { length: 100 }),
  productForm: varchar("product_form", { length: 80 }),
  strength: varchar("strength", { length: 80 }),
  activeIngredient: varchar("active_ingredient", { length: 190 }),
  prescriptionRequired: boolean("prescription_required").default(false).notNull(),
  // Sold normally but never advertised: left out of the homepage, category lists,
  // featured and every recommendation rail, and found only by searching for it. Medicines
  // that need a prescription are treated the same way without this being set; this is
  // for the ones that do not but still should not be promoted (pharmacy and poisons rules).
  searchOnly: boolean("search_only").default(false).notNull(),
  isFeatured: boolean("is_featured").default(false).notNull(),
  // When the star was put on, which is what decides who falls off the shelf when an
  // eleventh product is featured. The product's own createdAt cannot answer that.
  featuredAt: timestamp("featured_at").default(sql`null`),
  // --- Variants -------------------------------------------------------------
  // A variant is a product row, not an attribute, because a variant is what the shop
  // actually counts: blue bags and red bags run out separately, scan as different
  // barcodes, and can be bought at different cost. Everything that already hangs off a
  // product id — stock, batches, order lines, dispensing, profit — therefore keeps
  // working untouched, and only the storefront has to collapse a group into one card.
  //
  // The lead variant is a normal product row with `variantOf` null; the others point at
  // it. A product with no siblings and no label is a plain product and behaves exactly
  // as it did before any of this existed.
  // `name` is always the sellable thing's full name, label and all, so every existing
  // reader — basket, order line, till, receipt, dispensing list — is right without
  // knowing variants exist. This is the label-free product name, carried by every row of
  // a group so that a single row pulled into a search result or a recommendation rail
  // can still say which product it belongs to.
  groupName: varchar("group_name", { length: 220 }),
  variantOf: int("variant_of").references((): AnyMySqlColumn => products.id),
  // What this one is called within its list: "Blue", "500 ml", "Large". Free text,
  // because a pharmacy's lists are not drawn from any fixed vocabulary.
  variantLabel: varchar("variant_label", { length: 80 }),
  // What the list itself is called, held on the lead: "Colour", "Size", "Volume".
  variantName: varchar("variant_name", { length: 40 }),
  variantOrder: int("variant_order").default(0).notNull(),
  isActive: boolean("is_active").default(true).notNull(),
  usageInformation: text("usage_information"),
  warnings: text("warnings"),
  storageInformation: text("storage_information"),
  ...timestamps,
}, (table) => [
  uniqueIndex("products_slug_unique").on(table.slug),
  uniqueIndex("products_sku_unique").on(table.sku),
  index("products_search_idx").on(table.name, table.brand),
  // The storefront's hottest query: active products ordered by featured then newest.
  // Without this it is a full scan plus a filesort on every catalogue load; with it,
  // MySQL walks the index backwards and sorts nothing.
  index("products_storefront_idx").on(table.isActive, table.isFeatured, table.createdAt),
  index("products_featured_idx").on(table.isActive, table.isFeatured, table.featuredAt),
  // Walking a group: every variant of a lead, in the order the shop arranged them.
  index("products_variant_of_idx").on(table.variantOf, table.variantOrder),
]);

export const branchInventory = mysqlTable("branch_inventory", {
  id: int("id").autoincrement().primaryKey(),
  branchId: int("branch_id").notNull().references(() => branches.id),
  productId: int("product_id").notNull().references(() => products.id),
  quantityAvailable: int("quantity_available").default(0).notNull(),
  quantityReserved: int("quantity_reserved").default(0).notNull(),
  reorderLevel: int("reorder_level").default(5).notNull(),
  updatedBy: int("updated_by").references(() => users.id),
  ...timestamps,
}, (table) => [
  uniqueIndex("branch_product_unique").on(table.branchId, table.productId),
  index("inventory_availability_idx").on(table.productId, table.quantityAvailable),
]);

/** Reusable supplier directory populated as stock is received. */
export const posSuppliers = mysqlTable("pos_suppliers", {
  id: int("id").autoincrement().primaryKey(),
  name: varchar("name", { length: 200 }).notNull(),
  nameKey: varchar("name_key", { length: 200 }).notNull(),
  phone: varchar("phone", { length: 30 }),
  createdBy: int("created_by").references(() => users.id),
  lastReceivedAt: timestamp("last_received_at"),
  ...timestamps,
}, (table) => [
  uniqueIndex("pos_suppliers_name_key_unique").on(table.nameKey),
  index("pos_suppliers_name_idx").on(table.name),
]);

/** Supplier document header for stock delivered during a POS session. */
export const posStockReceipts = mysqlTable("pos_stock_receipts", {
  id: int("id").autoincrement().primaryKey(),
  receiptNumber: varchar("receipt_number", { length: 50 }).notNull(),
  sessionId: int("session_id").notNull().references(() => posSessions.id),
  branchId: int("branch_id").notNull().references(() => branches.id),
  receivedBy: int("received_by").notNull().references(() => users.id),
  supplierId: int("supplier_id").references(() => posSuppliers.id),
  supplierName: varchar("supplier_name", { length: 200 }).notNull(),
  supplierPhone: varchar("supplier_phone", { length: 30 }),
  supplierInvoice: varchar("supplier_invoice", { length: 120 }),
  receiptImagePath: varchar("receipt_image_path", { length: 500 }),
  totalCost: decimal("total_cost", { precision: 12, scale: 2 }).default("0").notNull(),
  receivedAt: timestamp("received_at").defaultNow().notNull(),
  ...timestamps,
}, (table) => [
  uniqueIndex("pos_stock_receipts_number_unique").on(table.receiptNumber),
  index("pos_stock_receipts_session_idx").on(table.sessionId, table.receivedAt),
  index("pos_stock_receipts_branch_idx").on(table.branchId, table.receivedAt),
  index("pos_stock_receipts_supplier_idx").on(table.supplierId, table.receivedAt),
]);

export const posStockReceiptItems = mysqlTable("pos_stock_receipt_items", {
  id: int("id").autoincrement().primaryKey(),
  receiptId: int("receipt_id").notNull().references(() => posStockReceipts.id, { onDelete: "cascade" }),
  productId: int("product_id").notNull().references(() => products.id),
  quantity: int("quantity").notNull(),
  buyingPrice: decimal("buying_price", { precision: 12, scale: 2 }).notNull(),
  lineTotal: decimal("line_total", { precision: 12, scale: 2 }).notNull(),
  batchNumber: varchar("batch_number", { length: 120 }),
  expiryDate: varchar("expiry_date", { length: 10 }),
  ...timestamps,
}, (table) => [index("pos_stock_receipt_items_receipt_idx").on(table.receiptId, table.productId)]);

/** Remaining stock by supplier batch, used for expiry reporting. */
export const productBatches = mysqlTable("product_batches", {
  id: int("id").autoincrement().primaryKey(),
  branchId: int("branch_id").notNull().references(() => branches.id),
  productId: int("product_id").notNull().references(() => products.id),
  stockReceiptItemId: int("stock_receipt_item_id").notNull().references(() => posStockReceiptItems.id),
  batchNumber: varchar("batch_number", { length: 120 }),
  expiryDate: varchar("expiry_date", { length: 10 }),
  quantityReceived: int("quantity_received").notNull(),
  quantityRemaining: int("quantity_remaining").notNull(),
  unitCost: decimal("unit_cost", { precision: 12, scale: 2 }).notNull(),
  ...timestamps,
}, (table) => [
  index("product_batches_expiry_idx").on(table.branchId, table.expiryDate, table.quantityRemaining),
  index("product_batches_product_idx").on(table.productId, table.branchId),
]);

export const orders = mysqlTable("orders", {
  id: int("id").autoincrement().primaryKey(),
  orderNumber: varchar("order_number", { length: 40 }).notNull(),
  checkoutToken: varchar("checkout_token", { length: 64 }),
  customerId: int("customer_id").references(() => users.id),
  customerName: varchar("customer_name", { length: 200 }).notNull(),
  phone: varchar("phone", { length: 30 }).notNull(),
  email: varchar("email", { length: 190 }),
  fulfilmentMethod: mysqlEnum("fulfilment_method", ["DELIVERY", "PICKUP"]).notNull(),
  deliveryAddress: text("delivery_address"),
  deliveryArea: varchar("delivery_area", { length: 160 }),
  deliveryLatitude: decimal("delivery_latitude", { precision: 10, scale: 7 }),
  deliveryLongitude: decimal("delivery_longitude", { precision: 10, scale: 7 }),
  status: mysqlEnum("status", ["NEW", "AWAITING_PAYMENT", "CONFIRMED", "UNDER_REVIEW", "BEING_FULFILLED", "PARTIALLY_READY", "READY_FOR_DISPATCH", "OUT_FOR_DELIVERY", "READY_FOR_PICKUP", "COMPLETED", "CANCELLED"]).default("NEW").notNull(),
  paymentStatus: mysqlEnum("payment_status", ["PENDING", "PAID", "FAILED", "REFUNDED"]).default("PENDING").notNull(),
  paymentMethod: varchar("payment_method", { length: 20 }).default("MPESA").notNull(),
  paymentReference: varchar("payment_reference", { length: 100 }),
  amountPaid: decimal("amount_paid", { precision: 12, scale: 2 }).default("0").notNull(),
  prescriptionStatus: mysqlEnum("prescription_status", ["NOT_REQUIRED", "RECEIVED", "UNDER_REVIEW", "APPROVED", "MORE_INFORMATION_REQUIRED", "DECLINED"]).default("NOT_REQUIRED").notNull(),
  subtotal: decimal("subtotal", { precision: 12, scale: 2 }).notNull(),
  deliveryFee: decimal("delivery_fee", { precision: 12, scale: 2 }).default("0").notNull(),
  discount: decimal("discount", { precision: 12, scale: 2 }).default("0").notNull(),
  // Shelf prices are net of VAT, so tax is added to the total rather than extracted
  // from it. The rate is stored with the order so an old receipt stays reproducible
  // after the settings rate changes.
  vat: decimal("vat", { precision: 12, scale: 2 }).default("0.00").notNull(),
  vatRate: decimal("vat_rate", { precision: 5, scale: 2 }).default("0.00").notNull(),
  total: decimal("total", { precision: 12, scale: 2 }).notNull(),
  suggestedBranchId: int("suggested_branch_id").references(() => branches.id),
  posSessionId: int("pos_session_id").references(() => posSessions.id),
  cashierId: int("cashier_id").references(() => users.id),
  tillId: int("till_id").references(() => posTills.id),
  transactedAt: timestamp("transacted_at"),
  // What the delivery fee was actually derived from, kept so a dispute can be settled
  // and so re-pricing after a branch reassignment has something to compare against.
  deliveryDistanceKm: decimal("delivery_distance_km", { precision: 6, scale: 2 }),
  deliveryDurationMinutes: int("delivery_duration_minutes"),
  deliveryBandId: int("delivery_band_id").references(() => deliveryBands.id),
  deliveryCourier: varchar("delivery_courier", { length: 120 }),
  ...timestamps,
}, (table) => [
  uniqueIndex("orders_number_unique").on(table.orderNumber),
  uniqueIndex("orders_checkout_token_unique").on(table.checkoutToken),
  index("orders_work_queue_idx").on(table.status, table.createdAt),
  index("orders_pos_session_idx").on(table.posSessionId, table.transactedAt),
]);

export type PosHeldCartItem = { productId: number; quantity: number };
export const posHeldSales = mysqlTable("pos_held_sales", {
  id: int("id").autoincrement().primaryKey(),
  sessionId: int("session_id").notNull().references(() => posSessions.id),
  branchId: int("branch_id").notNull().references(() => branches.id),
  heldBy: int("held_by").notNull().references(() => users.id),
  label: varchar("label", { length: 160 }).notNull(),
  customerName: varchar("customer_name", { length: 200 }),
  phone: varchar("phone", { length: 30 }),
  email: varchar("email", { length: 190 }),
  cart: json("cart").$type<PosHeldCartItem[]>().notNull(),
  discountAmount: decimal("discount_amount", { precision: 12, scale: 2 }).default("0").notNull(),
  status: mysqlEnum("status", ["HELD", "RESUMED", "COMPLETED", "CANCELLED"]).default("HELD").notNull(),
  completedOrderId: int("completed_order_id").references(() => orders.id),
  heldAt: timestamp("held_at").defaultNow().notNull(),
  resumedAt: timestamp("resumed_at"),
  ...timestamps,
}, (table) => [index("pos_held_sales_session_idx").on(table.sessionId, table.status, table.heldAt)]);

export const paymentTransactions = mysqlTable("payment_transactions", {
  id: int("id").autoincrement().primaryKey(),
  orderId: int("order_id").notNull().references(() => orders.id),
  method: mysqlEnum("method", ["MPESA_EXPRESS", "MANUAL_MPESA", "CASH", "CASH_ON_DELIVERY"]).notNull(),
  channel: mysqlEnum("channel", ["ONLINE", "POS"]).notNull(),
  status: mysqlEnum("status", ["INITIATED", "PENDING", "CANCEL_REQUESTED", "REQUIRES_REVIEW", "PAID", "FAILED", "CANCELLED", "REFUNDED"]).default("INITIATED").notNull(),
  amount: decimal("amount", { precision: 12, scale: 2 }).notNull(),
  tenderedAmount: decimal("tendered_amount", { precision: 12, scale: 2 }),
  changeGiven: decimal("change_given", { precision: 12, scale: 2 }),
  phone: varchar("phone", { length: 30 }),
  merchantRequestId: varchar("merchant_request_id", { length: 120 }),
  checkoutRequestId: varchar("checkout_request_id", { length: 120 }),
  receiptNumber: varchar("receipt_number", { length: 100 }),
  manualMessage: text("manual_message"),
  resultCode: varchar("result_code", { length: 40 }),
  resultDescription: varchar("result_description", { length: 500 }),
  providerPayload: json("provider_payload").$type<Record<string, unknown>>(),
  verifiedAt: timestamp("verified_at"),
  reviewedBy: int("reviewed_by").references(() => users.id),
  reviewedAt: timestamp("reviewed_at"),
  ...timestamps,
}, (table) => [
  index("payment_order_idx").on(table.orderId, table.createdAt),
  uniqueIndex("payment_checkout_request_unique").on(table.checkoutRequestId),
  uniqueIndex("payment_receipt_unique").on(table.receiptNumber),
  index("payment_review_queue_idx").on(table.status, table.createdAt),
]);

export const mpesaIncomingPayments = mysqlTable("mpesa_incoming_payments", {
  id: int("id").autoincrement().primaryKey(),
  receiptNumber: varchar("receipt_number", { length: 100 }).notNull(),
  amount: decimal("amount", { precision: 12, scale: 2 }).notNull(),
  phone: varchar("phone", { length: 30 }),
  payerName: varchar("payer_name", { length: 200 }),
  accountReference: varchar("account_reference", { length: 120 }),
  transactionTime: varchar("transaction_time", { length: 30 }),
  providerPayload: json("provider_payload").$type<Record<string, unknown>>(),
  matchedTransactionId: int("matched_transaction_id"),
  ...timestamps,
}, (table) => [
  uniqueIndex("mpesa_incoming_receipt_unique").on(table.receiptNumber),
  index("mpesa_incoming_match_idx").on(table.matchedTransactionId, table.createdAt),
  foreignKey({ columns: [table.matchedTransactionId], foreignColumns: [paymentTransactions.id], name: "mpesa_incoming_transaction_fk" }),
]);

export const mpesaStkCallbacks = mysqlTable("mpesa_stk_callbacks", {
  id: int("id").autoincrement().primaryKey(),
  checkoutRequestId: varchar("checkout_request_id", { length: 120 }).notNull(),
  providerPayload: json("provider_payload").$type<Record<string, unknown>>().notNull(),
  processedTransactionId: int("processed_transaction_id"),
  ...timestamps,
}, (table) => [
  uniqueIndex("mpesa_stk_callback_checkout_unique").on(table.checkoutRequestId),
  index("mpesa_stk_callback_processed_idx").on(table.processedTransactionId, table.createdAt),
  foreignKey({ columns: [table.processedTransactionId], foreignColumns: [paymentTransactions.id], name: "mpesa_stk_transaction_fk" }),
]);

export const orderItems = mysqlTable("order_items", {
  id: int("id").autoincrement().primaryKey(),
  orderId: int("order_id").notNull().references(() => orders.id),
  productId: int("product_id").references(() => products.id, { onDelete: "set null" }),
  productName: varchar("product_name", { length: 220 }).notNull(),
  quantity: int("quantity").notNull(),
  unitPrice: decimal("unit_price", { precision: 12, scale: 2 }).notNull(),
  lineTotal: decimal("line_total", { precision: 12, scale: 2 }).notNull(),
  // The buying price in force when this line sold. Snapshotting it is what stops a
  // supplier price rise from rewriting last month's profit; null on lines that predate
  // the column, which fall back to the product's current cost and are reported as
  // estimated rather than silently counted as exact.
  unitCost: decimal("unit_cost", { precision: 12, scale: 2 }),
  // Bundle members keep one row each so stock still moves per product, but share an
  // offer id and title so the customer sees a single priced line.
  offerId: int("offer_id"),
  offerTitle: varchar("offer_title", { length: 180 }),
  // Lines the customer added from their own cart to a prescription order, as opposed to
  // the pharmacist's. They are replaced on every checkout attempt, so the cart can change
  // between attempts without leaving stale lines on the order.
  addedByCustomer: boolean("added_by_customer").default(false).notNull(),
  ...timestamps,
}, (table) => [index("order_items_order_idx").on(table.orderId)]);

/** Goods brought back or a whole sale undone. The sale itself stays as it was made. */
export const saleReturns = mysqlTable("sale_returns", {
  id: int("id").autoincrement().primaryKey(),
  returnNumber: varchar("return_number", { length: 60 }).notNull(),
  requestToken: varchar("request_token", { length: 64 }).notNull(),
  orderId: int("order_id").notNull().references(() => orders.id),
  kind: mysqlEnum("kind", ["RETURN", "REVERSAL"]).notNull(),
  branchId: int("branch_id").references(() => branches.id),
  /** The till session it was done at; a CASH refund came out of this session's drawer. */
  sessionId: int("session_id").references(() => posSessions.id),
  processedBy: int("processed_by").notNull().references(() => users.id),
  reason: varchar("reason", { length: 500 }).notNull(),
  refundMethod: mysqlEnum("refund_method", ["CASH", "MPESA", "OTHER", "NONE"]).notNull(),
  refundReference: varchar("refund_reference", { length: 120 }),
  goodsAmount: decimal("goods_amount", { precision: 12, scale: 2 }).notNull(),
  vatAmount: decimal("vat_amount", { precision: 12, scale: 2 }).notNull(),
  deliveryAmount: decimal("delivery_amount", { precision: 12, scale: 2 }).notNull(),
  totalAmount: decimal("total_amount", { precision: 12, scale: 2 }).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [uniqueIndex("sale_returns_token_unique").on(table.requestToken), index("sale_returns_created_idx").on(table.createdAt)]);

export const saleReturnItems = mysqlTable("sale_return_items", {
  id: int("id").autoincrement().primaryKey(),
  returnId: int("return_id").notNull().references(() => saleReturns.id, { onDelete: "cascade" }),
  orderItemId: int("order_item_id").notNull().references(() => orderItems.id),
  productId: int("product_id").references(() => products.id, { onDelete: "set null" }),
  productName: varchar("product_name", { length: 220 }).notNull(),
  quantity: int("quantity").notNull(),
  amount: decimal("amount", { precision: 12, scale: 2 }).notNull(),
  /** What one had cost; null when the sale's profit could not be worked out either. */
  unitCost: decimal("unit_cost", { precision: 12, scale: 2 }),
  restocked: boolean("restocked").default(false).notNull(),
});

/** Sales typed in after the day they were made; orders.transactedAt holds the day of the sale. */
export const posBackdatedSales = mysqlTable("pos_backdated_sales", {
  orderId: int("order_id").primaryKey().references(() => orders.id, { onDelete: "cascade" }),
  enteredBy: int("entered_by").notNull().references(() => users.id),
  enteredAt: timestamp("entered_at").defaultNow().notNull(),
  reason: varchar("reason", { length: 300 }).notNull(),
  /** The open drawer the cash was put in when the sale was entered, if any. */
  cashSessionId: int("cash_session_id").references(() => posSessions.id),
  cashAmount: decimal("cash_amount", { precision: 12, scale: 2 }).default("0").notNull(),
});

export const orderItemFulfilments = mysqlTable("order_item_fulfilments", {
  id: int("id").autoincrement().primaryKey(),
  orderItemId: int("order_item_id").notNull().references(() => orderItems.id),
  branchId: int("branch_id").notNull().references(() => branches.id),
  handledBy: int("handled_by").references(() => users.id),
  quantityReserved: int("quantity_reserved").default(0).notNull(),
  quantityPacked: int("quantity_packed").default(0).notNull(),
  status: mysqlEnum("status", ["UNASSIGNED", "RESERVED", "PARTIALLY_RESERVED", "PACKED", "READY", "UNAVAILABLE", "REPLACED"]).default("UNASSIGNED").notNull(),
  notes: text("notes"),
  ...timestamps,
}, (table) => [index("fulfilment_item_idx").on(table.orderItemId)]);

export const prescriptions = mysqlTable("prescriptions", {
  id: int("id").autoincrement().primaryKey(),
  customerId: int("customer_id").references(() => users.id),
  orderId: int("order_id").references(() => orders.id),
  senderName: varchar("sender_name", { length: 200 }),
  storageKey: varchar("storage_key", { length: 500 }).notNull(),
  originalFilename: varchar("original_filename", { length: 255 }).notNull(),
  mimeType: varchar("mime_type", { length: 100 }).notNull(),
  sizeBytes: int("size_bytes").notNull(),
  status: mysqlEnum("status", ["RECEIVED", "UNDER_REVIEW", "APPROVED", "MORE_INFORMATION_REQUIRED", "DECLINED"]).default("RECEIVED").notNull(),
  pharmacistNotes: text("pharmacist_notes"),
  reviewedBy: int("reviewed_by").references(() => users.id),
  reviewedAt: timestamp("reviewed_at"),
  reviewVersion: int("review_version").default(0).notNull(),
  ...timestamps,
}, (table) => [index("prescriptions_review_queue_idx").on(table.status, table.createdAt)]);

export const prescriptionRequestItems = mysqlTable("prescription_request_items", {
  id: int("id").autoincrement().primaryKey(),
  prescriptionId: int("prescription_id").notNull().references(() => prescriptions.id, { onDelete: "cascade" }),
  productId: int("product_id").references(() => products.id, { onDelete: "set null" }),
  productName: varchar("product_name", { length: 220 }).notNull(),
  requestedQuantity: int("requested_quantity").default(0).notNull(),
  approvedQuantity: int("approved_quantity"),
  unitPrice: decimal("unit_price", { precision: 12, scale: 2 }),
  availability: mysqlEnum("availability", ["PENDING", "AVAILABLE", "PARTIALLY_AVAILABLE", "UNAVAILABLE"]).default("PENDING").notNull(),
  source: mysqlEnum("source", ["CUSTOMER_CART", "PHARMACIST"]).default("PHARMACIST").notNull(),
  // Whether the patient may pay for part of this line now and the rest later. The
  // safe default is the strict one: a line is a full course unless a pharmacist has
  // deliberately said otherwise.
  dispenseRule: mysqlEnum("dispense_rule", ["COURSE_BOUND", "DIVISIBLE"]).default("COURSE_BOUND").notNull(),
  minimumQuantity: int("minimum_quantity"),
  // The patient's choice for this purchase. The prescription itself is never edited:
  // a deferred line stays on it and can be bought later without a new consultation.
  selectedQuantity: int("selected_quantity"),
  deferred: boolean("deferred").default(false).notNull(),
  pharmacistNote: text("pharmacist_note"),
  ...timestamps,
}, (table) => [
  uniqueIndex("prescription_request_product_unique").on(table.prescriptionId, table.productId),
  index("prescription_request_items_request_idx").on(table.prescriptionId, table.id),
]);

export const staffPermissions = mysqlTable("staff_permissions", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  permission: varchar("permission", { length: 80 }).notNull(),
  grantedBy: int("granted_by").references(() => users.id, { onDelete: "set null" }),
  grantedAt: timestamp("granted_at").defaultNow().notNull(),
}, (table) => [uniqueIndex("staff_permission_unique").on(table.userId, table.permission), index("staff_permissions_user_idx").on(table.userId)]);

export const activityLogs = mysqlTable("activity_logs", {
  id: int("id").autoincrement().primaryKey(),
  actorId: int("actor_id").references(() => users.id),
  action: varchar("action", { length: 120 }).notNull(),
  entityType: varchar("entity_type", { length: 80 }).notNull(),
  entityId: varchar("entity_id", { length: 80 }),
  metadata: json("metadata").$type<Record<string, unknown>>(),
  ipAddress: varchar("ip_address", { length: 64 }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [index("activity_entity_idx").on(table.entityType, table.entityId)]);

export const siteSettings = mysqlTable("site_settings", {
  id: int("id").autoincrement().primaryKey(),
  pharmacyName: varchar("pharmacy_name", { length: 150 }).default("Healthfield Pharmacy").notNull(),
  phone: varchar("phone", { length: 30 }),
  whatsapp: varchar("whatsapp", { length: 30 }),
  supportEmail: varchar("support_email", { length: 190 }),
  address: text("address"),
  openingHours: varchar("opening_hours", { length: 255 }),
  deliveryMessage: varchar("delivery_message", { length: 255 }).default("Fast Delivery Across Kenya").notNull(),
  freeDeliveryThreshold: decimal("free_delivery_threshold", { precision: 12, scale: 2 }),
  emailApiUrl: varchar("email_api_url", { length: 500 }),
  emailApiKey: varchar("email_api_key", { length: 500 }),
  campaignFromEmail: varchar("campaign_from_email", { length: 190 }),
  facebookUrl: varchar("facebook_url", { length: 500 }),
  instagramUrl: varchar("instagram_url", { length: 500 }),
  xUrl: varchar("x_url", { length: 500 }),
  tiktokUrl: varchar("tiktok_url", { length: 500 }),
  licenceTitle: varchar("licence_title", { length: 190 }),
  licenceNumber: varchar("licence_number", { length: 120 }),
  licenceImageUrl: varchar("licence_image_url", { length: 500 }),
  requireTeamTwoFactor: boolean("require_team_two_factor").default(false).notNull(),
  onlineMpesaEnabled: boolean("online_mpesa_enabled").default(true).notNull(),
  onlineManualEnabled: boolean("online_manual_enabled").default(true).notNull(),
  posCashEnabled: boolean("pos_cash_enabled").default(true).notNull(),
  posMpesaEnabled: boolean("pos_mpesa_enabled").default(true).notNull(),
  posManualEnabled: boolean("pos_manual_enabled").default(true).notNull(),
  // Cash on delivery for online orders. Off by default: it carries real collection
  // risk, so it is a deliberate choice rather than something a shop inherits.
  onlineCodEnabled: boolean("online_cod_enabled").default(false).notNull(),
  // Shop-wide VAT disclosure. Shelf prices in Kenya are VAT-inclusive, so these change
  // what a receipt *says*, never what a customer is charged. The switch is separate
  // from the rate so a shop can stop printing VAT without losing the rate it uses.
  // The KRA PIN printed on receipts. A VAT figure without the PIN it was collected
  // under is not much use to a customer claiming it back.
  taxNumber: varchar("tax_number", { length: 60 }),
  vatEnabled: boolean("vat_enabled").default(false).notNull(),
  vatRate: decimal("vat_rate", { precision: 5, scale: 2 }).default("0.00").notNull(),
  mpesaTillNumber: varchar("mpesa_till_number", { length: 30 }),
  mpesaAccountName: varchar("mpesa_account_name", { length: 150 }),
  // Distance-based delivery. The bands themselves live in delivery_bands; these are
  // the shop-wide rules that sit around them.
  deliveryPricingEnabled: boolean("delivery_pricing_enabled").default(false).notNull(),
  deliveryMaxRadiusKm: decimal("delivery_max_radius_km", { precision: 6, scale: 2 }),
  deliveryOutsideCoverage: mysqlEnum("delivery_outside_coverage", ["BLOCK", "CUSTOM_FEE"]).default("BLOCK").notNull(),
  deliveryOutsideFee: decimal("delivery_outside_fee", { precision: 12, scale: 2 }),
  // Straight-line distance under-reports what a rider actually travels. When Google
  // routing is unavailable the haversine result is multiplied by this instead.
  deliveryDetourFactor: decimal("delivery_detour_factor", { precision: 4, scale: 2 }).default("1.30").notNull(),
  deliveryUseRoadDistance: boolean("delivery_use_road_distance").default(true).notNull(),
  deliveryFallbackFee: decimal("delivery_fallback_fee", { precision: 12, scale: 2 }).default("250").notNull(),
  // Which internal alerts land in the admin inbox. Till payments default off: every
  // Till receipt raised one, and on a busy till day they buried the "new order" email
  // that actually needed a look.
  notifyNewOrder: boolean("notify_new_order").default(true).notNull(),
  notifyOrderStatusChange: boolean("notify_order_status_change").default(true).notNull(),
  notifyCustomerReceivedOrder: boolean("notify_customer_received_order").default(true).notNull(),
  notifyNewPrescription: boolean("notify_new_prescription").default(true).notNull(),
  notifyNewConsultation: boolean("notify_new_consultation").default(true).notNull(),
  notifyNewCustomer: boolean("notify_new_customer").default(true).notNull(),
  notifyTillPayment: boolean("notify_till_payment").default(false).notNull(),
  // Which customer-facing messages go out, per event and per channel: a map of event id
  // to { email, sms }. Only the choices an admin has made are stored; lib/notification-
  // events.ts supplies the default for everything else, so a new event needs no migration.
  customerNotifications: json("customer_notifications").$type<Record<string, { email?: boolean; sms?: boolean }>>(),
  updatedBy: int("updated_by").references(() => users.id),
  ...timestamps,
});

/**
 * Delivery pricing bands, ordered outwards from the fulfilling branch.
 *
 * Bands are half-open (min inclusive, max exclusive) so 0-3 and 3-6 never both claim
 * 3 km; lib/delivery-pricing.ts owns that rule and is what actually prices an order.
 */
export const deliveryBands = mysqlTable("delivery_bands", {
  id: int("id").autoincrement().primaryKey(),
  label: varchar("label", { length: 120 }).notNull(),
  minKm: decimal("min_km", { precision: 6, scale: 2 }).notNull(),
  maxKm: decimal("max_km", { precision: 6, scale: 2 }).notNull(),
  fee: decimal("fee", { precision: 12, scale: 2 }).notNull(),
  // Null inherits the shop-wide threshold; a value here overrides it for this band.
  freeAboveSubtotal: decimal("free_above_subtotal", { precision: 12, scale: 2 }),
  freeDeliveryEligible: boolean("free_delivery_eligible").default(true).notNull(),
  // Set when an external courier runs this distance instead of a Healthfield rider.
  courier: varchar("courier", { length: 120 }),
  displayOrder: int("display_order").default(0).notNull(),
  isActive: boolean("is_active").default(true).notNull(),
  ...timestamps,
}, (table) => [index("delivery_bands_order_idx").on(table.displayOrder, table.minKm)]);

export const twoFactorChallenges = mysqlTable("two_factor_challenges", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("user_id").notNull(),
  tokenHash: varchar("token_hash", { length: 64 }).notNull(),
  codeHash: varchar("code_hash", { length: 64 }).notNull(),
  attemptCount: int("attempt_count").default(0).notNull(),
  resendCount: int("resend_count").default(0).notNull(),
  expiresAt: timestamp("expires_at").notNull(),
  expiresAtMs: bigint("expires_at_ms", { mode: "number" }),
  challengeEndsAtMs: bigint("challenge_ends_at_ms", { mode: "number" }).notNull(),
  lastSentAtMs: bigint("last_sent_at_ms", { mode: "number" }),
  usedAt: timestamp("used_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("two_factor_challenges_token_unique").on(table.tokenHash),
  index("two_factor_challenges_user_idx").on(table.userId),
]);

export const authSessions = mysqlTable("auth_sessions", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("user_id").notNull().references(() => users.id),
  tokenHash: varchar("token_hash", { length: 64 }).notNull(),
  expiresAt: timestamp("expires_at").notNull(),
  expiresAtMs: bigint("expires_at_ms", { mode: "number" }).notNull(),
  revokedAt: timestamp("revoked_at").default(sql`null`),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("auth_sessions_token_unique").on(table.tokenHash),
  index("auth_sessions_user_idx").on(table.userId),
  index("auth_sessions_expiry_idx").on(table.expiresAtMs),
]);

export const chatConversations = mysqlTable("chat_conversations", {
  id: int("id").autoincrement().primaryKey(),
  customerId: int("customer_id").notNull().references(() => users.id),
  status: mysqlEnum("status", ["OPEN", "CLOSED"]).default("OPEN").notNull(),
  lastMessageAt: timestamp("last_message_at").defaultNow().notNull(),
  ...timestamps,
}, (table) => [uniqueIndex("chat_customer_unique").on(table.customerId), index("chat_queue_idx").on(table.status, table.lastMessageAt)]);

export const chatMessages = mysqlTable("chat_messages", {
  id: int("id").autoincrement().primaryKey(),
  conversationId: int("conversation_id").notNull().references(() => chatConversations.id),
  senderId: int("sender_id").notNull().references(() => users.id),
  message: text("message").notNull(),
  readAt: timestamp("read_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [index("chat_messages_conversation_idx").on(table.conversationId, table.createdAt)]);

export const healthConditions = mysqlTable("health_conditions", {
  id: int("id").autoincrement().primaryKey(),
  name: varchar("name", { length: 150 }).notNull(),
  slug: varchar("slug", { length: 170 }).notNull(),
  description: varchar("description", { length: 500 }),
  isActive: boolean("is_active").default(true).notNull(),
  displayOrder: int("display_order").default(0).notNull(),
  ...timestamps,
}, (table) => [uniqueIndex("health_conditions_slug_unique").on(table.slug)]);

export const productHealthConditions = mysqlTable("product_health_conditions", {
  id: int("id").autoincrement().primaryKey(),
  productId: int("product_id").notNull().references(() => products.id),
  conditionId: int("condition_id").notNull().references(() => healthConditions.id),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [uniqueIndex("product_condition_unique").on(table.productId, table.conditionId)]);

export const productReviews = mysqlTable("product_reviews", {
  id: int("id").autoincrement().primaryKey(),
  productId: int("product_id").notNull().references(() => products.id),
  customerId: int("customer_id").notNull().references(() => users.id),
  rating: int("rating").notNull(),
  comment: text("comment"),
  isApproved: boolean("is_approved").default(false).notNull(),
  ...timestamps,
}, (table) => [
  uniqueIndex("product_customer_review_unique").on(table.productId, table.customerId),
  index("product_reviews_approved_idx").on(table.productId, table.isApproved),
]);

export const emailVerificationTokens = mysqlTable("email_verification_tokens", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  tokenHash: varchar("token_hash", { length: 64 }).notNull(),
  expiresAt: timestamp("expires_at").notNull(),
  expiresAtMs: bigint("expires_at_ms", { mode: "number" }),
  usedAt: timestamp("used_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [uniqueIndex("email_verification_token_unique").on(table.tokenHash), index("email_verification_user_idx").on(table.userId)]);

export const blogPosts = mysqlTable("blog_posts", {
  id: int("id").autoincrement().primaryKey(),
  title: varchar("title", { length: 220 }).notNull(),
  slug: varchar("slug", { length: 240 }).notNull(),
  excerpt: varchar("excerpt", { length: 500 }).notNull(),
  content: text("content").notNull(),
  // Editorial topic shown as a badge on the blog index and used for its filters.
  category: varchar("category", { length: 60 }),
  imageUrl: varchar("image_url", { length: 500 }),
  metaTitle: varchar("meta_title", { length: 220 }),
  metaDescription: varchar("meta_description", { length: 500 }),
  isPublished: boolean("is_published").default(false).notNull(),
  publishedAt: timestamp("published_at"),
  authorId: int("author_id").references(() => users.id),
  ...timestamps,
}, (table) => [uniqueIndex("blog_posts_slug_unique").on(table.slug), index("blog_posts_published_idx").on(table.isPublished, table.publishedAt)]);

// A promotion. A single-product offer carries its price on the offer item and
// temporarily replaces that product's selling price. A bundle carries `bundlePrice`
// and is sold as one line without altering the individual products' prices.
export const offers = mysqlTable("offers", {
  id: int("id").autoincrement().primaryKey(),
  title: varchar("title", { length: 180 }).notNull(),
  slug: varchar("slug", { length: 200 }).notNull(),
  description: varchar("description", { length: 500 }),
  imageUrl: varchar("image_url", { length: 500 }),
  bundlePrice: decimal("bundle_price", { precision: 12, scale: 2 }),
  startsAt: timestamp("starts_at"),
  endsAt: timestamp("ends_at"),
  isActive: boolean("is_active").default(true).notNull(),
  displayOrder: int("display_order").default(0).notNull(),
  ...timestamps,
}, (table) => [uniqueIndex("offers_slug_unique").on(table.slug), index("offers_active_idx").on(table.isActive, table.endsAt)]);

export const offerItems = mysqlTable("offer_items", {
  id: int("id").autoincrement().primaryKey(),
  offerId: int("offer_id").notNull().references(() => offers.id),
  productId: int("product_id").notNull().references(() => products.id),
  // Per-unit price for single-product offers; null on bundle members, whose price
  // is expressed once by offers.bundlePrice.
  offerPrice: decimal("offer_price", { precision: 12, scale: 2 }),
  quantity: int("quantity").default(1).notNull(),
  displayOrder: int("display_order").default(0).notNull(),
}, (table) => [uniqueIndex("offer_item_unique").on(table.offerId, table.productId), index("offer_items_offer_idx").on(table.offerId)]);

// Products promoted inside an article body. Capped at three by the API so the
// reading experience is not swamped.
export const blogPostProducts = mysqlTable("blog_post_products", {
  id: int("id").autoincrement().primaryKey(),
  postId: int("post_id").notNull().references(() => blogPosts.id),
  productId: int("product_id").notNull().references(() => products.id),
  displayOrder: int("display_order").default(0).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [uniqueIndex("blog_post_product_unique").on(table.postId, table.productId), index("blog_post_products_post_idx").on(table.postId)]);

// Image-only storefront adverts. The public card deliberately contains no copy or
// controls: the uploaded artwork is the complete creative and opens one product or one
// offer. Exactly one of productId and offerId is set (the API enforces it).
export const promotionalBanners = mysqlTable("promotional_banners", {
  id: int("id").autoincrement().primaryKey(),
  title: varchar("title", { length: 180 }).notNull(),
  imageUrl: varchar("image_url", { length: 500 }).notNull(),
  productId: int("product_id").references(() => products.id, { onDelete: "cascade" }),
  // The first linked offer, kept only so a previous build still reads a banner; the full list is
  // promotionalBannerOffers. No foreign key: deleting one of several offers must not delete the banner.
  offerId: int("offer_id"),
  isActive: boolean("is_active").default(true).notNull(),
  displayOrder: int("display_order").default(0).notNull(),
  createdBy: int("created_by").references(() => users.id, { onDelete: "set null" }),
  ...timestamps,
}, (table) => [index("promotional_banners_active_idx").on(table.isActive, table.displayOrder), index("promotional_banners_product_idx").on(table.productId), index("promotional_banners_offer_idx").on(table.offerId)]);

/** The offers a banner opens, in the order chosen. One opens that offer; several open a list of them. */
export const promotionalBannerOffers = mysqlTable("promotional_banner_offers", {
  id: int("id").autoincrement().primaryKey(),
  bannerId: int("banner_id").notNull().references(() => promotionalBanners.id, { onDelete: "cascade" }),
  offerId: int("offer_id").notNull().references(() => offers.id, { onDelete: "cascade" }),
  displayOrder: int("display_order").default(0).notNull(),
}, (table) => [uniqueIndex("promotional_banner_offer_unique").on(table.bannerId, table.offerId), index("promotional_banner_offers_offer_idx").on(table.offerId)]);

/**
 * Every SMS the system sends, with what the gateway said about it.
 *
 * Celcom exposes delivery reports only one message ID at a time, so there is no list to
 * fetch — without this table there is no way to answer "what went out, and did it
 * arrive?". Timestamps are stored as epoch milliseconds rather than nullable TIMESTAMP
 * columns, because production turns those into NOT NULL zero-dates.
 */
export const smsMessages = mysqlTable("sms_messages", {
  id: int("id").autoincrement().primaryKey(),
  recipient: varchar("recipient", { length: 20 }).notNull(),
  purpose: varchar("purpose", { length: 40 }).notNull(),
  senderId: varchar("sender_id", { length: 30 }).notNull(),
  channel: mysqlEnum("channel", ["TRANSACTIONAL", "PROMOTIONAL"]).notNull(),
  message: text("message").notNull(),
  segments: int("segments").default(1).notNull(),
  providerMessageId: varchar("provider_message_id", { length: 64 }),
  status: mysqlEnum("status", ["SENT", "FAILED", "DELIVERED", "UNDELIVERED", "PENDING"]).default("PENDING").notNull(),
  responseCode: varchar("response_code", { length: 10 }),
  detail: varchar("detail", { length: 255 }),
  orderId: int("order_id"),
  campaignId: int("campaign_id"),
  deliveredAtMs: bigint("delivered_at_ms", { mode: "number" }),
  lastCheckedAtMs: bigint("last_checked_at_ms", { mode: "number" }),
  ...timestamps,
}, (table) => [
  index("sms_messages_recent_idx").on(table.createdAt),
  index("sms_messages_status_idx").on(table.status, table.createdAt),
  index("sms_messages_provider_idx").on(table.providerMessageId),
]);

export const campaigns = mysqlTable("campaigns", {
  id: int("id").autoincrement().primaryKey(),
  name: varchar("name", { length: 180 }).notNull(),
  channel: mysqlEnum("channel", ["EMAIL", "SMS", "EMAIL_AND_SMS"]).notNull(),
  subject: varchar("subject", { length: 220 }),
  message: text("message").notNull(),
  status: mysqlEnum("status", ["DRAFT", "SENDING", "SENT", "FAILED"]).default("DRAFT").notNull(),
  recipientCount: int("recipient_count").default(0).notNull(),
  successCount: int("success_count").default(0).notNull(),
  failureCount: int("failure_count").default(0).notNull(),
  createdBy: int("created_by").notNull().references(() => users.id),
  sentAt: timestamp("sent_at"),
  ...timestamps,
}, (table) => [index("campaign_status_idx").on(table.status, table.createdAt)]);

// A consultation is a request for a prescription the customer does not yet hold.
// It is deliberately kept in its own tables: the existing prescriptions pipeline
// assumes a document exists from the moment the row is created, so a consultation
// only joins that pipeline once a prescriber has issued an actual prescription
// (see consultations.prescriptionId), leaving the upload flow untouched.
export const consultations = mysqlTable("consultations", {
  id: int("id").autoincrement().primaryKey(),
  reference: varchar("reference", { length: 40 }).notNull(),
  customerId: int("customer_id").notNull().references(() => users.id),
  status: mysqlEnum("status", ["NEW", "UNDER_REVIEW", "MORE_INFORMATION_REQUIRED", "CONSULTATION_IN_PROGRESS", "CLOSED"]).default("NEW").notNull(),
  // Outcome carries a PENDING member rather than being nullable so that neither
  // the queue filters nor this production database have to reason about NULL.
  outcome: mysqlEnum("outcome", ["PENDING", "PRESCRIPTION_ISSUED", "OTC_RECOMMENDED", "REFERRAL_REQUIRED", "NO_ACTION_REQUIRED"]).default("PENDING").notNull(),
  concern: text("concern").notNull(),
  callbackRequested: boolean("callback_requested").default(false).notNull(),
  callbackPhone: varchar("callback_phone", { length: 30 }),
  prescriptionId: int("prescription_id").references(() => prescriptions.id, { onDelete: "set null" }),
  assignedTo: int("assigned_to").references(() => users.id, { onDelete: "set null" }),
  // Captured as attested at the moment of issue rather than read from the staff
  // profile, so the audit trail survives the prescriber later editing their account.
  prescriberName: varchar("prescriber_name", { length: 200 }),
  prescriberRegistration: varchar("prescriber_registration", { length: 60 }),
  professionalNotes: text("professional_notes"),
  reviewVersion: int("review_version").default(0).notNull(),
  lastMessageAt: timestamp("last_message_at").defaultNow().notNull(),
  ...timestamps,
}, (table) => [
  uniqueIndex("consultations_reference_unique").on(table.reference),
  index("consultations_review_queue_idx").on(table.status, table.createdAt),
  index("consultations_customer_idx").on(table.customerId, table.id),
]);

// Read state is kept as two flags rather than nullable "read at" timestamps: this
// database coerces nullable TIMESTAMP columns into NOT NULL zero dates, which has
// silently broken a feature here before.
export const consultationMessages = mysqlTable("consultation_messages", {
  id: int("id").autoincrement().primaryKey(),
  consultationId: int("consultation_id").notNull().references(() => consultations.id, { onDelete: "cascade" }),
  senderId: int("sender_id").notNull().references(() => users.id),
  senderRole: mysqlEnum("sender_role", ["CUSTOMER", "PROFESSIONAL"]).notNull(),
  message: text("message").notNull(),
  attachmentKey: varchar("attachment_key", { length: 500 }),
  attachmentName: varchar("attachment_name", { length: 255 }),
  attachmentMime: varchar("attachment_mime", { length: 100 }),
  attachmentSize: int("attachment_size"),
  readByCustomer: boolean("read_by_customer").default(false).notNull(),
  readByProfessional: boolean("read_by_professional").default(false).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [index("consultation_messages_thread_idx").on(table.consultationId, table.createdAt)]);

/**
 * VAT handed over to KRA. The dashboard shows VAT collected since the last remittance,
 * so recording one here is what resets the running figure to zero without deleting or
 * rewriting the orders the tax came from.
 */
export const vatRemittances = mysqlTable("vat_remittances", {
  id: int("id").autoincrement().primaryKey(),
  amount: decimal("amount", { precision: 12, scale: 2 }).notNull(),
  orderCount: int("order_count").default(0).notNull(),
  periodFrom: timestamp("period_from").defaultNow().notNull(),
  periodTo: timestamp("period_to").defaultNow().notNull(),
  note: varchar("note", { length: 300 }),
  remittedBy: int("remitted_by").notNull().references(() => users.id),
  ...timestamps,
});

/** Phones and browsers a customer has allowed to receive notifications (see api-service/src/push.ts). */
export const pushDevices = mysqlTable("push_devices", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  sessionHash: varchar("session_hash", { length: 64 }).notNull(),
  endpointHash: varchar("endpoint_hash", { length: 64 }).notNull(),
  endpoint: varchar("endpoint", { length: 1000 }).notNull(),
  p256dh: varchar("p256dh", { length: 200 }).notNull(),
  auth: varchar("auth", { length: 100 }).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [uniqueIndex("push_devices_endpoint_unique").on(table.endpointHash), index("push_devices_session_idx").on(table.sessionHash)]);

/** One row: the key pair that signs notifications, made the first time it is needed. */
export const pushKeys = mysqlTable("push_keys", {
  id: int("id").primaryKey(),
  publicKey: varchar("public_key", { length: 200 }).notNull(),
  privateKey: varchar("private_key", { length: 100 }).notNull(),
});
