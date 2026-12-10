// Independently rederive every persisted synthetic receipt from caller-pinned
// source envelopes. Never accept candidate counts or totals from a receipt alone.
import {reviewSyntheticCorrection} from './bank-correction-review.mjs';
import {reviewMappedBankCorrection} from './bank-mapped-correction-review.mjs';
import {projectDispositionChains,dispositionIdentity} from './bank-disposition-chain.mjs';
import {createHash} from 'node:crypto';
const fail=()=>{throw Error('BANK_DISPOSITION_READBACK_INVALID');};
const shape=(v,keys)=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const key=/^[A-Za-z0-9_-]{1,120}$/;
const stable=v=>Array.isArray(v)?v.map(stable):v!==null&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,stable(v[k])])):v;
const equal=(a,b)=>JSON.stringify(stable(a))===JSON.stringify(stable(b));
export function verifyDispositionReadback(inputs,stored){return verifyReadback(inputs,stored,'normalized');}
export function verifyMappedDispositionReadback(inputs,stored){return verifyReadback(inputs,stored,'mapped');}
function verifyReadback(inputs,stored,mode){
 if(!Array.isArray(inputs)||!Array.isArray(stored)||inputs.length!==stored.length||inputs.length>1000)return fail();
 const expected=new Map();
 for(const item of inputs){
  if(!shape(item,['operationId','input'])||typeof item.operationId!=='string'||!key.test(item.operationId)||expected.has(item.operationId))return fail();
  const r=(mode==='mapped'?reviewMappedBankCorrection:reviewSyntheticCorrection)(item.input);
  let identity;try{identity=dispositionIdentity(r,mode);}catch{return fail();}
  expected.set(item.operationId,{operationId:item.operationId,beforePin:identity.beforePin,afterPin:identity.afterPin,evidence:r});
 }
 const canonical=[];
 for(const row of stored){
  if(!shape(row,['operationId','beforePin','afterPin','evidence']))return fail();
  const wanted=expected.get(row.operationId);
  if(!wanted||!equal(wanted,row))return fail();
  expected.delete(row.operationId);canonical.push(wanted);
 }
 if(expected.size)return fail();
 const graph=projectDispositionChains(canonical,mode);
 const byId=new Map(canonical.map(r=>[r.operationId,r.evidence]));
 // Only final tip residuals; intermediate observations are never added together.
 const chains=graph.chains.map(c=>{
  const tip=dispositionIdentity(byId.get(c.steps.at(-1).operationId),mode).correction;
  return {rootPin:c.rootPin,tipPin:c.tipPin,stepCount:c.steps.length,remainingBankCount:tip.remainingExceptions.bank.length,remainingPaymentCount:tip.remainingExceptions.payments.length,remainingTotals:tip.remainingTotals};
 });
 const receiptFingerprint=createHash('sha256').update(JSON.stringify(stable(canonical.sort((a,b)=>a.operationId<b.operationId?-1:a.operationId>b.operationId?1:0)))).digest('hex');
 return {status:mode==='mapped'?'SYNTHETIC_MAPPED_DISPOSITION_READBACK_VERIFIED':'SYNTHETIC_DISPOSITION_READBACK_VERIFIED',receiptCount:graph.receiptCount,receiptFingerprint,chains,actualReconciliation:false,postingAuthorized:false,closeAuthorized:false,productionAuthorized:false,writeCount:0};
}
