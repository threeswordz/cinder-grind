// DATA01/02/04: owned, read-only two-Company residual + original audit tie-out.
import {createHash} from 'node:crypto';
import {requireFixtureUrl,isDataIntakeFixture,readOwnedMasterSnapshot,MASTER_INCIDENT_RELATIONSHIP_COUNT} from './data-intake-disposable-target.mjs';
export {assertOwnedMasterIncidentEdges} from './data-intake-disposable-target.mjs';
import {reconstructSyntheticResidual,assessSyntheticResidualState} from './data-master-residual-state.mjs';
import {masterTargetFingerprint} from './data-master-reconciliation-pin.mjs';
import {ResidualVarianceHold,residualFailureFrom} from './data-onboarding-cutover-variance-evidence.mjs';
import {canonicalAuditKind,ownedCanonicalAuditCount,sealOwnedCanonicalAudit} from './data-owned-audit-proof.mjs';
const SHA=/^[a-f0-9]{64}$/u,UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u,SYN=/^SYN_[A-Z0-9_]{1,46}$/u;
const need=v=>{if(!v)throw Error('SYNTHETIC_RESIDUAL_READBACK_HOLD');};
const valid=(v,re)=>typeof v==='string'&&re.test(v);
const hold=()=>({status:'HOLD',code:'SYNTHETIC_RESIDUAL_READBACK_HOLD',actualImport:false,deferredWritesAuthorized:false,productionAuthorized:false});
const fields=['companyKey','companyCode','expectedCompanyId','source','before','expectedStageFingerprint','actorId','correlationId','expectedAuditFingerprint'];
function binding(identity,scopes){
 need(valid(identity,/^[a-f0-9]{32}$/u)&&Array.isArray(scopes)&&scopes.length===2);
 const entries=scopes.map(s=>{need(s&&Object.keys(s).length===fields.length&&fields.every(k=>Object.hasOwn(s,k))&&[s.companyKey,s.companyCode].every(v=>valid(v,SYN))&&[s.expectedCompanyId,s.actorId,s.correlationId].every(v=>valid(v,UUID))&&[s.expectedStageFingerprint,s.expectedAuditFingerprint].every(v=>valid(v,SHA)));const {plan}=reconstructSyntheticResidual({...s,identity});need(ownedCanonicalAuditCount(plan.stage.inserted)!==null);return {scope:s,plan};}).sort((a,b)=>a.scope.companyKey<b.scope.companyKey?-1:1);
 for(const k of ['companyKey','companyCode','expectedCompanyId','correlationId'])need(entries[0].scope[k]!==entries[1].scope[k]);
 const fingerprint=createHash('sha256').update(JSON.stringify(['SYNTHETIC_RESIDUAL_OWNED_READBACK_V1',identity,entries.map(({scope:s})=>[s.companyKey,s.companyCode,s.expectedCompanyId,s.expectedStageFingerprint,s.actorId,s.correlationId,s.expectedAuditFingerprint])])).digest('hex');
 return {entries,fingerprint};
}
export function pinOwnedResidualReadback({identity,scopes}={}){try{return binding(identity,scopes).fingerprint;}catch{return null;}}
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
   const companies=[];for(const [i,{scope,plan}] of entries.entries()){
    const fail=code=>{throw new ResidualVarianceHold(i+1,code);};
    let observed;
    try{observed=await readOwnedMasterSnapshot(tx,identity,scope.companyCode,scope.expectedCompanyId);}catch{fail('TARGET_READ_FAILED');}
    if(!observed||observed.hold)fail('TARGET_SCOPE_OR_PROJECTION_INVALID');
    const data=assessSyntheticResidualState({...scope,identity,target:observed.target});if(data.status!=='SYNTHETIC_RESIDUAL_TIEOUT')fail('RESIDUAL_TIEOUT_INVALID');
    // Use the independently read physical Company ID and fixture marker, not
    // an ID supplied by the source manifest. Preserve the older logical pin.
    const physicalTargetFingerprint=masterTargetFingerprint(scope.companyCode,observed.target,{identity,companyId:observed.companyId});if(!valid(physicalTargetFingerprint,SHA))fail('PHYSICAL_FINGERPRINT_INVALID');
    let audit;try{audit=await verifyOriginalAudit(tx,scope,plan);}catch{fail('ORIGINAL_AUDIT_VERIFICATION_FAILED');}
    companies.push({companyKey:scope.companyKey,phase:data.phase,targetFingerprint:data.targetFingerprint,physicalTargetFingerprint,fullTargetFingerprint:data.fullTargetFingerprint,observedByKind:data.observedByKind,remainingByKind:data.remainingByKind,observedResidualCount:data.observedResidualCount,remainingResidualCount:data.remainingResidualCount,originalStageAuditFingerprint:audit.auditFingerprint,originalStageAuditCount:audit.auditCount});
   }
   return {status:'SYNTHETIC_OWNED_RESIDUAL_RECONCILED',scopeFingerprint:fingerprint,companies,checkedCompanies:companies.length,checkedRelationshipKinds:MASTER_INCIDENT_RELATIONSHIP_COUNT,originalStageAuditVerified:true,residualWriteProvenanceVerified:false,liveAuthorityVerified:false,actualImport:false,deferredWritesAuthorized:false,productionAuthorized:false,gl09GateClosed:false};
  };
}
export async function reconcileOwnedResidualReadback(input,{prisma}={}){
 try{
  const read=prepareOwnedResidualReadback(input);
  return await prisma.$transaction(async tx=>{
   await tx.$executeRaw`SET TRANSACTION READ ONLY`;return read(tx);
  },{isolationLevel:'RepeatableRead',timeout:120000});
 }catch(error){const failure=residualFailureFrom(error);return failure?{...hold(),residualFailure:failure}:hold();}
}
