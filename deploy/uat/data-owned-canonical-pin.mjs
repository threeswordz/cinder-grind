// Pin a canonical write approval to the exact owned fixture and supported delta.
import {createHash} from 'node:crypto';
const kinds=['company','uom','supplier','employee','material','documentType','customer','status','project','warehouse','wbs','costCode','boq','boqSection','boqItem'];
const admitted=new Set(['customer','supplier','uom','material']);
const SHA=/^[a-f0-9]{64}$/u,UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
export function ownedCanonicalPlanFingerprint({identity,companyCode,expectedCompanyId,receipt,expectedPlanFingerprint}={}){
 if(typeof identity!=='string'||!/^[a-f0-9]{32}$/u.test(identity)||typeof companyCode!=='string'||!/^SYN_[A-Z0-9_]{1,46}$/u.test(companyCode)||typeof expectedCompanyId!=='string'||!UUID.test(expectedCompanyId))return null;
 if(receipt?.status!=='SYNTHETIC_BATCH_PREPARED'||receipt.snapshotMode!=='PERSISTED_DECIMAL_V1'||receipt.actualImport!==false||receipt.productionAuthorized!==false||receipt.writeCount!==0||typeof expectedPlanFingerprint!=='string'||!SHA.test(expectedPlanFingerprint)||receipt.planFingerprint!==expectedPlanFingerprint)return null;
 const pins=['sourceFingerprint','rawSourceFingerprint','beforeFingerprint','afterFingerprint'];
 if(pins.some(k=>typeof receipt[k]!=='string'||!SHA.test(receipt[k])))return null;
 const counts=receipt.inserted;
 if(!counts||Object.keys(counts).length!==kinds.length||kinds.some(k=>!Object.hasOwn(counts,k)||!Number.isSafeInteger(counts[k])||counts[k]<0||(!admitted.has(k)&&counts[k]!==0)))return null;
 return createHash('sha256').update(JSON.stringify(['OWNED_CANONICAL_MASTER_PLAN_V1',identity,companyCode,expectedCompanyId,expectedPlanFingerprint,pins.map(k=>receipt[k]),kinds.map(k=>counts[k])])).digest('hex');
}
export function acceptsOwnedCanonicalPlan(input){
 if(!input||typeof input!=='object')return false;
 const pin=ownedCanonicalPlanFingerprint(input);
 return pin!==null&&typeof input.expectedOwnedPlanFingerprint==='string'&&pin===input.expectedOwnedPlanFingerprint;
}
