import type {XpAuthorityReadTransaction} from '../authorization/xp-authority-transaction';
import type {Prisma} from '@prisma/client';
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
  return readAssetInTransaction(tx,access,actor,equipmentId,includeSourceAudit);
 });
}

// Private shared read; callers must establish the existing actor and guarded transaction.
async function readAssetInTransaction(tx:Prisma.TransactionClient,access:AccountingProjectAccess,actor:AuthenticatedUserContext,equipmentId:string,includeSourceAudit=false){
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
}

export async function recheckCanonicalAsset(prisma:AccountingReadClient,access:AccountingProjectAccess,auth:AuthenticatedUserContext,equipmentId:string,previous:unknown,includeSourceAudit=false){
 const current=await readCanonicalAsset(prisma,access,auth,equipmentId,includeSourceAudit);
 if(JSON.stringify(current)!==JSON.stringify(previous))throw Error('ACC_EXPANSION_EVIDENCE_CHANGED');
 return current;
}

type AssetPeriodCensusRow={companyId:string;equipmentId:string;equipmentCode:string;currentVersionId:string|null;cutoffVersionId:string|null;cutoffAmount:string|null;cutoffPurchaseDate:string|null;versionCount:number;currentTimestamp:string|null;cutoffTimestamp:string|null};
const periodHold=():never=>{throw Error('ACC06_SYNTHETIC_PERIOD_SOURCE_HOLD');};
const exactCutoff=(s:unknown):s is string=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(s)&&s>='1900-01-01'&&Number.isFinite(Date.parse(s.slice(0,23)+'Z'))&&new Date(s.slice(0,23)+'Z').toISOString()===s.slice(0,23)+'Z';
// Disposable source input only. No endpoint, no posting or accounting-date decision.
// Require an already-authorized all-Project reader; never omit inaccessible assets
// from the census. Independent lateral source selection and full histories
// are obtained in ONE guarded repeatable-read transaction.
export async function readSyntheticAssetPeriodSources(
 prisma:AccountingReadClient,access:AccountingProjectAccess,auth:AuthenticatedUserContext,
 companyId:string,cutoff:string,periodIds:readonly string[]=[],ledgerRuleIds:readonly string[]=[],
){
 if(!Array.isArray(periodIds)||!Array.isArray(ledgerRuleIds))return periodHold();
 const pinned=pinAccountingAuth(auth),periods=[...periodIds],rules=[...ledgerRuleIds];
 return accountingReadTransaction(prisma,tx=>readAssetPeriodInTransaction(tx,access,pinned,companyId,cutoff,periods,rules));
}

// The owned write composition still re-admits the complete asset reader,
// actor and selected rules inside the outer Serializable Company fence.
export async function readFencedSyntheticAssetPeriodSources(scope:XpAuthorityReadTransaction,access:AccountingProjectAccess,
 cutoff:string,periodIds:readonly string[],ledgerRuleIds:readonly string[]){
 if(process.env.NODE_ENV!=='test'||!scope.auth.permissions.includes('accounting.synthetic.draft')||
  typeof scope.epoch!=='bigint'||scope.epoch<0n)return periodHold();
 return readAssetPeriodInTransaction(scope.tx,access,scope.auth,scope.auth.companyId,cutoff,periodIds,ledgerRuleIds);
}
async function readAssetPeriodInTransaction(tx:Prisma.TransactionClient,access:AccountingProjectAccess,auth:AuthenticatedUserContext,
 companyId:string,cutoff:string,periodIds:readonly string[],ledgerRuleIds:readonly string[]){
 if(process.env.NODE_ENV!=='test'||!id(companyId)||!exactCutoff(cutoff)||
    !Array.isArray(periodIds)||periodIds.length>100||!Array.isArray(ledgerRuleIds)||ledgerRuleIds.length>100)return periodHold();
 const selectedPeriods=[...periodIds];
 const selectedRules=[...ledgerRuleIds];
 if(selectedRules.length&&(!selectedPeriods.length||!selectedRules.every(ruleId=>typeof ruleId==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(ruleId))||new Set(selectedRules).size!==selectedRules.length))return periodHold();
 if(!selectedPeriods.every(periodId=>typeof periodId==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(periodId))||
    new Set(selectedPeriods).size!==selectedPeriods.length)return periodHold();
 const pinned=pinAccountingAuth(auth);
 if(pinned.companyId!==companyId)return periodHold();
  if(process.env.NODE_ENV!=='test')return periodHold();
  const actor=await accountingReadActor(tx,pinned,'equipment.equipment.view',['PROCUREMENT_OFFICER','FINANCE_MANAGER']);
  if(actor.companyId!==companyId||!access.canAccessAll(actor))return denied();
  if(selectedPeriods.length&&!actor.permissions.includes('accounting.synthetic.view'))return denied();
  const census=await tx.$queryRaw<AssetPeriodCensusRow[]>`
   SELECT e.company_id AS "companyId", e.id AS "equipmentId", e.equipment_code AS "equipmentCode",
    tip.id AS "currentVersionId", selected.id AS "cutoffVersionId",
    selected.acquisition_value_thb::text AS "cutoffAmount", selected.purchase_date::text AS "cutoffPurchaseDate",
    counts.n AS "versionCount",
    to_char(tip.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "currentTimestamp",
    to_char(selected.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "cutoffTimestamp"
   FROM equipment e
   LEFT JOIN LATERAL (
    SELECT v.id,v.created_at FROM equipment_asset_register_versions v
    WHERE v.company_id=e.company_id AND v.equipment_id=e.id ORDER BY v.version DESC LIMIT 1
   ) tip ON TRUE
   LEFT JOIN LATERAL (
    SELECT v.id,v.acquisition_value_thb,v.purchase_date,v.created_at FROM equipment_asset_register_versions v
    WHERE v.company_id=e.company_id AND v.equipment_id=e.id AND v.created_at<=${cutoff}::timestamptz
    ORDER BY v.version DESC LIMIT 1
   ) selected ON TRUE
   CROSS JOIN LATERAL (
    SELECT count(*)::int AS n FROM equipment_asset_register_versions v
    WHERE v.company_id=e.company_id AND v.equipment_id=e.id
   ) counts
   WHERE e.company_id=${companyId}::uuid AND e.equipment_code ~ '^CG[0-9]{5}$'
   ORDER BY e.id LIMIT 101
  `;
  if(!Array.isArray(census)||census.length>100||new Set(census.map(r=>r?.equipmentId)).size!==census.length||new Set(census.map(r=>r?.equipmentCode)).size!==census.length)return periodHold();
  const snapshots:Awaited<ReturnType<typeof readAssetInTransaction>>[]=[];
  for(const row of census){
   if(!row||row.companyId!==companyId||!id(row.equipmentId)||!/^CG[0-9]{5}$/.test(row.equipmentCode))return periodHold();
   const snapshot=await readAssetInTransaction(tx,access,actor,row.equipmentId,false);
   if(snapshot.equipmentCode!==row.equipmentCode||snapshot.currentVersionId!==row.currentVersionId||snapshot.history.length!==row.versionCount||(snapshot.sourceTimestampPins.at(-1)?.createdAtExact??null)!==row.currentTimestamp)return periodHold();
   snapshots.push(snapshot);
  }
  const evidence={scope:{fixture:'DISPOSABLE_ASSET_PERIOD_ONLY' as const,companyId,cutoff},census,snapshots};
  if(!selectedPeriods.length)return evidence;
  const periods=await tx.glPeriod.findMany({
   where:{companyId,id:{in:selectedPeriods}},
   select:{id:true,companyId:true,startDate:true,endDate:true,closedAt:true},
   orderBy:{id:'asc'},
  });
  if(periods.length!==selectedPeriods.length)return periodHold();
  const periodEvidence={...evidence,periods:periods.map(period=>({
   ...period,startDate:iso(period.startDate).slice(0,10),endDate:iso(period.endDate).slice(0,10),
  }))};
  if(!selectedRules.length)return periodEvidence;
  // Only explicitly selected disposable rules; no inferred accounting policy.
  const revisions=await tx.glRuleRevision.findMany({
   where:{companyId,id:{in:selectedRules},sourceType:'SYNTHETIC_GENERAL',evidenceReference:'DISPOSABLE_NATIVE_TEST_ONLY'},
   select:{id:true,ruleCode:true,version:true,syntheticMapping:true},orderBy:{id:'asc'},
  });
  if(revisions.length!==selectedRules.length)return periodHold();
  const accountIds=new Set<string>();
  const rules=revisions.map(revision=>{
   const mapping=revision.syntheticMapping;
   if(!/^SYNTHETIC(?:-[A-Z0-9-]+)?$/.test(revision.ruleCode)||!Number.isSafeInteger(revision.version)||revision.version<1||
      !mapping||typeof mapping!=='object'||Array.isArray(mapping)||Object.keys(mapping).length!==2||
      !Array.isArray(mapping.debitAccountIds)||mapping.debitAccountIds.length!==1||
      !Array.isArray(mapping.creditAccountIds)||mapping.creditAccountIds.length!==1)return periodHold();
   const expenseAccountId=mapping.debitAccountIds[0],accumulatedAccountId=mapping.creditAccountIds[0];
   if(typeof expenseAccountId!=='string'||typeof accumulatedAccountId!=='string'||
      ![expenseAccountId,accumulatedAccountId].every(value=>/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value))||
      expenseAccountId===accumulatedAccountId)return periodHold();
   accountIds.add(expenseAccountId);accountIds.add(accumulatedAccountId);
   return {id:revision.id,ruleCode:revision.ruleCode,version:revision.version,expenseAccountId,accumulatedAccountId};
  });
  const accounts=await tx.glAccount.findMany({
   where:{companyId,id:{in:[...accountIds]},isActive:true},
   select:{id:true,code:true,accountType:true},orderBy:{id:'asc'},
  });
  if(accounts.length!==accountIds.size||accounts.some(account=>!/^SYN-[A-Z0-9-]+$/.test(account.code)))return periodHold();
  return {...periodEvidence,ledgerSource:{companyId,rules,accounts}};
}


export const OPERATIONAL_ASSET_REVIEW='accounting.operational.asset.review';
// Reuse actual register histories and their audit provenance in the same
// transaction as the proposed journal review. No assumed allocation.
export async function readOperationalAssetSources(tx:Prisma.TransactionClient,access:AccountingProjectAccess,
 auth:AuthenticatedUserContext,projectId:string,equipmentIds:readonly string[]){
 const actor=await accountingReadActor(tx,auth,'equipment.equipment.view',['PROCUREMENT_OFFICER','FINANCE_MANAGER']);
 if(!actor.permissions.includes(OPERATIONAL_ASSET_REVIEW)||!id(projectId)||!Array.isArray(equipmentIds)||
   !equipmentIds.length||equipmentIds.length>100||new Set(equipmentIds).size!==equipmentIds.length)return denied();
 await access.assertAccess(actor,projectId,tx);
 const snapshots=[];
 for(const equipmentId of equipmentIds){
  const snapshot=await readAssetInTransaction(tx,access,actor,equipmentId,true);
  if(!snapshot.activeProjectIds.includes(projectId)||!('sourceAudit' in snapshot)||snapshot.sourceAudit.status!=='SOURCE_RECORDED')return invalid();
  snapshots.push(snapshot);
 }
 return snapshots;
}
