// Disposable-only batch transaction contract. No live ERP writer or credentials.
import {rehearsePersistedMasterBatch} from './data-master-intake.mjs';
export const prepareSyntheticMasterTransaction=({companyCode,source,target})=>rehearsePersistedMasterBatch({companyCode,source,target});
const keys={company:['companyCode'],status:['companyCode','entityType','statusCode'],uom:['companyCode','uomCode'],customer:['companyCode','customerCode'],supplier:['companyCode','supplierCode'],employee:['companyCode','employeeCode'],documentType:['companyCode','documentTypeCode'],costCode:['companyCode','costCode'],material:['companyCode','materialCode'],project:['companyCode','projectCode'],warehouse:['companyCode','warehouseCode'],wbs:['companyCode','projectCode','wbsCode'],boq:['companyCode','projectCode'],boqSection:['companyCode','projectCode','sectionCode'],boqItem:['companyCode','projectCode','itemCode']};
const token=(kind,row)=>JSON.stringify(keys[kind].map(k=>row[k]));
const require=(ok,code)=>{if(!ok)throw Error(code);};
const hold=()=>({status:'HOLD',code:'SYNTHETIC_TRANSACTION_HOLD',actualImport:false,productionAuthorized:false});
// Call only with snapshots validated by the canonical mapped planner.
export function orderedSyntheticAdds(before,after){
 const actions=[];
 for(const kind of Object.keys(keys)){
  const old=new Set(before[kind].map(r=>token(kind,r)));
  const added=after[kind].filter(r=>!old.has(token(kind,r)));
  require(!['company','status'].includes(kind)||!added.length,'LOOKUP_WRITE');
  if(kind!=='wbs'){for(const row of added)actions.push({kind,row});continue;}
  // Kahn traversal: parents already in target or earlier in this batch.
  const pending=new Map(added.map(r=>[token(kind,r),r])),children=new Map(),ready=[];
  for(const [key,row] of pending){
   const parent=row.parentWbsCode===null?null:token(kind,{...row,wbsCode:row.parentWbsCode});
   if(parent===null||old.has(parent))ready.push(key);
   else{require(pending.has(parent),'WBS_PARENT_MISSING');const list=children.get(parent)??[];list.push(key);children.set(parent,list);}
  }
  for(let i=0;i<ready.length;i++){const key=ready[i];actions.push({kind,row:pending.get(key)});for(const child of children.get(key)??[])ready.push(child);}
  require(ready.length===pending.size,'WBS_CYCLE');
 }
 return actions;
}
/** Test adapter contract: one owned transaction, identity proof, scoped snapshot,
 * canonical transaction-bound create, and same-transaction readback. The adapter
 * MUST roll back on callback rejection. No nested-service transactions allowed.
 * No production adapter is supplied. Never accept arbitrary runtime credentials.
 */
export async function executeSyntheticMasterTransaction(input,adapter){
 try{
  const args=structuredClone(input);
  const {identity,companyCode,source,receipt,expectedPlanFingerprint}=args;
  require(typeof identity==='string'&&/^[a-f0-9]{32}$/u.test(identity),'IDENTITY');
  require(typeof companyCode==='string'&&/^SYN_[A-Z0-9_]{1,46}$/u.test(companyCode),'SCOPE');
  require(typeof expectedPlanFingerprint==='string'&&/^[a-f0-9]{64}$/u.test(expectedPlanFingerprint),'PIN');
  return await adapter.transaction(async tx=>{
   const proof=await tx.proveFixture();
   require(proof?.identity===identity&&proof.companyCode===companyCode&&proof.disposable===true,'FIXTURE');
   const before=await tx.snapshot(companyCode);
   const pinned={companyCode,source,receipt,expectedPlanFingerprint};
   const rehearsal=rehearsePersistedMasterBatch({...pinned,target:before});
   require(['SYNTHETIC_BATCH_REHEARSED','SYNTHETIC_BATCH_REPLAY_NOOP'].includes(rehearsal.status),'BEFORE');
   const actions=orderedSyntheticAdds(before,rehearsal.snapshot);
   require(actions.length===rehearsal.simulatedInsertCount,'COUNT');
   for(const {kind,row} of actions){
    // Adapter must use the same transaction and canonical write primitive.
    const result=await tx.create(kind,structuredClone(row),companyCode);
    require(result?.created===true,'CREATE');
   }
   const after=await tx.snapshot(companyCode);
   const reconciled=rehearsePersistedMasterBatch({...pinned,target:after});
   require(reconciled.status==='SYNTHETIC_BATCH_REPLAY_NOOP'&&reconciled.afterFingerprint===receipt.afterFingerprint,'AFTER');
   return {status:actions.length?'SYNTHETIC_TRANSACTION_RECONCILED':'SYNTHETIC_TRANSACTION_REPLAY_NOOP',simulatedInsertCount:actions.length,afterFingerprint:reconciled.afterFingerprint,planFingerprint:expectedPlanFingerprint,actualImport:false,productionAuthorized:false};
  });
 }catch{return hold();}
}
