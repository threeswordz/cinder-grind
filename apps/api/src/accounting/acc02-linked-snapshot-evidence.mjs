import {apMatch} from './acc02-three-way-evidence.mjs';
import {priorInvoiceEvidence} from './acc02-prior-invoice-evidence.mjs';

// The authorized adapter must load all rows in one consistent snapshot. This
// composition checks shared source identities; it cannot prove query completeness.
export function linkedSnapshotEvidence({current, priorSnapshotId, priorReceiptItems, priorRows}) {
 const fail=()=>{throw Error('ACC02_LINKED_SNAPSHOT_INVALID')};
 const evidence=apMatch(current), h=current.invoice;
 if(priorSnapshotId!==current.snapshotId||!Array.isArray(priorReceiptItems)||priorReceiptItems.length>1000)return fail();
 const po=new Map(current.poLines.map(p=>[p.id,p]));
 const linked=new Map(current.receiptItems.map(r=>[r.id,r]));
 const receiptPins=new Map();
 const normalized=[];
 for(const r of priorReceiptItems){
  const p=po.get(r?.poLineId);
  if(!p||typeof r.id!=='string'||!r.id||receiptPins.has(r.id)||r.companyId!==h.companyId||r.projectId!==h.projectId||r.supplierId!==h.supplierId||r.currencyCode!==h.currencyCode||r.poId!==p.poId||r.uomId!==p.uomId||r.materialId!==p.materialId||typeof r.receiptId!=='string'||!r.receiptId||typeof r.sourceVersion!=='string'||!r.sourceVersion||typeof r.posted!=='boolean'||typeof r.reversed!=='boolean'||(r.reversed&&!r.posted)||typeof r.quantity!=='string'||!/^(0|[1-9][0-9]{0,13})(\.[0-9]{1,4})?$/.test(r.quantity))return fail();
  const [w,f='']=r.quantity.split('.'); const q=w+'.'+f.padEnd(4,'0');
  if(q==='0.0000')return fail();
  const prior=linked.get(r.id);
  if(prior){
   const [pw,pf='']=prior.quantity.split('.');
   if(prior.receiptId!==r.receiptId||prior.poLineId!==r.poLineId||prior.sourceVersion!==r.sourceVersion||prior.posted!==r.posted||prior.reversed!==r.reversed||pw+'.'+pf.padEnd(4,'0')!==q)return fail();
  }
  receiptPins.set(r.id,{receiptItemId:r.id,poLineId:r.poLineId,sourceVersion:r.sourceVersion});
  normalized.push({receiptItemId:r.id,receiptId:r.receiptId,poLineId:r.poLineId,sourceVersion:r.sourceVersion,quantity:q,posted:r.posted,reversed:r.reversed});
 }
 for(const id of linked.keys())if(!receiptPins.has(id))return fail();
 const prior=priorInvoiceEvidence({snapshotId:priorSnapshotId,companyId:h.companyId,projectId:h.projectId,supplierId:h.supplierId,currencyCode:h.currencyCode,currentInvoiceId:h.id,poLineIds:[...po.keys()],receiptPins:[...receiptPins.values()],priorRows});
 return {current:evidence,prior,priorReceiptEvidence:normalized.sort((a,b)=>a.receiptItemId<b.receiptItemId?-1:1),sourceCompletenessVerified:false,matchApproved:false,liabilityRecognized:false,journalPosted:false};
}
