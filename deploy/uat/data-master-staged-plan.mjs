// DATA01/02: explicitly staged synthetic intake; unsupported rows stay deferred.
import {createHash} from 'node:crypto';
import {rehearsePersistedMasterBatch as batch} from './data-master-intake.mjs';
import {orderedSyntheticAdds} from './data-master-transaction.mjs';
import {masterSourceFingerprint} from './data-master-reconciliation-pin.mjs';
import {ownedCanonicalPlanFingerprint} from './data-owned-canonical-pin.mjs';
const kinds=['company','uom','supplier','employee','material','documentType','customer','status','project','warehouse','wbs','costCode','boq','boqSection','boqItem'];
const admitted=new Set(['uom','customer','supplier','material']);
const SHA=/^[a-f0-9]{64}$/u;
const need=v=>{if(!v)throw Error('SYNTHETIC_STAGE_HOLD');};
const hold=()=>({status:'HOLD',code:'SYNTHETIC_STAGE_HOLD',actualImport:false,productionAuthorized:false});
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const sum=counts=>kinds.reduce((n,k)=>n+counts[k],0);
const ready=r=>r?.status==='SYNTHETIC_BATCH_PREPARED'&&r.snapshotMode==='PERSISTED_DECIMAL_V1'&&r.actualImport===false&&r.productionAuthorized===false&&r.writeCount===0;
function stageSource(source){
 // Full canonical CSV validation precedes splitting. Its parser rejects
 // embedded newlines in headers/fields; this preserves the exact header bytes.
 return Object.fromEntries(kinds.map(k=>{const csv=source[k],end=csv.indexOf('\n');return [k,admitted.has(k)||end<0?csv:csv.slice(0,end+1)];}));
}
const pins=r=>[r.planFingerprint,r.rawSourceFingerprint,r.sourceFingerprint,r.beforeFingerprint,r.afterFingerprint,kinds.map(k=>r.inserted[k])];
function seal(scope,full,stage,remaining,owned){
 need([full,stage,remaining].every(ready)&&typeof owned==='string'&&SHA.test(owned));
 need(full.beforeFingerprint===stage.beforeFingerprint&&stage.afterFingerprint===remaining.beforeFingerprint&&full.afterFingerprint===remaining.afterFingerprint&&full.rawSourceFingerprint===remaining.rawSourceFingerprint&&full.sourceFingerprint===remaining.sourceFingerprint);
 need(kinds.every(k=>Number.isSafeInteger(full.inserted[k])&&full.inserted[k]>=0&&stage.inserted[k]===(admitted.has(k)?full.inserted[k]:0)&&remaining.inserted[k]===full.inserted[k]-stage.inserted[k]));
 need(sum(stage.inserted)>0);
 return hash(['SYNTHETIC_MASTER_STAGE_V1',scope.identity,scope.companyCode,scope.expectedCompanyId,pins(full),pins(stage),pins(remaining),owned]);
}
export function prepareStagedMasterImport({identity,companyCode,expectedCompanyId,source,target}={}){
 try{
  const scope={identity,companyCode,expectedCompanyId},full=batch({companyCode,source,target});need(ready(full));
  const selected=stageSource(source),stage=batch({companyCode,source:selected,target});need(ready(stage));
  const owned=ownedCanonicalPlanFingerprint({...scope,receipt:stage,expectedPlanFingerprint:stage.planFingerprint});need(owned);
  const simulated=batch({companyCode,source:selected,target,receipt:stage,expectedPlanFingerprint:stage.planFingerprint});need(simulated.status==='SYNTHETIC_BATCH_REHEARSED');
  const actions=orderedSyntheticAdds(target,simulated.snapshot);need(actions.length===sum(stage.inserted)&&actions.every(a=>admitted.has(a.kind)&&a.row.isActive===true));
  const remaining=batch({companyCode,source,target:simulated.snapshot}),stageFingerprint=seal(scope,full,stage,remaining,owned);
  return {status:'SYNTHETIC_STAGED_PLAN_PREPARED',stageFingerprint,full,stage,remaining,ownedStagePlanFingerprint:owned,admittedInsertCount:sum(stage.inserted),deferredInsertCount:sum(remaining.inserted),actualImport:false,productionAuthorized:false};
 }catch{return hold();}
}
function pinned(scope,source,plan,expected){
 need(typeof expected==='string'&&SHA.test(expected)&&plan?.status==='SYNTHETIC_STAGED_PLAN_PREPARED'&&plan.actualImport===false&&plan.productionAuthorized===false);
 const {full,stage,remaining,ownedStagePlanFingerprint:owned}=plan;need(masterSourceFingerprint(scope.companyCode,source)===full.rawSourceFingerprint);
 const selected=stageSource(source);need(masterSourceFingerprint(scope.companyCode,selected)===stage.rawSourceFingerprint);
 need(ownedCanonicalPlanFingerprint({...scope,receipt:stage,expectedPlanFingerprint:stage.planFingerprint})===owned);
 need(seal(scope,full,stage,remaining,owned)===expected&&plan.stageFingerprint===expected&&plan.admittedInsertCount===sum(stage.inserted)&&plan.deferredInsertCount===sum(remaining.inserted));
 return selected;
}
// Exact post-stage snapshot reconciliation only: never certifies audit or
// permits any deferred writes. The independent audited adapter handles audit.
export function verifyStagedMasterPostImport({identity,companyCode,expectedCompanyId,source,target,plan,expectedStageFingerprint}={}){
 try{
  const selected=pinned({identity,companyCode,expectedCompanyId},source,plan,expectedStageFingerprint),stage=plan.stage;
  const replay=batch({companyCode,source:selected,target,receipt:stage,expectedPlanFingerprint:stage.planFingerprint});need(replay.status==='SYNTHETIC_BATCH_REPLAY_NOOP'&&replay.simulatedInsertCount===0&&replay.afterFingerprint===stage.afterFingerprint);
  const residual=batch({companyCode,source,target});need(ready(residual)&&JSON.stringify(pins(residual))===JSON.stringify(pins(plan.remaining)));
  return {status:'SYNTHETIC_STAGE_DATA_RECONCILED',stageFingerprint:expectedStageFingerprint,afterFingerprint:stage.afterFingerprint,deferredInsertCount:sum(residual.inserted),deferredByKind:residual.inserted,auditVerified:false,actualImport:false,productionAuthorized:false};
 }catch{return hold();}
}
// Internal request, never log or publish its CSV. Fresh or exact post-stage
// target only; the canonical service and journal still enforce their own pins.
export function buildStagedMasterWriteRequest({identity,companyCode,expectedCompanyId,source,target,plan,expectedStageFingerprint}={}){
 try{
  const scope={identity,companyCode,expectedCompanyId},selected=pinned(scope,source,plan,expectedStageFingerprint);
  const fresh=prepareStagedMasterImport({...scope,source,target});
  const replay=verifyStagedMasterPostImport({...scope,source,target,plan,expectedStageFingerprint});
  need(fresh.stageFingerprint===expectedStageFingerprint||replay.status==='SYNTHETIC_STAGE_DATA_RECONCILED');
  return {...scope,source:selected,receipt:structuredClone(plan.stage),expectedPlanFingerprint:plan.stage.planFingerprint,expectedOwnedPlanFingerprint:plan.ownedStagePlanFingerprint};
 }catch{return null;}
}
