"use client";

import { FormEvent, useMemo, useState } from "react";
import { KeyRound, Plus, Search, ShieldCheck, Trash2, UserPlus, UserRound, X } from "lucide-react";
import "./staff-source.css";
import { DEFAULT_STAFF_PERMISSIONS, STAFF_PERMISSION_GROUPS, STAFF_PERMISSION_VALUES, type StaffPermission } from "@/lib/staff-permissions";

type Store = { id:number; name:string };
type Customer = { id:number; firstName:string; lastName:string; email:string|null; phone:string|null };
type Staff = { id:number; firstName:string; lastName:string; email:string; phone:string|null; role:"STAFF"|"ADMIN"|"SUPER_ADMIN"; homeBranchId:number|null; isActive:boolean; twoFactorEnabled:boolean; permissions:StaffPermission[] };

export function StaffManager({ initialStaff, stores, canManageAdmins }: { initialStaff:Staff[]; stores:Store[]; canManageAdmins:boolean }) {
  const [rows,setRows]=useState(initialStaff);
  const [query,setQuery]=useState("");
  const [editing,setEditing]=useState<Staff|"new"|null>(null);
  const [fromCustomer,setFromCustomer]=useState(false);
  const [customer,setCustomer]=useState<Customer|null>(null);
  const [selectedRole,setSelectedRole]=useState<"STAFF"|"ADMIN">("STAFF");
  const [saving,setSaving]=useState<number|"new"|null>(null);
  const [error,setError]=useState("");
  const [confirmDelete,setConfirmDelete]=useState(false);
  const [permissionsEditing,setPermissionsEditing]=useState<Staff|null>(null);
  const [permissionDraft,setPermissionDraft]=useState<StaffPermission[]>([]);
  const [permissionSaving,setPermissionSaving]=useState(false);
  const [notice,setNotice]=useState("");
  const shown=useMemo(()=>rows.filter((row)=>`${row.firstName} ${row.lastName} ${row.email}`.toLowerCase().includes(query.toLowerCase())),[rows,query]);
  const current=editing==="new"?null:editing;

  function openEditor(staff:Staff|"new"){
    setSelectedRole(staff==="new"||staff.role!=="ADMIN"?"STAFF":"ADMIN");
    setEditing(staff);setFromCustomer(false);setCustomer(null);setConfirmDelete(false);setError("");setNotice("");
  }
  function openPermissions(staff:Staff){setPermissionsEditing(staff);setPermissionDraft(staff.permissions);setError("");setNotice("")}
  function togglePermission(permission:StaffPermission){setPermissionDraft((current)=>current.includes(permission)?current.filter((item)=>item!==permission):[...current,permission])}

  async function savePermissions(){
    if(!permissionsEditing||permissionSaving)return;
    setPermissionSaving(true);setError("");
    try{
      const response=await fetch(`/api/staff/${permissionsEditing.id}/permissions`,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({permissions:permissionDraft})});
      const data=await response.json().catch(()=>({}));
      if(!response.ok){setError(data.error||"Staff permissions could not be saved.");return}
      setRows((items)=>items.map((row)=>row.id===permissionsEditing.id?{...row,permissions:data.permissions}:row));
      setNotice(`${permissionsEditing.firstName}'s permissions were saved. Their current sessions were signed out.`);
      setPermissionsEditing(null);
    }catch{setError("Staff permissions could not be saved. Check the connection and try again.")}
    finally{setPermissionSaving(false)}
  }

  async function promote(form:FormData){
    if(!customer||saving)return;
    const role=String(form.get("role")) as Staff["role"],homeBranchId=form.get("homeBranchId")?Number(form.get("homeBranchId")):null;
    setSaving("new");setError("");setNotice("");
    try{
      const response=await fetch("/api/staff",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({customerId:customer.id,role,homeBranchId,email:String(form.get("email")||""),password:String(form.get("password")||"")})}),data=await response.json().catch(()=>({}));
      if(!response.ok){setError(data.error||"This customer could not be made staff.");return}
      setRows((items)=>[{id:data.id,firstName:data.firstName,lastName:data.lastName,email:data.email,phone:data.phone,role,homeBranchId:role==="STAFF"?homeBranchId:null,isActive:true,twoFactorEnabled:false,permissions:role==="STAFF"?[...DEFAULT_STAFF_PERMISSIONS]:[]},...items]);
      setNotice(`${data.firstName} ${data.lastName} is now ${role==="STAFF"?"staff. Use Roles to choose what they may do.":"an administrator."} They sign in again with ${data.email}.`);
      setEditing(null);
    }catch{setError("This customer could not be made staff. Check the connection and try again.")}
    finally{setSaving(null)}
  }

  async function save(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(!editing)return;
    if(editing==="new"&&fromCustomer){await promote(new FormData(event.currentTarget));return}
    const form=new FormData(event.currentTarget);
    const payload={firstName:String(form.get("firstName")),lastName:String(form.get("lastName")),email:String(form.get("email")),phone:String(form.get("phone")||""),role:String(form.get("role")),homeBranchId:form.get("homeBranchId")?Number(form.get("homeBranchId")):null,password:String(form.get("password")||"")||undefined,isActive:form.get("isActive")==="on"};
    const isNew=editing==="new",id=isNew?"new":editing.id;setSaving(id);setError("");setNotice("");
    try{
      const response=await fetch(isNew?"/api/staff":`/api/staff/${id}`,{method:isNew?"POST":"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)}),data=await response.json().catch(()=>({}));
      if(!response.ok){setError(data.error||"Staff account could not be saved.");return}
      if(isNew)setRows((items)=>[{...payload,id:data.id,phone:payload.phone||null,role:payload.role as Staff["role"],twoFactorEnabled:false,permissions:payload.role==="STAFF"?[...DEFAULT_STAFF_PERMISSIONS]:[]} as Staff,...items]);
      else setRows((items)=>items.map((row)=>row.id===id?{...row,...payload,phone:payload.phone||null,role:payload.role as Staff["role"],email:row.email,permissions:row.role!==payload.role&&payload.role==="STAFF"?[...DEFAULT_STAFF_PERMISSIONS]:payload.role==="ADMIN"?[]:row.permissions}:row));
      setEditing(null);
    }catch{setError("Staff account could not be saved. Check the connection and try again.")}
    finally{setSaving(null)}
  }

  async function remove(){
    if(!current)return;setSaving(current.id);setError("");
    try{const response=await fetch(`/api/staff/${current.id}`,{method:"DELETE"}),data=await response.json().catch(()=>({}));if(!response.ok){setError(data.error||"Staff account could not be deleted.");return}setRows((items)=>items.filter((row)=>row.id!==current.id));setEditing(null);setConfirmDelete(false)}
    catch{setError("Staff account could not be deleted. Check the connection and try again.")}
    finally{setSaving(null)}
  }

  return <main className="compact-admin-page">
    <header><div><a href="/admin">← Dashboard</a><h1>Staff</h1></div><button onClick={()=>openEditor("new")}><Plus/> Add staff</button></header>
    {notice?<div className="staff-permission-notice" role="status">{notice}</div>:null}
    <div className="compact-table-tools"><label><Search/><input placeholder="Search staff name or email" value={query} onChange={(event)=>setQuery(event.target.value)}/></label><span>{shown.length} accounts</span></div>
    <div className="compact-table"><div className="compact-table-head manager-row staff-manager-row"><span>Staff member</span><span>Role</span><span>Store</span><span>Phone</span><span>Status</span><span>Actions</span></div>{shown.map((row)=><div className={`compact-table-row manager-row staff-manager-row ${saving===row.id?"row-saving":""}`} key={row.id}>
      <span><UserRound/>{row.role==="STAFF"||(canManageAdmins&&row.role==="ADMIN")?<button className="row-link" onClick={()=>openEditor(row)}>{row.firstName} {row.lastName}</button>:<b>{row.firstName} {row.lastName}</b>}<small>{row.email}</small></span>
      <b>{row.role.replace("_"," ")}</b><span>{stores.find((store)=>store.id===row.homeBranchId)?.name||"Not assigned"}</span><span>{row.phone||"—"}</span>
      <span className={row.isActive?"status-active":"status-inactive"}>{saving===row.id?"Saving…":row.isActive?"Active":"Suspended"}<small className="staff-2fa-state"><ShieldCheck/> {row.twoFactorEnabled?"Email 2FA active":"Starts at next login"}</small></span>
      <span className="staff-row-actions">{row.role==="STAFF"?<button type="button" onClick={()=>openPermissions(row)}><KeyRound/> Roles <small>{row.permissions.length}</small></button>:<small>{row.role==="SUPER_ADMIN"?"Owner access":"Full admin access"}</small>}</span>
    </div>)}</div>

    {editing?<div className="product-modal" onClick={()=>setEditing(null)}><form onSubmit={save} onClick={(event)=>event.stopPropagation()}>
      <header><h2>{editing==="new"?"Add staff":"Edit staff"}</h2><button type="button" onClick={()=>setEditing(null)} aria-label="Close editor"><X/></button></header>
      {editing==="new"?<div className="staff-source" role="group" aria-label="Who is joining"><button type="button" aria-pressed={!fromCustomer} onClick={()=>{setFromCustomer(false);setError("")}}><Plus/> New person</button><button type="button" aria-pressed={fromCustomer} onClick={()=>{setFromCustomer(true);setError("")}}><UserPlus/> Existing customer</button></div>:null}
      {editing==="new"&&fromCustomer?<div className="product-form-grid">
        {customer?<div className="full staff-chosen"><UserRound/><span><strong>{customer.firstName} {customer.lastName}</strong><small>{[customer.phone,customer.email].filter(Boolean).join(" · ")}</small></span><button type="button" onClick={()=>{setCustomer(null);setError("")}}>Change</button></div>:<FindCustomer choose={(found)=>{setCustomer(found);setError("")}}/>}
        {customer?<><label>Role<select name="role" value={selectedRole} onChange={(event)=>setSelectedRole(event.target.value as "STAFF"|"ADMIN")}><option value="STAFF">Staff</option>{canManageAdmins?<option value="ADMIN">Administrator</option>:null}</select></label><label>Assigned store<select name="homeBranchId" defaultValue="" required={selectedRole==="STAFF"} disabled={selectedRole==="ADMIN"}><option value="">{selectedRole==="STAFF"?"Select assigned shop":"Not assigned"}</option>{stores.map((store)=><option value={store.id} key={store.id}>{store.name}</option>)}</select></label>
          {customer.email?null:<label className="full">Email to sign in with<input type="email" name="email" required autoComplete="off"/></label>}
          <label className="full">{customer.email?"Temporary password (leave blank: they keep their own)":"Temporary password"}<input type="password" name="password" minLength={8} required={!customer.email} autoComplete="new-password"/></label>
          <p className="full staff-source-note">Their past orders stay on record. While they are staff they sign in to the staff area, not to the customer account page.</p></>:null}
      </div>:<div className="product-form-grid"><label>First name<input name="firstName" defaultValue={current?.firstName||""} required/></label><label>Last name<input name="lastName" defaultValue={current?.lastName||""} required/></label><label>Email<input type="email" name="email" defaultValue={current?.email||""} readOnly={editing!=="new"} required/></label><label>Phone<input name="phone" defaultValue={current?.phone||""}/></label><label>Role<select name="role" value={selectedRole} onChange={(event)=>setSelectedRole(event.target.value as "STAFF"|"ADMIN")}><option value="STAFF">Staff</option>{canManageAdmins?<option value="ADMIN">Administrator</option>:null}</select></label><label>Assigned store<select name="homeBranchId" defaultValue={current?.homeBranchId||""} required={selectedRole==="STAFF"} disabled={selectedRole==="ADMIN"}><option value="">{selectedRole==="STAFF"?"Select assigned shop":"Not assigned"}</option>{stores.map((store)=><option value={store.id} key={store.id}>{store.name}</option>)}</select></label><label className="full">{editing==="new"?"Temporary password":"New password (leave blank to keep)"}<input type="password" name="password" minLength={8} required={editing==="new"}/></label><label className="check-label"><input type="checkbox" name="isActive" defaultChecked={current?.isActive??true}/> Active account</label></div>}
      {current&&confirmDelete?<div className="staff-delete-warning"><strong>Delete {current.firstName}&apos;s staff account?</strong><p>Login access will end immediately. Historical order and audit records will remain intact.</p><button type="button" onClick={remove} disabled={saving!==null}><Trash2/> Permanently disable account</button></div>:null}
      {error?<div className="auth-error">{error}</div>:null}
      <footer>{current&&(current.role==="STAFF"||(canManageAdmins&&current.role==="ADMIN"))?<button className="staff-delete-trigger" type="button" onClick={()=>setConfirmDelete((value)=>!value)}><Trash2/> Delete account</button>:null}<button type="button" onClick={()=>setEditing(null)}>Cancel</button><button disabled={saving!==null||(editing==="new"&&fromCustomer&&!customer)}>{saving?"Saving…":editing==="new"&&fromCustomer?"Make staff":"Save staff"}</button></footer>
    </form></div>:null}

    {permissionsEditing?<div className="staff-permissions-modal" onClick={()=>!permissionSaving&&setPermissionsEditing(null)}><section role="dialog" aria-modal="true" aria-labelledby="staff-permissions-title" onClick={(event)=>event.stopPropagation()}>
      <header><div><small>Operational access</small><h2 id="staff-permissions-title">{permissionsEditing.firstName} {permissionsEditing.lastName} roles</h2><p>{permissionsEditing.email} · {stores.find((store)=>store.id===permissionsEditing.homeBranchId)?.name||"No assigned shop"}</p></div><button type="button" onClick={()=>setPermissionsEditing(null)} aria-label="Close roles"><X/></button></header>
      <div className="staff-permissions-summary"><strong>{permissionDraft.length} of {STAFF_PERMISSION_VALUES.length} permissions selected</strong><span>Tabs appear only when their view permission is enabled. Every protected action is also checked by the API.</span></div>
      <div className="staff-permissions-grid">{STAFF_PERMISSION_GROUPS.map((group)=><fieldset key={group.label}><legend>{group.label}</legend>{group.permissions.map((permission)=><label key={permission.value}><input type="checkbox" checked={permissionDraft.includes(permission.value)} onChange={()=>togglePermission(permission.value)}/><span><strong>{permission.label}</strong><small>{permission.description}</small></span></label>)}</fieldset>)}</div>
      {error?<div className="auth-error">{error}</div>:null}
      <footer><button type="button" onClick={()=>setPermissionDraft([...STAFF_PERMISSION_VALUES])}>Select all</button><button type="button" onClick={()=>setPermissionDraft([])}>Clear all</button><span/><button type="button" onClick={()=>setPermissionsEditing(null)}>Cancel</button><button type="button" className="primary" disabled={permissionSaving} onClick={savePermissions}>{permissionSaving?"Saving roles…":"Save roles"}</button></footer>
    </section></div>:null}
  </main>;
}

function FindCustomer({ choose }: { choose:(customer:Customer)=>void }) {
  const [text,setText]=useState("");
  const [found,setFound]=useState<Customer[]|null>(null);
  const [busy,setBusy]=useState(false);
  const [problem,setProblem]=useState("");
  async function find(){
    if(busy)return;setBusy(true);setProblem("");
    const response=await fetch("/api/staff/customers",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({q:text.trim()})}).catch(()=>null),data=await response?.json().catch(()=>null);
    if(response?.ok&&data)setFound(data.customers);else setProblem(data?.error||"Customers could not be searched. Check the connection and try again.");
    setBusy(false);
  }
  return <div className="full staff-find">
    <label>Find the customer<input value={text} onChange={(event)=>setText(event.target.value)} onKeyDown={(event)=>{if(event.key==="Enter"){event.preventDefault();void find()}}} placeholder="Name, phone number or email" autoComplete="off" autoFocus/></label>
    <button type="button" onClick={()=>void find()} disabled={busy}><Search/> {busy?"Searching…":"Find"}</button>
    {problem?<p role="alert">{problem}</p>:null}
    {found?found.length?<ul>{found.map((row)=><li key={row.id}><button type="button" onClick={()=>choose(row)}><strong>{row.firstName} {row.lastName}</strong><small>{[row.phone,row.email||"No email yet"].filter(Boolean).join(" · ")}</small></button></li>)}</ul>:<p role="status">No customer account matches.</p>:null}
  </div>;
}
