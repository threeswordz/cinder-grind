// Reconcile only already sealed, protected ACC-D01 invoice journal receipts.
// No inference of statutory amounts or close authority.
import {createHash} from 'node:crypto';
import {postingUuid,postingDate} from './operational-gl-policy';
import {satangText} from './ledger-contract';
export const INVOICE_POSTING_SOURCE='OPERATIONAL_INVOICE_ACCRUAL';
const hold=():never=>{throw Error('OPERATIONAL_CLOSE_REVIEW_HOLD');};
const hex=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const label=(v:unknown):v is string=>typeof v==='string'&&v.length>0&&v.length<=200&&v.trim()===v;
const exact=(v:unknown,keys:readonly string[]):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
type Line=Readonly<{id:string;companyId:string;journalId:string;lineNo:number;accountId:string;projectId:string|null;side:string;amountSatang:bigint}>;
type Journal=Readonly<{id:string;companyId:string;periodId:string;ruleRevisionId:string;sourceType:string;sourceEventKey:string;actorUserId:string;postingDate:Date;currencyCode:string;sealedAt:Date|null;draftRevisionId:string|null;reversesJournalId:string|null;lines:readonly Line[]}>;
type Audit=Readonly<{id:string;companyId:string;entityType:string;entityId:string;action:string;actorUserId:string;newValues:unknown;occurredAt:Date}>;
type Rule=Readonly<{id:string;companyId:string;sourceType:string;evidenceReference:string;syntheticMapping:unknown}>;
type Scope=Readonly<{companyId:string;periodId:string;from:string;through:string}>;
const receiptKeys=['sourceEventKey','invoiceId','kind','projectId','ruleRevisionId','ruleDigest','sourcePin','periodId','postingDate','amountSatang','taxPolicyReference','accountingEvidenceReference','taxDisposition','validatedByUserId'];
export type InvoiceCloseMember=Readonly<{journalId:string;periodId:string;projectId:string;invoiceId:string;kind:'AP'|'AR';amount:string;evidencePin:string}>;
export function reconcileInvoiceClose(scope:Scope,journals:readonly Journal[],audits:readonly Audit[],rules:readonly Rule[]):InvoiceCloseMember[]{
 if(!postingUuid(scope.companyId)||!postingUuid(scope.periodId)||!postingDate(scope.from)||!postingDate(scope.through)||scope.from>scope.through||
 journals.length>1000||audits.length>1000||rules.length>1000||new Set(journals.map(j=>j.id)).size!==journals.length||audits.length!==journals.length||
 new Set(audits.map(a=>a.id)).size!==audits.length||new Set(rules.map(r=>r.id)).size!==rules.length||
 new Set(journals.map(j=>j.ruleRevisionId)).size!==rules.length)return hold();
 const events=new Set<string>();
 return [...journals].sort((a,b)=>a.id.localeCompare(b.id)).map(j=>{
  const a=audits.filter(x=>x.entityId===j.id),r=rules.find(x=>x.id===j.ruleRevisionId),receipt=a[0]?.newValues;
  if(!postingUuid(j.id)||j.companyId!==scope.companyId||j.periodId!==scope.periodId||j.currencyCode!=='THB'||j.sourceType!==INVOICE_POSTING_SOURCE||
   j.sealedAt===null||j.draftRevisionId!==null||j.reversesJournalId!==null||!postingUuid(j.actorUserId)||!postingUuid(j.ruleRevisionId)||events.has(j.sourceEventKey)||
   !r||r.companyId!==scope.companyId||r.sourceType!==INVOICE_POSTING_SOURCE||r.syntheticMapping!==null||a.length!==1||!a[0]||
   !postingUuid(a[0].id)||a[0].companyId!==scope.companyId||a[0].entityType!=='GL_OPERATIONAL_INVOICE'||a[0].action!=='VALIDATE_AND_POST'||a[0].actorUserId!==j.actorUserId||
   !exact(receipt,receiptKeys)||!postingUuid(receipt.invoiceId)||!postingUuid(receipt.projectId)||!(receipt.kind==='AP'||receipt.kind==='AR')||
   receipt.ruleRevisionId!==j.ruleRevisionId||receipt.periodId!==j.periodId||receipt.validatedByUserId!==j.actorUserId||!hex(receipt.ruleDigest)||!hex(receipt.sourcePin)||
   r.evidenceReference!=='ACC_D01_INVOICE_RULE_V1:'+receipt.ruleDigest||receipt.sourceEventKey!==j.sourceEventKey||j.sourceEventKey!=='OPERATIONAL_INVOICE:'+receipt.kind+':'+receipt.invoiceId||
   receipt.taxDisposition!=='GROSS_ONLY_NO_SEPARATE_TAX_LINES'||!label(receipt.taxPolicyReference)||!label(receipt.accountingEvidenceReference)||
   receipt.postingDate!==j.postingDate.toISOString().slice(0,10)||!postingDate(receipt.postingDate)||receipt.postingDate<scope.from||receipt.postingDate>scope.through||
   typeof receipt.amountSatang!=='string'||! /^[1-9][0-9]{0,17}$/.test(receipt.amountSatang))return hold();
  const amount=BigInt(receipt.amountSatang),lines=j.lines;
  if(lines.length!==2||lines[0]?.accountId===lines[1]?.accountId||lines.some((l,i)=>l.companyId!==scope.companyId||l.journalId!==j.id||l.projectId!==receipt.projectId||
   l.lineNo!==i+1||l.side!==(i?'CREDIT':'DEBIT')||!postingUuid(l.accountId)||l.amountSatang!==amount))return hold();
  events.add(j.sourceEventKey);
  const evidencePin=createHash('sha256').update(JSON.stringify(['ACC_D01_CLOSE_RECEIPT_V1',j.id,j.sealedAt.toISOString(),a[0].id,a[0].occurredAt.toISOString(),receipt,
   lines.map(l=>[l.id,l.accountId,l.projectId,l.side,l.amountSatang.toString()])])).digest('hex');
  return {journalId:j.id,periodId:j.periodId,projectId:receipt.projectId,invoiceId:receipt.invoiceId,kind:receipt.kind,amount:satangText(amount),evidencePin};
 });
}
