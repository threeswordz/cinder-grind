import type {Prisma,PrismaClient} from '@prisma/client';
import type {AuthenticatedUserContext} from '../auth/auth.types';
import type {ProjectAccessService} from '../projects/project-access.service';
export type AccountingReadClient=Pick<PrismaClient,'$transaction'>;
export type AccountingProjectAccess=Pick<ProjectAccessService,'assertAccess'|'canAccessAll'>;
import {linkedSnapshotEvidence} from './acc02-linked-snapshot-evidence';
import {readApSourceAudit} from './accounting-source-audit-reader';
import {readApApprovalActionEvidence} from './acc02-approval-action-evidence';
import {evaluateSyntheticExactAp,type SyntheticInvoiceFacts} from './acc02-synthetic-exact-match';
const invalid=():never=>{throw Error('ACC02_CANONICAL_SOURCE_INVALID')};
const denied=():never=>{throw Error('ACC_EXPANSION_READ_DENIED')};
const id=(x:unknown):x is string=>typeof x==='string'&&x.length>0&&x.length<=200&&x.trim()===x;
const iso=(x:unknown)=>{if(!(x instanceof Date)||!Number.isFinite(x.getTime()))return invalid();return x.toISOString()};
// Decimal.js may emit exponent notation for exact populated database values.
// Expand its object representation without Number conversion or rounding;
// downstream projectors retain their field-specific precision/scale bounds.
export function canonicalAccountingDecimal(x:unknown){
 if(typeof x==='string')return x;
 if(!x||typeof x!=='object'||typeof x.toString!=='function')return invalid();
 const s=x.toString();
 if(typeof s!=='string'||s.length>80)return invalid();
 if(/^(0|[1-9][0-9]*)(\.[0-9]+)?$/.test(s))return s;
 const m=/^(0|[1-9][0-9]*)(?:\.([0-9]+))?[eE]([+-]?[0-9]{1,2})$/.exec(s);
 if(!m)return invalid();
 const whole=m[1]??invalid(),frac=m[2]??'',digits=whole+frac,exponent=Number(m[3]);
 if(digits.length>38||Math.abs(exponent)>38)return invalid();
 const point=whole.length+exponent;
 let w,f;
 if(point<=0){w='0';f='0'.repeat(-point)+digits}
 else if(point>=digits.length){w=digits+'0'.repeat(point-digits.length);f=''}
 else {w=digits.slice(0,point);f=digits.slice(point)}
 w=w.replace(/^0+(?=\d)/,'');f=f.replace(/0+$/,'');
 if(w.length>38||f.length>8)return invalid();
 return f?w+'.'+f:w;
}
const decimal=canonicalAccountingDecimal;
const bounded=<T extends {id:string}>(rows:T[])=>{if(!Array.isArray(rows)||rows.length>1000)return invalid();const ids=new Set<string>();for(const r of rows){if(!r||!id(r.id)||ids.has(r.id))return invalid();ids.add(r.id)}return rows};
const exact=<T extends {id:string}>(rows:T[],ids:string[])=>{bounded(rows);if(rows.length!==ids.length||rows.some(r=>!ids.includes(r.id)))return invalid();return rows};
const unique=(xs:string[])=>[...new Set(xs)].sort();
const scope=(r:{companyId:string;projectId:string|null;supplierId:string},h:{companyId:string;projectId:string;supplierId:string})=>r.companyId===h.companyId&&r.projectId===h.projectId&&r.supplierId===h.supplierId;
const states=['DRAFT','SUBMITTED','APPROVED','REJECTED'];
// Capture only trusted request context fields; no mutable caller arrays retained.
// Both canonical readers pin before the transaction guard's first await.
export function pinAccountingAuth(auth:AuthenticatedUserContext):AuthenticatedUserContext{
 if(!auth||![auth.sessionId,auth.userId,auth.companyId].every(id)||!Array.isArray(auth.permissions)||!Array.isArray(auth.roleCodes)||!auth.permissions.every(id)||!auth.roleCodes.every(id))return denied();
 const copy={sessionId:auth.sessionId,userId:auth.userId,companyId:auth.companyId,email:auth.email,displayName:auth.displayName,csrfTokenHash:auth.csrfTokenHash,roleCodes:[...new Set(auth.roleCodes)].sort(),permissions:[...new Set(auth.permissions)].sort()};
 Object.freeze(copy.roleCodes);Object.freeze(copy.permissions);
 return Object.freeze(copy);
}
// Match existing sessionAuthority: BOTH assignment and role Company must match.
export async function accountingReadActor(tx:Prisma.TransactionClient,auth:AuthenticatedUserContext,permission:string,allowedRoles:readonly string[]|null=null):Promise<AuthenticatedUserContext>{
 const pinned=pinAccountingAuth(auth);
 const allowed=allowedRoles===null?null:Object.freeze([...allowedRoles]);
 if(!pinned.permissions.includes(permission))return denied();
 const session=await tx.userSession.findFirst({where:{id:pinned.sessionId,userId:pinned.userId,revokedAt:null,expiresAt:{gt:new Date()},user:{companyId:pinned.companyId,isActive:true,company:{isActive:true}}},select:{user:{select:{employee:{select:{companyId:true,isActive:true}},userRoles:{select:{companyId:true,role:{select:{companyId:true,isActive:true,roleCode:true,rolePermissions:{select:{permission:{select:{permissionCode:true}}}}}}}}}}}});
 if(session?.user?.employee?.isActive!==true||session.user.employee.companyId!==pinned.companyId||!Array.isArray(session.user.userRoles))return denied();
 const roles=session.user.userRoles.filter(a=>a?.companyId===pinned.companyId&&a.role?.isActive===true&&a.role.companyId===pinned.companyId&&pinned.roleCodes.includes(a.role.roleCode)).map(a=>a.role);
 if(roles.some(r=>!Array.isArray(r.rolePermissions)||r.rolePermissions.some(p=>!id(p?.permission?.permissionCode))))return denied();
 const roleCodes=[...new Set(roles.map(r=>r.roleCode))].sort();Object.freeze(roleCodes);
 const permissions=[...new Set(roles.flatMap(r=>r.rolePermissions.map(p=>p.permission.permissionCode)))].filter(p=>pinned.permissions.includes(p)).sort();Object.freeze(permissions);
 if(!permissions.includes(permission)||(allowed&&!roleCodes.some(r=>allowed.includes(r))))return denied();
 return Object.freeze({...pinned,roleCodes,permissions});
}
const invoiceSelect={id:true,companyId:true,projectId:true,supplierId:true,currencyCode:true,state:true,totalAmount:true,updatedAt:true} as const satisfies Prisma.SupplierInvoiceSelect;
const itemSelect={id:true,companyId:true,projectId:true,supplierInvoiceId:true,purchaseOrderLineId:true,goodsReceiptItemId:true,amount:true,updatedAt:true} as const satisfies Prisma.SupplierInvoiceItemSelect;
const poSelect={id:true,purchaseOrderId:true,materialId:true,uomId:true,quantity:true,unitPrice:true,amount:true,updatedAt:true,purchaseOrder:{select:{id:true,companyId:true,projectId:true,supplierId:true,currencyCode:true,scopeKind:true,revisionNo:true,updatedAt:true}}} as const satisfies Prisma.PurchaseOrderLineSelect;
const grSelect={id:true,goodsReceiptId:true,purchaseOrderLineId:true,materialId:true,uomId:true,quantity:true,createdAt:true,goodsReceipt:{select:{id:true,companyId:true,projectId:true,supplierId:true,purchaseOrderId:true,updatedAt:true,postedAt:true,reversedAt:true}}} as const satisfies Prisma.GoodsReceiptItemSelect;
const query=<W,S>(where:W,select:S)=>({where,select,orderBy:{id:'asc' as const},take:1001});
type ReceiptRow=Prisma.GoodsReceiptItemGetPayload<{select:typeof grSelect}>;
// Accounting-only transaction boundary. Apply the database read-only mode before
// the first source or authorization query; verify both settings on that same tx.
// Never retry without the guard if PostgreSQL or the restricted role rejects it.
export async function accountingReadTransaction<T>(prisma:AccountingReadClient,read:(tx:Prisma.TransactionClient)=>Promise<T>):Promise<T>{
 return prisma.$transaction(async tx=>{
  await tx.$executeRaw`SET TRANSACTION READ ONLY`;
  const settings=await tx.$queryRaw<{readOnly:unknown;isolation:unknown}[]>`SELECT current_setting('transaction_read_only') AS "readOnly", current_setting('transaction_isolation') AS "isolation"`;
  if(!Array.isArray(settings)||settings.length!==1||settings[0]?.readOnly!=='on'||settings[0]?.isolation!=='repeatable read')throw Error('ACC_EXPANSION_READ_TRANSACTION_INVALID');
  return read(tx);
 },{isolationLevel:'RepeatableRead'});
}
// Internal read-only candidate. access must be trusted ProjectAccessService; no route registered.
export async function readCanonicalAp(prisma:AccountingReadClient,access:AccountingProjectAccess,auth:AuthenticatedUserContext,projectId:string,invoiceId:string,includeSourceAudit:boolean|'approval-actions'=false,syntheticFacts?:SyntheticInvoiceFacts){
 if(syntheticFacts!==undefined&&(process.env.NODE_ENV!=='test'||includeSourceAudit!==false))throw Error('ACC02_SYNTHETIC_ACTIVATION_HOLD');
 const facts=syntheticFacts===undefined?undefined:structuredClone(syntheticFacts);
 if(!id(projectId)||!id(invoiceId))return invalid();
 const pinned=pinAccountingAuth(auth);
 return accountingReadTransaction(prisma,async tx=>{
  const actor=await accountingReadActor(tx,pinned,'finance.supplier_invoice.view');
  await access.assertAccess(actor,projectId,tx);
  const h=await tx.supplierInvoice.findFirst({where:{id:invoiceId,companyId:actor.companyId,projectId},select:invoiceSelect});
  if(!h||h.id!==invoiceId||h.companyId!==actor.companyId||h.projectId!==projectId||!id(h.supplierId)||h.currencyCode!=='THB'||!states.includes(h.state))return invalid();
  const companyId=h.companyId,supplierId=h.supplierId,currencyCode=h.currencyCode;
  const sc={companyId,projectId,supplierId}, invoiceScope={...sc,currencyCode};
  const items=bounded(await tx.supplierInvoiceItem.findMany(query({companyId,projectId,supplierInvoiceId:invoiceId},itemSelect)));
  if(!items.length)return invalid();
  for(const i of items)if(i.companyId!==companyId||i.projectId!==projectId||i.supplierInvoiceId!==invoiceId||!(i.purchaseOrderLineId===null||id(i.purchaseOrderLineId))||!(i.goodsReceiptItemId===null||id(i.goodsReceiptItemId)))return invalid();
  const grIds=unique(items.flatMap(i=>i.goodsReceiptItemId===null?[]:[i.goodsReceiptItemId]));
  const linked=grIds.length?exact(await tx.goodsReceiptItem.findMany(query({id:{in:grIds},goodsReceipt:sc},grSelect)),grIds):[];
  for(const r of linked)if(!r.goodsReceipt||!scope(r.goodsReceipt,h)||r.goodsReceipt.id!==r.goodsReceiptId||!id(r.purchaseOrderLineId))return invalid();
  const poIds=unique([...items.flatMap(i=>i.purchaseOrderLineId===null?[]:[i.purchaseOrderLineId]),...linked.map(r=>r.purchaseOrderLineId)]);
  const pos=poIds.length?exact(await tx.purchaseOrderLine.findMany(query({id:{in:poIds},purchaseOrder:{...invoiceScope,scopeKind:'SINGLE_PROJECT'}},poSelect)),poIds):[];
  const poLines=pos.map(p=>{
   const po=p.purchaseOrder;
   if(!po||!scope(po,h)||po.id!==p.purchaseOrderId||po.currencyCode!==currencyCode||po.scopeKind!=='SINGLE_PROJECT'||!Number.isSafeInteger(po.revisionNo)||po.revisionNo<0||!id(p.materialId)||!id(p.uomId))return invalid();
   return {...invoiceScope,id:p.id,poId:po.id,scopeKind:po.scopeKind,sourceVersion:[po.revisionNo,iso(po.updatedAt),iso(p.updatedAt)].join('/'),materialId:p.materialId,uomId:p.uomId,quantity:decimal(p.quantity),unitPrice:decimal(p.unitPrice),amount:decimal(p.amount)};
  });
  const allGr=poIds.length?bounded(await tx.goodsReceiptItem.findMany(query({purchaseOrderLineId:{in:poIds},goodsReceipt:sc},grSelect))):[];
  const receipt=(r:ReceiptRow)=>{
   const g=r.goodsReceipt;
   if(!g||!scope(g,h)||g.id!==r.goodsReceiptId||!poIds.includes(r.purchaseOrderLineId)||!id(r.materialId)||!id(r.uomId)||!id(g.purchaseOrderId))return invalid();
   const posted=g.postedAt!==null,reversed=g.reversedAt!==null;
   return {...invoiceScope,id:r.id,receiptId:g.id,poLineId:r.purchaseOrderLineId,poId:g.purchaseOrderId,sourceVersion:[iso(r.createdAt),iso(g.updatedAt),posted?iso(g.postedAt):'-',reversed?iso(g.reversedAt):'-'].join('/'),materialId:r.materialId,uomId:r.uomId,quantity:decimal(r.quantity),posted,reversed};
  };
  const priorReceiptItems=allGr.map(receipt);
  const allIds=unique(allGr.map(r=>r.id));
  const links=[...(poIds.length?[{purchaseOrderLineId:{in:poIds}}]:[]),...(allIds.length?[{goodsReceiptItemId:{in:allIds}}]:[])];
  const prior=links.length?bounded(await tx.supplierInvoiceItem.findMany(query({companyId,projectId,supplierInvoiceId:{not:invoiceId},supplierInvoice:invoiceScope,OR:links},{...itemSelect,supplierInvoice:{select:invoiceSelect}}))):[];
  const priorRows=prior.map(i=>{
   const v=i.supplierInvoice;
   if(!v||!scope(v,h)||v.currencyCode!==currencyCode||i.companyId!==companyId||i.projectId!==projectId||v.id!==i.supplierInvoiceId||v.id===invoiceId||!states.includes(v.state))return invalid();
   return {...invoiceScope,id:i.id,invoiceId:v.id,invoiceVersion:iso(v.updatedAt),state:v.state,poLineId:i.purchaseOrderLineId,receiptItemId:i.goodsReceiptItemId,amount:decimal(i.amount)};
  });
  // Deterministic invoice anchor, not DB snapshot identifier or cryptographic digest.
  const snapshotId=invoiceId+'/'+iso(h.updatedAt);
  const current={snapshotId,invoice:{...invoiceScope,id:h.id,sourceVersion:iso(h.updatedAt),state:h.state,totalAmount:decimal(h.totalAmount),lines:items.map(i=>({id:i.id,invoiceId:i.supplierInvoiceId,companyId:i.companyId,projectId:i.projectId,poLineId:i.purchaseOrderLineId,receiptItemId:i.goodsReceiptItemId,amount:decimal(i.amount)}))},poLines,receiptItems:linked.map(receipt)};
  const evidence=linkedSnapshotEvidence({current,priorSnapshotId:snapshotId,priorReceiptItems,priorRows});
  const pins=(rows:{id:string;updatedAt:Date}[])=>rows.map(i=>({id:i.id,updatedAt:iso(i.updatedAt)})).sort((a,b)=>a.id<b.id?-1:1);
  const result={...evidence,invoiceItemPins:pins(items),priorItemPins:pins(prior),queryBasis:'SCOPED_REPEATABLE_READ_CANDIDATE',databaseCompletenessProven:false};
  if(facts!==undefined){
   // Separate test-only branch: prove current approved single-Project PO headers
   // in the SAME guarded snapshot. Missing/adjusted headers never qualify.
   if(process.env.NODE_ENV!=='test')throw Error('ACC02_SYNTHETIC_ACTIVATION_HOLD');
   const headerIds=unique(poLines.map(p=>p.poId));
   const headers=headerIds.length?exact(await tx.purchaseOrder.findMany(query({id:{in:headerIds},...invoiceScope,scopeKind:'SINGLE_PROJECT'},{id:true,companyId:true,projectId:true,supplierId:true,currencyCode:true,scopeKind:true,revisionNo:true,updatedAt:true,cancelledAt:true,nextRevision:{select:{id:true}},approvalInstance:{select:{companyId:true,entityType:true,entityId:true,approvalState:true,completedAt:true}},discountAmount:true,freightAmount:true,additionalChargeAmount:true,vatRatePercent:true})),headerIds):[];
   const approved=headers.filter(p=>{
    const approval=p.approvalInstance;
    if(!scope(p,h)||p.currencyCode!==currencyCode||p.scopeKind!=='SINGLE_PROJECT'||!pos.some(line=>line.purchaseOrderId===p.id&&line.purchaseOrder.revisionNo===p.revisionNo&&iso(line.purchaseOrder.updatedAt)===iso(p.updatedAt)))return invalid();
    return p.cancelledAt===null&&p.nextRevision===null&&approval?.companyId===companyId&&approval.entityType==='PURCHASE_ORDER'&&approval.entityId===p.id&&approval.approvalState==='APPROVED'&&approval.completedAt!==null&&[p.discountAmount,p.freightAmount,p.additionalChargeAmount,p.vatRatePercent].every(v=>v!==null&&/^0(?:\.0+)?$/.test(decimal(v)));
   }).map(p=>p.id);
   const syntheticMatch=evaluateSyntheticExactAp({current,priorSnapshotId:snapshotId,priorReceiptItems,priorRows},result.invoiceItemPins,approved,facts);
   return {...result,syntheticMatch};
  }
  // Read source approval/audit only after authorization, inside this same snapshot.
  if(!includeSourceAudit)return result;
  const sourceAudit=await readApSourceAudit(tx,h);
  if(includeSourceAudit==='approval-actions')return {...result,sourceAudit,approvalActionEvidence:await readApApprovalActionEvidence(tx,companyId,sourceAudit)};
  return {...result,sourceAudit};
 });
}

// Re-read through a new authorized transaction; never accept stale evidence as a write token.
export async function recheckCanonicalAp(prisma:AccountingReadClient,access:AccountingProjectAccess,auth:AuthenticatedUserContext,projectId:string,invoiceId:string,previous:unknown,includeSourceAudit:boolean|'approval-actions'=false){
 const current=await readCanonicalAp(prisma,access,auth,projectId,invoiceId,includeSourceAudit);
 if(JSON.stringify(current)!==JSON.stringify(previous))throw Error('ACC_EXPANSION_EVIDENCE_CHANGED');
 return current;
}

/** Recheck a positive synthetic observation through the existing read-only
 * authorization transaction. A HOLD or changed source/document never verifies. */
export async function recheckCanonicalSyntheticAp(prisma:AccountingReadClient,access:AccountingProjectAccess,auth:AuthenticatedUserContext,projectId:string,invoiceId:string,previous:unknown,facts:SyntheticInvoiceFacts){
 if(process.env.NODE_ENV!=='test')throw Error('ACC02_SYNTHETIC_ACTIVATION_HOLD');
 const pinned=structuredClone(previous);
 const current=await readCanonicalAp(prisma,access,auth,projectId,invoiceId,false,facts);
 const match='syntheticMatch' in current?current.syntheticMatch:undefined;
 if(!match||typeof match!=='object'||!('state' in match)||match.state!=='EXACT_SYNTHETIC_MATCH'||JSON.stringify(current)!==JSON.stringify(pinned))throw Error('ACC_EXPANSION_EVIDENCE_CHANGED');
 return current;
}
