import { createHash } from 'node:crypto';
import type { LinkedSnapshot } from './acc02-linked-snapshot-evidence';
import { reconcileExactInvoiceCapacity } from './acc02-exact-capacity';

export type SyntheticInvoiceFacts = {
  companyId:string;projectId:string;supplierId:string;invoiceId:string;invoiceVersion:string;
  currencyCode:'THB';basis:'NET_EXCLUSIVE';syntheticOnly:true;
  lines:readonly {invoiceLineId:string;invoiceLineVersion:string;documentSha256:string;documentLineRef:string;
    poLineId:string;poVersion:string;receiptItemId:string;receiptVersion:string;uomId:string;
    quantity:string;unitPrice:string;netAmount:string;tax:string;discount:string;freight:string;otherAdjustment:string}[];
};
type Pin={id:string;updatedAt:string};
const units=(v:unknown,scale:number,whole:number)=>{
  if(typeof v!=='string'||!new RegExp('^(0|[1-9][0-9]{0,'+(whole-1)+'})(\\.[0-9]{1,'+scale+'})?$').test(v))return null;
  const [w,f='']=v.split('.');
  return BigInt(w!)*10n**BigInt(scale)+BigInt(f.padEnd(scale,'0'));
};
const textId=(v:unknown)=>typeof v==='string'&&v.length>0&&v.length<=200&&v.trim()===v;
const flags={syntheticOnly:true,matchApproved:false,capacityReserved:false,liabilityRecognized:false,journalPosted:false,sourceCompletenessVerified:false} as const;
const hold=(reason:string)=>({state:'HOLD' as const,reason,...flags});

/** First Owner-approved exact synthetic slice only. The canonical adapter validates the
 * scoped linked snapshot and current PO approval before calling this function. No
 * independent invoice facts are inferred from the PO, receipt or legacy amount. */
export function evaluateSyntheticExactAp(snapshot:LinkedSnapshot, pins:readonly Pin[], approvedPoIds:readonly string[], facts:SyntheticInvoiceFacts){
  if(process.env.NODE_ENV!=='test')return hold('SYNTHETIC_ACTIVATION_HOLD');
  const {current,priorRows,priorReceiptItems}=snapshot,h=current.invoice;
  if(!facts||facts.syntheticOnly!==true||facts.companyId!==h.companyId||facts.projectId!==h.projectId||facts.supplierId!==h.supplierId||facts.invoiceId!==h.id||facts.invoiceVersion!==h.sourceVersion||facts.currencyCode!=='THB')return hold('STALE_OR_FOREIGN_INVOICE_FACTS');
  if(h.state!=='DRAFT')return hold('INVOICE_STATE_OUTSIDE_SYNTHETIC_SLICE');
  if(facts.basis!=='NET_EXCLUSIVE')return hold('UNSUPPORTED_MONETARY_BASIS');
  if(priorRows.length)return hold('PRIOR_CONSUMPTION_UNKNOWN');
  if(priorReceiptItems.some(r=>r.reversed))return hold('RETURN_OR_REVERSAL_UNSUPPORTED');
  if(!Array.isArray(facts.lines)||facts.lines.length!==h.lines.length||!facts.lines.length||facts.lines.length>1000)return hold('INDEPENDENT_EVIDENCE_MISSING');
  const byId=new Map(facts.lines.map(f=>[f?.invoiceLineId,f]));
  if(byId.size!==facts.lines.length)return hold('DUPLICATE_LINE_EVIDENCE');
  const po=new Map(current.poLines.map(p=>[p.id,p])),gr=new Map(current.receiptItems.map(r=>[r.id,r]));
  const pinMap=new Map(pins.map(p=>[p.id,p.updatedAt])),docs=new Set<string>();
  const quantities:Parameters<typeof reconcileExactInvoiceCapacity>[0][number][]=[];
  const independentPins:string[][]=[];
  for(const line of h.lines){
    const f=byId.get(line.id);
    if(!f||!pinMap.has(line.id)||f.invoiceLineVersion!==pinMap.get(line.id)||!textId(f.documentLineRef)||typeof f.documentSha256!=='string'||!/^[a-f0-9]{64}$/.test(f.documentSha256))return hold('INDEPENDENT_EVIDENCE_MISSING_OR_STALE');
    const documentKey=JSON.stringify([f.documentSha256,f.documentLineRef]);
    if(docs.has(documentKey))return hold('DUPLICATE_DOCUMENT_LINE');docs.add(documentKey);
    if(!line.poLineId||!line.receiptItemId||f.poLineId!==line.poLineId||f.receiptItemId!==line.receiptItemId)return hold('LINK_EVIDENCE_MISMATCH');
    const p=po.get(line.poLineId),r=gr.get(line.receiptItemId);
    if(!p||!r||f.poVersion!==p.sourceVersion||f.receiptVersion!==r.sourceVersion||r.poLineId!==p.id||!approvedPoIds.includes(p.poId)||!r.posted||r.reversed)return hold('SOURCE_NOT_CURRENT_APPROVED_POSTED');
    if(f.uomId!==p.uomId||f.uomId!==r.uomId)return hold('UOM_MISMATCH');
    if([f.tax,f.discount,f.freight,f.otherAdjustment].some(v=>units(v,2,16)!==0n))return hold('UNSUPPORTED_ADJUSTMENT_BASIS');
    const q=units(f.quantity,4,14),price=units(f.unitPrice,4,14),net=units(f.netAmount,2,16),amount=units(line.amount,2,16);
    const pq=units(p.quantity,4,14),pp=units(p.unitPrice,4,14),rq=units(r.quantity,4,14);
    if(q===null||price===null||net===null||amount===null||pq===null||pp===null||rq===null||q<=0n||price<=0n||net<=0n)return hold('INVALID_OR_UNSUPPORTED_DECIMAL');
    if(price!==pp||net!==amount||q*price!==net*1000000n)return hold('EXACT_PRICE_OR_AMOUNT_MISMATCH');
    quantities.push({invoiceLineId:line.id,poLineId:p.id,receiptItemId:r.id,quantity:q,orderedQuantity:pq,receiptQuantity:rq});
    independentPins.push([f.invoiceLineId,f.invoiceLineVersion,f.documentSha256,f.documentLineRef,f.poLineId,f.poVersion,f.receiptItemId,f.receiptVersion,f.uomId,f.quantity,f.unitPrice,f.netAmount,f.tax,f.discount,f.freight,f.otherAdjustment]);
  }
  const quantityReadback=reconcileExactInvoiceCapacity(quantities);
  if(quantityReadback===null)return hold('CUMULATIVE_CAPACITY_EXCEEDED');
  // Synthetic-only observation: pin the exact independently supplied document
  // facts as well as the canonical source versions. No approval/write token.
  const independentFactsSha256=createHash('sha256').update(JSON.stringify(['ACC02_EXACT_SYNTHETIC_FACTS_V1',h.companyId,h.projectId,h.supplierId,h.id,h.sourceVersion,facts.currencyCode,facts.basis,independentPins.sort((a,b)=>a[0]!<b[0]!?-1:a[0]===b[0]?0:1)])).digest('hex');
  return {state:'EXACT_SYNTHETIC_MATCH' as const,invoiceId:h.id,invoiceVersion:h.sourceVersion,lineCount:h.lines.length,independentFactsSha256,quantityReadback,...flags};
}
