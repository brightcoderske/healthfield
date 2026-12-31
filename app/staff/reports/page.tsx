import { redirect } from "next/navigation";
import { requireRole } from "@/lib/auth";
import { hasAnyStaffPermission, SALES_OFFICE_PERMISSIONS } from "@/lib/staff-permissions";
import { SalesOffice } from "@/app/sales-office/sales-office";

export const dynamic = "force-dynamic";

export default async function StaffSalesReportsPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const session = await requireRole(["STAFF", "ADMIN", "SUPER_ADMIN"]);
  if (!hasAnyStaffPermission(session.role, session.permissions, SALES_OFFICE_PERMISSIONS)) redirect("/unauthorized");
  return <SalesOffice role={session.role} permissions={session.permissions ?? []} tab={(await searchParams).tab}/>;
}
