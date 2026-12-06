import {apMatch} from './acc02-three-way-evidence';
import {priorInvoiceEvidence} from './acc02-prior-invoice-evidence';

// The authorized adapter must load all rows in one consistent snapshot. This
// composition checks shared source identities; it cannot prove query completeness.
import type {ApSnapshot,ReceiptSource} from './acc02-three-way-evidence';
import type {ReceiptPin,PriorInvoiceRow} from './acc02-prior-invoice-evidence';
export type LinkedSnapshot={current:ApSnapshot;priorSnapshotId:string;priorReceiptItems:ReceiptSource[];priorRows:PriorInvoiceRow[]};
export function linkedSnapshotEvidence({current, priorSnapshotId, priorReceiptItems, priorRows}:LinkedSnapshot) {
 const fail=():never=>{throw Error('ACC02_LINKED_SNAPSHOT_INVALID')};
 const evidence=apMatch(current), h=current.invoice;
 if(priorSnapshotId!==current.snapshotId||!Array.isArray(priorReceiptItems)||priorReceiptItems.length>1000)return fail();
 const po=new Map(current.poLines.map(p=>[p.id,p]));
 const linked=new Map(current.receiptItems.map(r=>[r.id,r]));
 const receiptPins=new Map<string,ReceiptPin>();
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
 // Reconcile the full scoped receipt population already fetched by the canonical
 // adapter, separately from current invoice-linked receipts. Exact arithmetic only.
 const units=(s:string,n:number)=>{const [w,f='']=s.split('.');return BigInt(w??fail())*10n**BigInt(n)+BigInt(f.padEnd(n,'0'))};
 const fmt=(v:bigint,n:number)=>{const digits=(v<0n?-v:v).toString().padStart(n+1,'0');return (v<0n?'-':'')+digits.slice(0,-n)+'.'+digits.slice(-n)};
 const totals=new Map(evidence.comparisons.map(c=>[c.poLineId,{posted:0n,unposted:0n,reversed:0n,unlinkedPosted:0n,postedCount:0,unpostedCount:0,reversedCount:0}]));
 const receiptHeaders=new Map<string,string>();
 for(const r of normalized){
  // One GR header cannot have divergent PO/lifecycle identity across its items.
  const sourcePo=po.get(r.poLineId);if(!sourcePo)return fail();
  const header=JSON.stringify([sourcePo.poId,r.posted,r.reversed]);
  if(receiptHeaders.has(r.receiptId)&&receiptHeaders.get(r.receiptId)!==header)return fail();
  receiptHeaders.set(r.receiptId,header);
  const t=totals.get(r.poLineId);if(!t)return fail();const q=units(r.quantity,4);
  if(r.reversed){t.reversed+=q;t.reversedCount++}
  else if(!r.posted){t.unposted+=q;t.unpostedCount++}
  else {t.posted+=q;t.postedCount++;if(!linked.has(r.receiptItemId))t.unlinkedPosted+=q}
 }
 const receiptReconciliation=evidence.comparisons.map(c=>{
  const t=totals.get(c.poLineId);if(!t)return fail();const price=units(c.unitPrice,4),ordered=units(c.orderedQuantity,4),linkedPosted=units(c.linkedPostedQuantity,4);
  if(t.posted!==linkedPosted+t.unlinkedPosted)return fail();
  return {poLineId:c.poLineId,orderedQuantity:c.orderedQuantity,observedPostedQuantity:fmt(t.posted,4),linkedPostedQuantity:c.linkedPostedQuantity,otherPostedQuantity:fmt(t.unlinkedPosted,4),observedUnpostedQuantity:fmt(t.unposted,4),observedReversedQuantity:fmt(t.reversed,4),observedPostedMinusOrderedQuantity:fmt(t.posted-ordered,4),observedPostedValueAtPoPrice:fmt(t.posted*price,8),postedReceiptItemCount:t.postedCount,unpostedReceiptItemCount:t.unpostedCount,reversedReceiptItemCount:t.reversedCount,basis:'SUPPLIED_SCOPED_RECEIPTS_NOT_CONSUMPTION',availableToInvoiceDetermined:false};
 });
 return {current:evidence,prior,receiptReconciliation,priorReceiptEvidence:normalized.sort((a,b)=>a.receiptItemId<b.receiptItemId?-1:1),sourceCompletenessVerified:false,matchApproved:false,liabilityRecognized:false,journalPosted:false};
}
