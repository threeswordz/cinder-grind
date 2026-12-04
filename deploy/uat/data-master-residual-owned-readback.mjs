// DATA01/02/04: owned, read-only two-Company residual + original audit tie-out.
import {createHash} from 'node:crypto';
import {requireFixtureUrl,isDataIntakeFixture,readOwnedMasterSnapshot} from './data-intake-disposable-target.mjs';
import {reconstructSyntheticResidual,assessSyntheticResidualState} from './data-master-residual-state.mjs';
import {canonicalAuditKind,ownedCanonicalAuditCount,sealOwnedCanonicalAudit} from './data-owned-audit-proof.mjs';
const SHA=/^[a-f0-9]{64}$/u,UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u,SYN=/^SYN_[A-Z0-9_]{1,46}$/u;
const need=v=>{if(!v)throw Error('SYNTHETIC_RESIDUAL_READBACK_HOLD');};
const valid=(v,re)=>typeof v==='string'&&re.test(v);
const hold=()=>({status:'HOLD',code:'SYNTHETIC_RESIDUAL_READBACK_HOLD',actualImport:false,deferredWritesAuthorized:false,productionAuthorized:false});
// Fixed incident-edge queries; scope either end of the join, not just the
// owner of the projected row. Detect cross-Company AND cross-Project links.
const incidentQueries=[
 'SELECT m.id FROM public.materials m JOIN public.units_of_measure u ON u.id=m.default_uom_id WHERE (m.company_id=$1 OR u.company_id=$1) AND m.company_id<>u.company_id',
 'SELECT p.id FROM public.projects p JOIN public.customers c ON c.id=p.customer_id WHERE (p.company_id=$1 OR c.company_id=$1) AND p.company_id<>c.company_id',
 "SELECT p.id FROM public.projects p JOIN public.status_definitions s ON s.id=p.status_definition_id WHERE (p.company_id=$1 OR s.company_id=$1) AND (p.company_id<>s.company_id OR s.entity_type<>'PROJECT')",
 'SELECT w.id FROM public.warehouses w JOIN public.projects p ON p.id=w.project_id WHERE (w.company_id=$1 OR p.company_id=$1) AND w.company_id<>p.company_id',
 'SELECT w.id FROM public.wbs_elements w JOIN public.wbs_elements parent ON parent.id=w.parent_id JOIN public.projects p ON p.id=w.project_id JOIN public.projects pp ON pp.id=parent.project_id WHERE (p.company_id=$1 OR pp.company_id=$1) AND w.project_id<>parent.project_id',
 'SELECT b.id FROM public.boqs b JOIN public.projects p ON p.id=b.project_id WHERE (b.company_id=$1 OR p.company_id=$1) AND b.company_id<>p.company_id',
 'SELECT i.id FROM public.boq_items i JOIN public.boqs b ON b.id=i.boq_id JOIN public.boq_sections s ON s.id=i.section_id JOIN public.boqs sb ON sb.id=s.boq_id WHERE (b.company_id=$1 OR sb.company_id=$1) AND i.boq_id<>s.boq_id',
 'SELECT i.id FROM public.boq_items i JOIN public.boqs b ON b.id=i.boq_id JOIN public.units_of_measure u ON u.id=i.uom_id WHERE (b.company_id=$1 OR u.company_id=$1) AND b.company_id<>u.company_id',
 'SELECT i.id FROM public.boq_items i JOIN public.boqs b ON b.id=i.boq_id JOIN public.wbs_elements w ON w.id=i.wbs_id JOIN public.projects p ON p.id=w.project_id WHERE (b.company_id=$1 OR p.company_id=$1) AND (b.project_id<>w.project_id OR b.company_id<>p.company_id)',
 'SELECT i.id FROM public.boq_items i JOIN public.boqs b ON b.id=i.boq_id JOIN public.cost_codes c ON c.id=i.cost_code_id WHERE (b.company_id=$1 OR c.company_id=$1) AND b.company_id<>c.company_id'
];
const fields=['companyKey','companyCode','expectedCompanyId','source','before','expectedStageFingerprint','actorId','correlationId','expectedAuditFingerprint'];
function binding(identity,scopes){
 need(valid(identity,/^[a-f0-9]{32}$/u)&&Array.isArray(scopes)&&scopes.length===2);
 const entries=scopes.map(s=>{need(s&&Object.keys(s).length===fields.length&&fields.every(k=>Object.hasOwn(s,k))&&[s.companyKey,s.companyCode].every(v=>valid(v,SYN))&&[s.expectedCompanyId,s.actorId,s.correlationId].every(v=>valid(v,UUID))&&[s.expectedStageFingerprint,s.expectedAuditFingerprint].every(v=>valid(v,SHA)));const {plan}=reconstructSyntheticResidual({...s,identity});need(ownedCanonicalAuditCount(plan.stage.inserted)!==null);return {scope:s,plan};}).sort((a,b)=>a.scope.companyKey<b.scope.companyKey?-1:1);
 for(const k of ['companyKey','companyCode','expectedCompanyId','correlationId'])need(entries[0].scope[k]!==entries[1].scope[k]);
 const fingerprint=createHash('sha256').update(JSON.stringify(['SYNTHETIC_RESIDUAL_OWNED_READBACK_V1',identity,entries.map(({scope:s})=>[s.companyKey,s.companyCode,s.expectedCompanyId,s.expectedStageFingerprint,s.actorId,s.correlationId,s.expectedAuditFingerprint])])).digest('hex');
 return {entries,fingerprint};
}
export function pinOwnedResidualReadback({identity,scopes}={}){try{return binding(identity,scopes).fingerprint;}catch{return null;}}
// Internal owned-transaction guard; caller proves the disposable fixture and Company scope first.
export async function assertOwnedMasterIncidentEdges(tx,companyId){need(valid(companyId,UUID));for(const sql of incidentQueries){const rows=await tx.$queryRawUnsafe(sql.replaceAll('$1','$1::uuid')+' LIMIT 1',companyId);need(Array.isArray(rows)&&rows.length===0);}}
async function verifyOriginalAudit(tx,scope,plan){
 const {expectedCompanyId:companyId,actorId,correlationId,expectedAuditFingerprint}=scope,inserted=plan.stage.inserted,count=ownedCanonicalAuditCount(inserted);need(count!==null);
 const events=await tx.auditLog.findMany({where:{companyId,correlationId},orderBy:{id:'asc'},take:count+1});need(Array.isArray(events)&&events.length===count);
 const persisted=[];
 for(const event of events){const kind=canonicalAuditKind(event.entityType);need(kind!==null&&event.companyId===companyId&&event.actorUserId===actorId&&event.correlationId===correlationId);
  const row=await tx[kind==='uom'?'unitOfMeasure':kind].findFirst({where:{id:event.entityId,companyId},...(kind==='material'?{include:{defaultUom:true}}:{})});need(row);persisted.push({auditId:event.id,row});}
 const proof=sealOwnedCanonicalAudit({planFingerprint:plan.ownedStagePlanFingerprint,companyId,actorId,correlationId,inserted,events,persisted,expectedAuditFingerprint});need(proof.status==='SYNTHETIC_CANONICAL_AUDIT_VERIFIED');return proof;
}
// All scope and independent original pins checked before a DB read. No calls
// to the write service, no journal modifications, no lost receipt inference.
export function prepareOwnedResidualReadback(input){
  const {identity,url,scopes,expectedScopeFingerprint}=structuredClone(input);
  need(process.env.NODE_ENV==='test'&&url===process.env.DATA_INTAKE_FIXTURE_DATABASE_URL);requireFixtureUrl(url,identity);
  const {entries,fingerprint}=binding(identity,scopes);need(valid(expectedScopeFingerprint,SHA)&&fingerprint===expectedScopeFingerprint);
  return async tx=>{
   need(await isDataIntakeFixture(tx,identity));
   const companies=[];for(const {scope,plan} of entries){
    await assertOwnedMasterIncidentEdges(tx,scope.expectedCompanyId);
    const observed=await readOwnedMasterSnapshot(tx,identity,scope.companyCode,scope.expectedCompanyId);need(!observed.hold);
    const data=assessSyntheticResidualState({...scope,identity,target:observed.target});need(data.status==='SYNTHETIC_RESIDUAL_TIEOUT');
    const audit=await verifyOriginalAudit(tx,scope,plan);
    companies.push({companyKey:scope.companyKey,phase:data.phase,targetFingerprint:data.targetFingerprint,fullTargetFingerprint:data.fullTargetFingerprint,observedByKind:data.observedByKind,remainingByKind:data.remainingByKind,observedResidualCount:data.observedResidualCount,remainingResidualCount:data.remainingResidualCount,originalStageAuditFingerprint:audit.auditFingerprint,originalStageAuditCount:audit.auditCount});
   }
   return {status:'SYNTHETIC_OWNED_RESIDUAL_RECONCILED',scopeFingerprint:fingerprint,companies,checkedCompanies:companies.length,checkedRelationshipKinds:incidentQueries.length,originalStageAuditVerified:true,residualWriteProvenanceVerified:false,liveAuthorityVerified:false,actualImport:false,deferredWritesAuthorized:false,productionAuthorized:false,gl09GateClosed:false};
  };
}
export async function reconcileOwnedResidualReadback(input,{prisma}={}){
 try{
  const read=prepareOwnedResidualReadback(input);
  return await prisma.$transaction(async tx=>{
   await tx.$executeRaw`SET TRANSACTION READ ONLY`;return read(tx);
  },{isolationLevel:'RepeatableRead',timeout:120000});
 }catch{return hold();}
}
