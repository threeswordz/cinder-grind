import type {AuthenticatedUserContext} from '../auth/auth.types';
import type {AccountingReadClient,AccountingProjectAccess} from './acc02-canonical-read-adapter';
import type {AssetVersionSource} from './acc06-asset-register-evidence';
type AssetVersionRow=Omit<AssetVersionSource,'createdAt'>&{createdAt:Date;createdAtExact:string};
import {accountingReadActor,accountingReadTransaction,pinAccountingAuth} from './acc02-canonical-read-adapter';
import {assetEvidence} from './acc06-asset-register-evidence';
import {readAssetSourceAudit} from './accounting-source-audit-reader';
const invalid=():never=>{throw Error('ACC06_CANONICAL_SOURCE_INVALID')};
const denied=():never=>{throw Error('ACC_EXPANSION_READ_DENIED')};
const id=(x:unknown):x is string=>typeof x==='string'&&x.length>0&&x.length<=200&&x.trim()===x;
const iso=(x:unknown)=>{if(!(x instanceof Date)||!Number.isFinite(x.getTime()))return invalid();return x.toISOString()};
// Same existing register read role/permission and historical assignment boundary.
export async function readCanonicalAsset(prisma:AccountingReadClient,access:AccountingProjectAccess,auth:AuthenticatedUserContext,equipmentId:string,includeSourceAudit=false){
 if(!id(equipmentId))return invalid();
 const pinned=pinAccountingAuth(auth);
 return accountingReadTransaction(prisma,async tx=>{
  const actor=await accountingReadActor(tx,pinned,'equipment.equipment.view',['PROCUREMENT_OFFICER','FINANCE_MANAGER']);
  const companyId=actor.companyId;
  const equipment=await tx.equipment.findFirst({where:{id:equipmentId,companyId},select:{id:true,companyId:true,equipmentCode:true}});
  if(!equipment||equipment.id!==equipmentId||equipment.companyId!==companyId||!/^CG[0-9]{5}$/.test(equipment.equipmentCode))return invalid();
  // Match existing asset-register current/future-open access gate; historical
  // membership alone does not re-admit a previously assigned restricted actor.
  const today=new Date(new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Bangkok',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date())+'T00:00:00.000Z');
  if(!Number.isFinite(today.getTime()))return invalid();
  const active=await tx.equipmentAssignment.findMany({where:{companyId,equipmentId,OR:[{assignedTo:null},{assignedFrom:{lte:today},assignedTo:{gte:today}}]},select:{projectId:true},take:3});
  if(!Array.isArray(active)||active.length>2||active.some(a=>!id(a?.projectId)))return invalid();
  if(!active.length&&!access.canAccessAll(actor))return denied();
  const assignments=await tx.equipmentAssignment.findMany({where:{companyId,equipmentId},distinct:['projectId'],select:{projectId:true},orderBy:{projectId:'asc'},take:101});
  if(!Array.isArray(assignments)||assignments.length>100||assignments.some(a=>!id(a?.projectId))||new Set(assignments.map(a=>a.projectId)).size!==assignments.length)return invalid();
  if(active.some(a=>!assignments.some(h=>h.projectId===a.projectId)))return invalid();
  const activeProjectIds=[...new Set(active.map(a=>a.projectId))].sort();
  const historicalProjectIds=assignments.map(a=>a.projectId).sort();
  for(const p of historicalProjectIds)await access.assertAccess(actor,p,tx);
  // Preserve exact assignment identity/date pins after all Project checks.
  // Existing scope census and active gate stay unchanged; compare the row-level
  // population with both earlier scoped queries in this same read-only tx.
  const sourceAssignments=await tx.equipmentAssignment.findMany({where:{companyId,equipmentId},select:{id:true,companyId:true,equipmentId:true,projectId:true,assignedFrom:true,assignedTo:true,updatedAt:true},orderBy:{id:'asc'},take:1001});
  if(!Array.isArray(sourceAssignments)||sourceAssignments.length>1000)return invalid();
  const day=(x:unknown)=>{const s=iso(x);if(!s.endsWith('T00:00:00.000Z'))return invalid();return s.slice(0,10)};
  const ids=new Set<string>(),sourceActive:string[]=[],sourceProjects=new Set<string>();
  const assignmentPins=sourceAssignments.map(r=>{
   if(!r||!id(r.id)||ids.has(r.id)||r.companyId!==companyId||r.equipmentId!==equipmentId||!historicalProjectIds.includes(r.projectId))return invalid();
   ids.add(r.id);sourceProjects.add(r.projectId);
   const from=day(r.assignedFrom),to=r.assignedTo===null?null:day(r.assignedTo);
   if(to!==null&&to<from)return invalid();
   const asOf=day(today);
   if(to===null||(from<=asOf&&to>=asOf))sourceActive.push(r.projectId);
   return {id:r.id,projectId:r.projectId,assignedFrom:from,assignedTo:to,updatedAt:iso(r.updatedAt)};
  }).sort((a,b)=>a.id<b.id?-1:1);
  if(JSON.stringify([...sourceProjects].sort())!==JSON.stringify(historicalProjectIds)||JSON.stringify(sourceActive.sort())!==JSON.stringify(active.map(a=>a.projectId).sort()))return invalid();
  // Fixed tagged-template SELECT with bound parameters, no unsafe SQL.
  const rows=await tx.$queryRaw<AssetVersionRow[]>`
   SELECT id, company_id AS "companyId", equipment_id AS "equipmentId",
    equipment_code_snapshot AS "equipmentCode", version, previous_version_id AS "previousVersionId",
    purchase_date::text AS "purchaseDate", acquisition_value_thb::text AS "acquisitionValueTHB",
    evidence_reference AS "evidenceReference", recorded_base_location AS "recordedBaseLocation",
    reason, recorded_by_user_id AS "recordedByUserId", created_at AS "createdAt",
    to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAtExact"
   FROM equipment_asset_register_versions
   WHERE company_id=${companyId}::uuid AND equipment_id=${equipmentId}::uuid
   ORDER BY version DESC LIMIT 101
  `;
  if(!Array.isArray(rows)||rows.length>100)return invalid();
  const head=rows[0]?.id??null;
  const versions=rows.map(r=>{
   const createdAt=iso(r.createdAt);
   if(typeof r.createdAtExact!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(r.createdAtExact)||r.createdAtExact.slice(0,23)+'Z'!==createdAt)return invalid();
   return {...r,createdAt};
  });
  if(versions.some((r,i)=>r.version!==versions.length-i))return invalid();
  const evidence=assetEvidence({companyId,equipmentId,equipmentCode:equipment.equipmentCode,snapshotId:equipmentId+'/'+(head??'empty'),currentVersionId:head,versions});
  const result={...evidence,activeProjectIds,historicalProjectIds,assignmentPins,sourceTimestampPins:versions.map(r=>({id:r.id,createdAtExact:r.createdAtExact})).reverse(),queryBasis:'SCOPED_REPEATABLE_READ_CANDIDATE',databaseCompletenessProven:false};
  // Reconcile audit receipts only after all historical Project checks and version validation.
  return includeSourceAudit?{...result,sourceAudit:await readAssetSourceAudit(tx,companyId,equipmentId,versions)}:result;
 });
}

export async function recheckCanonicalAsset(prisma:AccountingReadClient,access:AccountingProjectAccess,auth:AuthenticatedUserContext,equipmentId:string,previous:unknown,includeSourceAudit=false){
 const current=await readCanonicalAsset(prisma,access,auth,equipmentId,includeSourceAudit);
 if(JSON.stringify(current)!==JSON.stringify(previous))throw Error('ACC_EXPANSION_EVIDENCE_CHANGED');
 return current;
}
