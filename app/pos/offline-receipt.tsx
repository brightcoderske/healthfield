"use client";

import { useEffect } from "react";
import { createPortal } from "react-dom";
import { ThermalReceipt } from "@/app/admin/receipts/orders/[id]/thermal-receipt";
import { cashChange } from "@/lib/pos";
import { offlineTotals, type OfflineSale } from "@/lib/pos-offline";
import { vatRateLabel } from "@/lib/vat";
import styles from "./pos.module.css";
import type { PosWorkspaceData } from "./types";

/** Prints a receipt from what the till knows, because the server's receipt page cannot be reached. */
export function OfflineReceipt({ sale, data, branchId, onPrinted }: { sale: OfflineSale; data: PosWorkspaceData; branchId: number; onPrinted: () => void }) {
  useEffect(() => {
    window.addEventListener("afterprint", onPrinted);
    // One moment for the logo, which comes from the saved till.
    const timer = window.setTimeout(() => window.print(), 250);
    return () => { window.clearTimeout(timer); window.removeEventListener("afterprint", onPrinted); };
  }, [onPrinted]);
  const totals = offlineTotals(sale);
  const cash = sale.payments.find((part) => part.method === "CASH");
  const code = sale.payments.find((part) => part.method === "MANUAL_MPESA")?.code ?? null;
  const branch = data.branches.find((entry) => entry.id === branchId);
  const method = sale.payments.length > 1 ? "CASH + M-PESA" : sale.payments[0].method;
  return createPortal(<div className={`offline-receipt ${styles.paper}`}>
    <ThermalReceipt
      order={{
        id: 0, orderNumber: "Follows", customerName: sale.customerName || "Walk-in customer", phone: sale.phone || "", email: null, fulfilmentMethod: sale.delivery ? "DELIVERY" : "PICKUP",
        paymentStatus: code ? "M-PESA_NOT_YET_VERIFIED" : "PAID", paymentMethod: method, paymentReference: code, amountPaid: sale.total, subtotal: totals.subtotal, deliveryFee: totals.deliveryFee,
        discount: sale.discountAmount, total: sale.total, suggestedBranchId: branchId, createdAt: sale.soldAt, vat: totals.vat || null, vatRate: sale.vatRate,
        amountTendered: cash ? cash.cashReceived ?? cash.amount : null, change: cash ? cashChange(cash.amount, cash.cashReceived ?? cash.amount) : null,
      }}
      items={sale.items.map((item) => ({ productName: item.name, packSize: item.packSize, quantity: item.quantity, unitPrice: item.unitPrice, lineTotal: item.unitPrice * item.quantity }))}
      payment={null}
      branch={branch ? { id: branch.id, name: branch.name, code: branch.code, phone: branch.phone || "", address: branch.address || "" } : null}
      business={{ pharmacyName: data.business?.pharmacyName || "Healthfield Pharmacy", phone: data.business?.phone ?? null, address: data.business?.address ?? null, licenceNumber: data.business?.licenceNumber ?? null, taxNumber: data.business?.taxNumber }}
      servedBy={data.cashier.name}
      receiptNumber={sale.receiptNumber}
      vatLabel={vatRateLabel(sale.vatRate)}
      notice={`Made without internet. Keep this number.${code && cash ? ` M-Pesa code ${code}.` : ""}`}
    />
  </div>, document.body);
}
