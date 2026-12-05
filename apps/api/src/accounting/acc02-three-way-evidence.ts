export type SourceScope = {companyId:string;projectId:string;supplierId:string;currencyCode:string};
export type InvoiceLine = {id:string;invoiceId:string;companyId:string;projectId:string;poLineId:string|null;receiptItemId:string|null;amount:string};
export type InvoiceSource = SourceScope & {id:string;sourceVersion:string;state:string;totalAmount:string;lines:InvoiceLine[]};
export type PoSource = SourceScope & {id:string;poId:string;scopeKind:string;sourceVersion:string;materialId:string;uomId:string;quantity:string;unitPrice:string;amount:string};
export type ReceiptSource = SourceScope & {id:string;receiptId:string;poLineId:string;poId:string;sourceVersion:string;materialId:string;uomId:string;quantity:string;posted:boolean;reversed:boolean};
export type ApSnapshot = {snapshotId:string;invoice:InvoiceSource;poLines:PoSource[];receiptItems:ReceiptSource[]};
type PoGroup={p:PoSource;q:bigint;price:bigint;amount:bigint;invoice:bigint;receipts:Map<string,ReceiptSource>};
// Isolated read-only evidence contract, not an AP match approval. Caller supplies authorized, consistent source snapshot; no receipt completeness or prior invoice usage is asserted.
export function apMatch(s:ApSnapshot) {
 const fail=():never=>{throw Error('ACC02_EVIDENCE_INVALID')};
 const id=(x:unknown):x is string=>typeof x==='string'&&x.length>0&&x.length<=200&&x.trim()===x;
 const dec=(x:unknown,n:number,max:number)=>{if(typeof x!=='string'||!new RegExp('^(0|[1-9][0-9]{0,'+(max-1)+'})(\\.[0-9]{1,'+n+'})?$').test(x))return fail();const [w,f='']=x.split('.');return BigInt(w??fail())*10n**BigInt(n)+BigInt(f.padEnd(n,'0'))};
 const fmt=(x:bigint,n:number)=>{const a=(x<0n?-x:x).toString().padStart(n+1,'0');return (x<0n?'-':'')+a.slice(0,-n)+'.'+a.slice(-n)};
 const list=(x:unknown)=>Array.isArray(x)&&x.length<=1000;
 const idx=<T extends {id:string}>(rows:T[])=>{if(!list(rows))return fail();const m=new Map<string,T>();for(const r of rows){if(!r||!id(r.id)||m.has(r.id))return fail();m.set(r.id,r)}return m};
 const h=s?.invoice;
 if(!h||!id(h.id)||!id(h.companyId)||!id(h.projectId)||!id(h.supplierId)||!id(h.sourceVersion)||h.currencyCode!=='THB'||!id(h.state)||!id(s.snapshotId))return fail();
 const scoped=(r:SourceScope)=>r.companyId===h.companyId&&r.projectId===h.projectId&&r.supplierId===h.supplierId&&r.currencyCode===h.currencyCode;
 const po=idx(s.poLines),gr=idx(s.receiptItems),lines=idx(h.lines);
 if(!lines.size)return fail();
 const groups=new Map<string,PoGroup>(), usedP=new Set<string>(),usedR=new Set<string>(), rows=[];
 let sum=0n;
 for(const l of [...lines.values()].sort((a,b)=>a.id<b.id?-1:1)){
  if(l.invoiceId!==h.id||l.companyId!==h.companyId||l.projectId!==h.projectId||!(l.poLineId===null||id(l.poLineId))||!(l.receiptItemId===null||id(l.receiptItemId)))return fail();
  const amt=dec(l.amount,2,16);sum+=amt;
  let p=l.poLineId===null?null:po.get(l.poLineId),r=l.receiptItemId===null?null:gr.get(l.receiptItemId);
  if((l.poLineId!==null&&!p)||(l.receiptItemId!==null&&!r))return fail();
  if(r){if(!scoped(r)||!id(r.poLineId)||!id(r.receiptId)||!id(r.sourceVersion)||!id(r.poId)||!id(r.uomId)||!id(r.materialId)||typeof r.posted!=='boolean'||typeof r.reversed!=='boolean'||(r.reversed&&!r.posted))return fail();
   const rp=po.get(r.poLineId);if(!rp||p&&p.id!==rp.id)return fail();p=rp;usedR.add(r.id);}
  if(p){if(!scoped(p)||p.scopeKind!=='SINGLE_PROJECT'||!id(p.poId)||!id(p.sourceVersion)||!id(p.uomId)||!id(p.materialId))return fail();
   const q=dec(p.quantity,4,14),price=dec(p.unitPrice,4,14),amount=dec(p.amount,8,30);
   if(q<=0n||q*price!==amount)return fail();
   if(r&&(r.poId!==p.poId||r.uomId!==p.uomId||r.materialId!==p.materialId||dec(r.quantity,4,14)<=0n))return fail();
   usedP.add(p.id);const g=groups.get(p.id)||{p,q,price,amount,invoice:0n,receipts:new Map<string,ReceiptSource>()};g.invoice+=amt;
   if(r)g.receipts.set(r.id,r);groups.set(p.id,g);}
  rows.push({invoiceLineId:l.id,poLineId:p?.id??null,receiptItemId:r?.id??null,invoiceAmount:fmt(amt,2),linkEvidence:r?(r.posted&&!r.reversed?'POSTED_RECEIPT_LINK':'RECEIPT_NOT_CURRENTLY_POSTED'):p?'PO_ONLY':'UNLINKED',invoiceQuantity:'NOT_RECORDED'});
 }
 if(usedP.size!==po.size||usedR.size!==gr.size||sum!==dec(h.totalAmount,2,16))return fail();
 const comparisons=[...groups.values()].sort((a,b)=>a.p.id<b.p.id?-1:1).map(g=>{
  let received=0n;const receipts=[...g.receipts.values()].sort((a,b)=>a.id<b.id?-1:1).map(r=>{
   const q=dec(r.quantity,4,14);if(r.posted&&!r.reversed)received+=q;
   return {id:r.id,receiptId:r.receiptId,sourceVersion:r.sourceVersion,quantity:fmt(q,4),posted:r.posted,reversed:r.reversed};
  });
  return {poLineId:g.p.id,poId:g.p.poId,sourceVersion:g.p.sourceVersion,uomId:g.p.uomId,materialId:g.p.materialId,orderedQuantity:fmt(g.q,4),linkedPostedQuantity:fmt(received,4),linkedQuantityMinusOrder:fmt(received-g.q,4),unitPrice:fmt(g.price,4),orderedAmount:fmt(g.amount,8),linkedPostedValueAtPoPrice:fmt(received*g.price,8),invoiceAmount:fmt(g.invoice,2),invoiceMinusLinkedValue:fmt(g.invoice*1000000n-received*g.price,8),receipts};
 });
 return {snapshotId:s.snapshotId,invoiceId:h.id,companyId:h.companyId,projectId:h.projectId,supplierId:h.supplierId,currencyCode:h.currencyCode,invoiceVersion:h.sourceVersion,invoiceState:h.state,invoiceTotal:fmt(sum,2),rows,comparisons,quantityBasis:'LINKED_RECEIPTS_ONLY_NOT_ALL_RECEIPTS',invoiceQuantityAvailable:false,priorInvoiceConsumptionChecked:false,matchApproved:false,liabilityRecognized:false,journalPosted:false};
}
export function assertReplay<S,E>(project:(source:S)=>E, currentSnapshot:S, priorEvidence:unknown){
 const current=project(currentSnapshot);
 if(JSON.stringify(current)!==JSON.stringify(priorEvidence))throw Error('ACC_EXPANSION_EVIDENCE_CHANGED');
 return current;
}
