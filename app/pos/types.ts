export type PosBranch = { id: number; name: string; code: string; phone?: string; address?: string };
export type PosTill = { id: number; branchId: number; name: string; code: string; mpesaTillNumber: string | null };
export type PosProduct = { id: number; name: string; sku: string; barcode: string | null; brand: string | null; packSize: string | null; imageUrl: string | null; price: number; discountPrice: number | null; prescriptionRequired?: boolean; categoryId?: number };
export type PosStock = { branchId: number; productId: number; available: number; reorderLevel: number };
export type PosSession = { id: number; sessionNumber: string; branchId: number; tillId: number; branchName: string; tillName: string; openingFloat: number; openingCash: number; openedAt: string };
export type HeldSale = { id: number; label: string; customerName: string | null; phone: string | null; email: string | null; cart: Array<{ productId: number; quantity: number }>; discountAmount: number; heldAt: string };
export type PosExpense = { id: number; category: string; description: string; amount: number; paymentMethod: "CASH" | "MPESA" | "OTHER"; reference: string | null; incurredAt: string };
export type PosTotals = { sales: number; profit: number | null; cashSales: number; mpesaSales: number; manualSales: number; discounts: number; expenses: number; cashExpenses: number; expectedCash: number; transactionCount: number; stockReceivedUnits: number; returns?: number; pastCash?: number } | null;
export type PosCashier = { id: number; name: string; role: string; branchId?: number | null };
export type PosSupplier = { id: number; name: string; phone: string | null; lastReceivedAt: string | null };
export type PosWorkspaceData = {
  /** When the server began reading these figures, by its own clock. */
  readAt?: number;
  /** Main categories only; every product carries the one it belongs under. */
  categories?: Array<{ id: number; name: string }>;
  cashier: PosCashier;
  cashiers?: PosCashier[];
  branches: PosBranch[];
  tills: PosTill[];
  products: PosProduct[];
  suppliers: PosSupplier[];
  stock: PosStock[];
  activeSession: PosSession | null;
  /** Every till this cashier has open, the newest first; `activeSession` is the one asked for. */
  openSessions?: Array<{ id: number; tillId: number; sessionNumber: string; branchName: string; tillName: string; openedAt: string }>;
  /** What this account may do besides selling. Missing from an older server, and then nothing extra shows. */
  can?: { multiTill: boolean; backdate: boolean; reports: boolean; live: boolean; returns: boolean; history: boolean };
  heldSales: HeldSale[];
  expenses: PosExpense[];
  totals: PosTotals;
  payment: { cashEnabled: boolean; mpesaEnabled: boolean; manualEnabled: boolean; tillNumber: string | null; accountName: string | null };
  /** Optional: the API service deploys separately, so an older build omits it. */
  vat?: { enabled: boolean; rate: number };
  /** Whether this cashier may sell at a price other than the shelf price (POS_PRICE_EDIT). */
  canEditPrices?: boolean;
  /** The browser Maps key for finding a delivery location; null when maps are not set up. */
  delivery?: { mapsApiKey: string | null };
  /** For a receipt printed by the till itself, without internet. */
  business?: { pharmacyName: string; phone: string | null; address: string | null; licenceNumber: string | null; taxNumber: string | null } | null;
};

export type PosReport = {
  summary: { sales: number; orders: number; discounts: number; refunds: number; profit: number | null; unpricedSales: number | null };
  dailySales: Array<{ date: string; sales: number; orders: number }>;
  paymentMethods: Array<{ method: string; amount: number }>;
  cashierPerformance: Array<{ cashier: string; cashierId: number | null; sales: number; orders: number }>;
  bestProducts: Array<{ product: string; units: number; sales: number }>;
  sessions: Array<{ sessionNumber: string; branchName: string; cashierFirst: string; cashierLast: string; sales: number; expectedCash: number | null; actualCash: number | null; cashDifference: number | null; openedAt: string; closedAt: string | null }>;
  lowStock: Array<{ product: string; branch: string; available: number; reorderLevel: number }>;
  expiringProducts: Array<{ product: string; branch: string; batchNumber: string | null; expiryDate: string; quantityRemaining: number }>;
  /** Deliveries, the latest received first. Missing from an older server. */
  invoices?: Array<{ id: number; number: string; supplier: string; invoice: string | null; branch: string; total: number; products: number; units: number; receivedAt: string }>;
};
