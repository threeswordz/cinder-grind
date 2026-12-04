import type {SourceScope} from './acc02-three-way-evidence';
export type ReceiptPin={receiptItemId:string;poLineId:string;sourceVersion:string};
export type PriorInvoiceRow=SourceScope & {id:string;invoiceId:string;invoiceVersion:string;state:string;poLineId:string|null;receiptItemId:string|null;amount:string};
export type PriorSnapshot=SourceScope & {snapshotId:string;currentInvoiceId:string;poLineIds:string[];receiptPins:ReceiptPin[];priorRows:PriorInvoiceRow[]};
type ObservedRow={id:string;invoiceId:string;invoiceVersion:string;state:string;poLineId:string;directPoLineId:string|null;receiptItemId:string|null;amount:string};
// Read-only prior linked supplier-invoice evidence. A trusted adapter must resolve the complete canonical population in one authorized snapshot. No approval, liability, tax, credit or consumption policy is applied.
export function priorInvoiceEvidence(s:PriorSnapshot){
 const fail=():never=>{throw Error('ACC02_PRIOR_SOURCE_INVALID')};
 const id=(x:unknown):x is string=>typeof x==='string'&&x.length>0&&x.length<=200&&x.trim()===x;
 const amount=(x:unknown)=>{if(typeof x!=='string'||!/^(0|[1-9][0-9]{0,15})(\.[0-9]{1,2})?$/.test(x))return fail();const [w,f='']=x.split('.');return BigInt(w??fail())*100n+BigInt(f.padEnd(2,'0'))};
 const money=(x:bigint)=>{const a=x.toString().padStart(3,'0');return a.slice(0,-2)+'.'+a.slice(-2)};
 const states=['DRAFT','SUBMITTED','APPROVED','REJECTED'];
 const list=(x:unknown)=>Array.isArray(x)&&x.length<=1000;
 if(!s||!id(s.snapshotId)||!id(s.companyId)||!id(s.projectId)||!id(s.supplierId)||!id(s.currentInvoiceId)||s.currencyCode!=='THB'||!list(s.poLineIds)||!list(s.receiptPins)||!list(s.priorRows))return fail();
 const po=new Set<string>();for(const p of s.poLineIds){if(!id(p)||po.has(p))return fail();po.add(p)}
 const gr=new Map<string,ReceiptPin>();for(const r of s.receiptPins){if(!r||!id(r.receiptItemId)||gr.has(r.receiptItemId)||!po.has(r.poLineId)||!id(r.sourceVersion))return fail();gr.set(r.receiptItemId,r)}
 const rows=new Map<string,ObservedRow>(),invoices=new Map<string,{state:string;version:string}>(),groups=new Map<string,Map<string,{count:number;amount:bigint}>>();
 for(const r of s.priorRows){
  if(!r||!id(r.id)||!id(r.invoiceId)||r.invoiceId===s.currentInvoiceId||!id(r.invoiceVersion)||r.companyId!==s.companyId||r.projectId!==s.projectId||r.supplierId!==s.supplierId||r.currencyCode!==s.currencyCode||!states.includes(r.state)||!(r.poLineId===null||id(r.poLineId))||!(r.receiptItemId===null||id(r.receiptItemId)))return fail();
  const receipt=r.receiptItemId===null?null:gr.get(r.receiptItemId);
  if((r.receiptItemId!==null&&!receipt)||(r.poLineId!==null&&!po.has(r.poLineId))||(!r.poLineId&&!receipt)||(receipt&&r.poLineId!==null&&receipt.poLineId!==r.poLineId))return fail();
  const p=r.poLineId??receipt?.poLineId;
  if(!p)return fail();
  const value=amount(r.amount);
  const row={id:r.id,invoiceId:r.invoiceId,invoiceVersion:r.invoiceVersion,state:r.state,poLineId:p,directPoLineId:r.poLineId,receiptItemId:r.receiptItemId,amount:money(value)};
  if(rows.has(r.id))return fail();rows.set(r.id,row);
  const known=invoices.get(r.invoiceId);if(known&&(known.state!==r.state||known.version!==r.invoiceVersion))return fail();
  invoices.set(r.invoiceId,{state:r.state,version:r.invoiceVersion});
  const group=groups.get(p)??new Map<string,{count:number;amount:bigint}>();const entry=group.get(r.state)??{count:0,amount:0n};entry.count++;entry.amount+=value;group.set(r.state,entry);groups.set(p,group);
 }
 return {snapshotId:s.snapshotId,companyId:s.companyId,projectId:s.projectId,supplierId:s.supplierId,currencyCode:s.currencyCode,currentInvoiceId:s.currentInvoiceId,receiptPins:[...gr.values()].sort((a,b)=>a.receiptItemId<b.receiptItemId?-1:1).map(r=>({receiptItemId:r.receiptItemId,poLineId:r.poLineId,sourceVersion:r.sourceVersion})),rows:[...rows.values()].sort((a,b)=>a.id<b.id?-1:1),poLines:[...po].sort().map(poLineId=>({poLineId,observedByState:states.map(state=>({state,lineCount:groups.get(poLineId)?.get(state)?.count??0,amount:money(groups.get(poLineId)?.get(state)?.amount??0n)}))})),basis:'SUPPLIED_PRIOR_LINKED_ROWS_ONLY',sourceCompletenessVerified:false,invoiceQuantityAvailable:false,consumptionPolicyApplied:false,duplicateLiabilityCleared:false,journalPosted:false};
}
