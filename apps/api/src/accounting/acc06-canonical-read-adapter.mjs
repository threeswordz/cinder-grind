import {accountingReadActor} from './acc02-canonical-read-adapter.mjs';
import {assetEvidence} from './acc06-asset-register-evidence.mjs';
const invalid=()=>{throw Error('ACC06_CANONICAL_SOURCE_INVALID')};
const denied=()=>{throw Error('ACC_EXPANSION_READ_DENIED')};
const id=x=>typeof x==='string'&&x.length>0&&x.length<=200&&x.trim()===x;
const iso=x=>{if(!(x instanceof Date)||!Number.isFinite(x.getTime()))return invalid();return x.toISOString()};
// Same existing register read role/permission and historical assignment boundary.
export async function readCanonicalAsset(prisma,access,auth,equipmentId){
 if(!id(equipmentId))return invalid();
 return prisma.$transaction(async tx=>{
  const actor=await accountingReadActor(tx,auth,'equipment.equipment.view',['PROCUREMENT_OFFICER','FINANCE_MANAGER']);
  const companyId=actor.companyId;
  const equipment=await tx.equipment.findFirst({where:{id:equipmentId,companyId},select:{id:true,companyId:true,equipmentCode:true}});
  if(!equipment||equipment.id!==equipmentId||equipment.companyId!==companyId||!/^CG[0-9]{5}$/.test(equipment.equipmentCode))return invalid();
  const assignments=await tx.equipmentAssignment.findMany({where:{companyId,equipmentId},distinct:['projectId'],select:{projectId:true},orderBy:{projectId:'asc'},take:101});
  if(!Array.isArray(assignments)||assignments.length>100||assignments.some(a=>!id(a?.projectId))||new Set(assignments.map(a=>a.projectId)).size!==assignments.length)return invalid();
  if(!assignments.length&&!access.canAccessAll(actor))return denied();
  for(const a of assignments)await access.assertAccess(actor,a.projectId,tx);
  // Fixed tagged-template SELECT with bound parameters, no unsafe SQL.
  const rows=await tx.$queryRaw`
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
  return {...evidence,sourceTimestampPins:versions.map(r=>({id:r.id,createdAtExact:r.createdAtExact})).reverse(),queryBasis:'SCOPED_REPEATABLE_READ_CANDIDATE',databaseCompletenessProven:false};
 },{isolationLevel:'RepeatableRead'});
}
