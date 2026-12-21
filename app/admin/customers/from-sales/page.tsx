import Link from "next/link";
import { backendJson } from "@/lib/backend-api";
import { SalesContactList, type SalesContactRow } from "./sales-contact-list";

export const dynamic = "force-dynamic";

export default async function CustomersFromSalesPage() {
  const { contacts } = await backendJson<{ contacts: SalesContactRow[] }>("/v1/views/admin/customers/from-sales");
  return <main className="data-page customer-table-page sales-contacts-page">
    <header className="customer-table-header">
      <div>
        <Link href="/admin/customers">← Customers</Link>
        <h1>People who have bought</h1>
        <p>Every phone number from online orders, till (POS) sales and walk-in sales, once each. Names are what was typed on the sale, or the name Safaricom sent with the M-Pesa payment; blank when neither.</p>
      </div>
    </header>
    <SalesContactList contacts={contacts}/>
  </main>;
}
