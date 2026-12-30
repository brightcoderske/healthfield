type Price = number | string | null;
export type Product = {
  id: number; name: string; imageUrl: string | null; price: Price; discountPrice: Price; packSize: string | null;
  prescriptionRequired: boolean; brand?: string | null; categoryId?: number; groupName?: string | null; variantOf?: number | null; variantLabel?: string | null; isFeatured?: boolean;
};
export type Category = { id: number; name: string; parentId: number | null; featuredOnStorefront: boolean };
export type Promotion = { id: number; title: string; imageUrl: string; productId: number | null; offerSlug?: string | null; offerSlugs?: string[] };
export type Home = {
  catalog: Product[]; categories: Category[]; conditions?: { id: number; name: string }[]; promotions?: Promotion[];
  contact: { phone?: string; whatsapp?: string; deliveryMessage?: string; licenceNumber?: string };
};
export type ProductDetail = {
  product: Product & { shortDescription: string | null; description: string | null; strength: string | null; productForm: string | null };
  optionName: string | null;
  variants: Array<{ id: number; variantLabel: string | null }>;
  related: Product[];
};
export type Order = {
  id: number; orderNumber: string; status: string; paymentStatus: string; fulfilmentMethod: string; deliveryAddress: string | null;
  subtotal: Price; deliveryFee: Price; discount: Price; vat: Price; total: Price; createdAt: string;
};
export type OrderDetail = { order: Order; items: Array<{ id: number; productName: string; quantity: number; lineTotal: Price }> };
export type Prescription = { id: number; status: string; pharmacistNotes: string | null; createdAt: string; orderNumber: string | null; paymentStatus: string | null };
export type PrescriptionDetail = {
  request: Prescription;
  items: { id: number; productName: string; requestedQuantity: number; approvedQuantity: number | null; unitPrice: Price; availability: string; pharmacistNote: string | null }[];
  order: Order | null;
};
export type CheckoutInfo = {
  customer: { firstName: string; lastName: string; email: string; phone: string | null } | null;
  vat: { enabled?: boolean; rate?: number }; payment: { onlineCodEnabled?: boolean };
};
export type Quote = { available: boolean; fee: number; distanceKm: number; message: string };
export type PlacedOrder = { id: number; orderNumber: string; total: number; duplicate?: boolean };
export type Session = { firstName: string; email: string; role: string };
