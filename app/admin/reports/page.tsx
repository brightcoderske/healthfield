import { requireRole } from "@/lib/auth";
import { SalesOffice } from "@/app/sales-office/sales-office";

export const dynamic = "force-dynamic";

export default async function AdminSalesReportsPage({ searchParams }: { searchParams: Promise<{ tab?: string; person?: string }> }) {
  const session = await requireRole(["ADMIN", "SUPER_ADMIN"]);
  const { tab, person } = await searchParams;
  return <SalesOffice role={session.role} permissions={session.permissions ?? []} tab={tab} person={person}/>;
}
