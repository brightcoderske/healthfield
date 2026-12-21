import Link from "next/link";
import { Users } from "lucide-react";
import { backendJson } from "@/lib/backend-api";
import { SearchableTable } from "../searchable-table";
import { AddCustomer } from "./add-customer";
export const dynamic="force-dynamic";
export default async function CustomersPage(){const {customers}=await backendJson<{customers:Array<{id:number;firstName:string;lastName:string;email:string|null;phone:string|null;isActive:boolean;createdAt:string}>}>("/v1/views/admin/customers");return <main className="data-page customer-table-page"><header className="customer-table-header"><div><a href="/admin">← Dashboard</a><h1>Customers</h1></div><div className="customer-table-actions"><Link className="customer-from-sales-link" href="/admin/customers/from-sales">People who have bought</Link><AddCustomer/></div></header><SearchableTable columns={["Customer","Phone","Status","Joined"]} placeholder="Search customer name, email or phone" rows={customers.map(row=>({id:row.id,cells:[{primary:`${row.firstName} ${row.lastName}`,secondary:row.email||"No email",href:`/admin/customers/${row.id}`},{primary:row.phone||"No phone"},{primary:row.isActive?"Active":"Suspended"},{primary:new Date(row.createdAt).toLocaleDateString("en-KE")}]}))} empty={<><Users/><strong>No registered customers</strong><span>New registrations appear here.</span></>}/></main>}
