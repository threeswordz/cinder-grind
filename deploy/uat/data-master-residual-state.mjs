// DATA01/04: read-only tie-out of a previously pinned synthetic staged plan.
// Never authorize or perform any of the deferred writes.
import {planMasterIntake,rehearsePersistedMasterBatch as batch} from './data-master-intake.mjs';
import {prepareStagedMasterImport,buildStagedMasterWriteRequest} from './data-master-staged-plan.mjs';
const SHA=/^[a-f0-9]{64}$/u;
const need=v=>{if(!v)throw Error('SYNTHETIC_RESIDUAL_HOLD');};
const hold=()=>({status:'HOLD',code:'SYNTHETIC_RESIDUAL_HOLD',actualImport:false,deferredWritesAuthorized:false,productionAuthorized:false});
const kinds=['company','uom','supplier','employee','material','documentType','customer','status','project','warehouse','wbs','costCode','boq','boqSection','boqItem'];
const sum=counts=>kinds.reduce((n,k)=>n+counts[k],0);
// Reconstruct original stage and full end-state from the independently pinned
// synthetic pre-state. Never approve a new plan from a changed live snapshot.
export function reconstructSyntheticResidual({identity,companyCode,expectedCompanyId,source,before,expectedStageFingerprint}={}){
 const scope={identity,companyCode,expectedCompanyId,source,target:before};
 need(typeof expectedStageFingerprint==='string'&&SHA.test(expectedStageFingerprint));
 const plan=prepareStagedMasterImport(scope);need(plan.status==='SYNTHETIC_STAGED_PLAN_PREPARED'&&plan.stageFingerprint===expectedStageFingerprint);
 const request=buildStagedMasterWriteRequest({...scope,plan,expectedStageFingerprint});need(request);
 const run=(csv,receipt)=>batch({companyCode,source:csv,target:before,receipt,expectedPlanFingerprint:receipt.planFingerprint});
 const stage=run(request.source,plan.stage),full=run(source,plan.full);
 need(stage.status==='SYNTHETIC_BATCH_REHEARSED'&&['SYNTHETIC_BATCH_REHEARSED','SYNTHETIC_BATCH_REPLAY_NOOP'].includes(full.status)&&stage.afterFingerprint===plan.stage.afterFingerprint&&full.afterFingerprint===plan.full.afterFingerprint);
 return {plan,stage:stage.snapshot,full:full.snapshot}; // internal synthetic rows; never emit as evidence
}
function subset(source,target){
 const check=planMasterIntake(source,target);
 need(check.status==='SYNTHETIC_INSERT_PLAN_ONLY'&&kinds.every(k=>check.counts[k].new===0&&check.counts[k].conflict===0));
}
export function assessSyntheticResidualState(input={}){
 try{
  const {companyCode,source,target,expectedStageFingerprint}=input;
  const {plan,stage,full}=reconstructSyntheticResidual(input);
  // Both checks are required. Upper bound alone would allow disappearance of
  // pre-existing rows (including source rows that could be re-created).
  // Lower bound alone would allow extra unrelated records or changed residuals.
  subset(stage,target);subset(target,full);
  const outstanding=batch({companyCode,source,target});need(outstanding.status==='SYNTHETIC_BATCH_PREPARED'&&outstanding.afterFingerprint===plan.full.afterFingerprint&&outstanding.sourceFingerprint===plan.full.sourceFingerprint&&outstanding.rawSourceFingerprint===plan.full.rawSourceFingerprint);
  const observedByKind={},remainingByKind={};
  for(const k of kinds){const original=plan.remaining.inserted[k],remaining=outstanding.inserted[k];need(Number.isSafeInteger(remaining)&&remaining>=0&&remaining<=original);remainingByKind[k]=remaining;observedByKind[k]=original-remaining;}
  const observed=sum(observedByKind),remaining=sum(remainingByKind);
  need(observed+remaining===plan.deferredInsertCount);
  if(!observed)need(outstanding.beforeFingerprint===plan.stage.afterFingerprint);
  if(!remaining)need(outstanding.beforeFingerprint===plan.full.afterFingerprint);
  return {status:'SYNTHETIC_RESIDUAL_TIEOUT',phase:remaining===0?'FULL_SOURCE_MATCHED':observed===0?'ADMITTED_STAGE_ONLY':'PARTIAL_RESIDUAL_MATCHED',stageFingerprint:expectedStageFingerprint,targetFingerprint:outstanding.beforeFingerprint,fullTargetFingerprint:plan.full.afterFingerprint,observedByKind,remainingByKind,observedResidualCount:observed,remainingResidualCount:remaining,auditVerified:false,residualWriteProvenanceVerified:false,actualImport:false,deferredWritesAuthorized:false,productionAuthorized:false};
 }catch{return hold();}
}
