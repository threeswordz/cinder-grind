// ACC-D01 invoice rules are independent from approved-payment rules. An
// accounting mapping review is not a tax validation or posting authorization.
import {postingUuid,postingDate} from './operational-gl-policy';
export const INVOICE_RULE_PREPARE='accounting.operational.invoice.rule.prepare';
export const INVOICE_RULE_REVIEW='accounting.operational.invoice.rule.review';
export const INVOICE_VALIDATE='accounting.operational.invoice.validate';
export const INVOICE_GROSS_DISPOSITION='GROSS_ONLY_NO_SEPARATE_TAX_LINES' as const;
export const INVOICE_RULE_APPROVE='accounting.operational.invoice.rule.approve';
export type VatAllocationRule=Readonly<{treatment:'VAT_INPUT'|'VAT_OUTPUT';accountId:string}>;
export type InvoiceRuleProposal=Readonly<{
 revisionId:string;kind:'AP'|'AR';ruleCode:string;version:number;effectiveFrom:string;effectiveThrough:string;
 dateBasis:'INVOICE_DATE'|'APPROVAL_DATE'|'ISSUANCE_DATE';eventTimezone:string|null;debitAccountId:string;creditAccountId:string;taxPolicyReference:string;vatAllocation?:VatAllocationRule
}>;
export type InvoiceRuleReview=InvoiceRuleProposal&Readonly<{
 companyId:string;projectId:string;proposalPin:string;preparedByUserId:string;approvedByUserId:string|null;
 approvalReference:string|null;policyDigest:string|null;state:'PREPARED'|'APPROVED'
}>;
export type InvoiceRuleSelection=Readonly<{companyId:string;projectId:string;invoiceId:string;kind:'AP'|'AR';revisionId:string}>;
const hold=():never=>{throw Error('OPERATIONAL_INVOICE_RULE_HOLD');};
const keys=['revisionId','kind','ruleCode','version','effectiveFrom','effectiveThrough','dateBasis','eventTimezone','debitAccountId','creditAccountId','taxPolicyReference'] as const;
const extra=['companyId','projectId','proposalPin','preparedByUserId','approvedByUserId','approvalReference','policyDigest','state'] as const;
const shape=(v:unknown,fields:readonly string[])=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===fields.length&&fields.every(k=>Object.hasOwn(v,k)&&Object.hasOwn(Object.getOwnPropertyDescriptor(v,k)!,'value'));
const label=(v:unknown,max:number):v is string=>typeof v==='string'&&v.length>0&&v.length<=max&&v.trim()===v;
const sha=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
function zone(v:unknown):v is string{
 if(!label(v,100))return false;
 try{new Intl.DateTimeFormat('en-CA',{timeZone:v});return true;}catch{return false;}
}
export function pinInvoiceRuleProposal(raw:InvoiceRuleProposal):InvoiceRuleProposal{
 const hasVat=!!raw&&Object.hasOwn(raw,'vatAllocation');
 if(!shape(raw,hasVat?[...keys,'vatAllocation']:keys)||!['AP','AR'].includes(raw.kind)||![raw.revisionId,raw.debitAccountId,raw.creditAccountId].every(postingUuid)||
  raw.debitAccountId===raw.creditAccountId||!label(raw.ruleCode,50)||!Number.isSafeInteger(raw.version)||raw.version<1||raw.version>2147483647||
  !postingDate(raw.effectiveFrom)||!postingDate(raw.effectiveThrough)||raw.effectiveFrom>raw.effectiveThrough||!label(raw.taxPolicyReference,200)||
  !(raw.kind==='AP'&&raw.dateBasis==='INVOICE_DATE'&&raw.eventTimezone===null||
    raw.kind==='AP'&&raw.dateBasis==='APPROVAL_DATE'&&zone(raw.eventTimezone)||
    raw.kind==='AR'&&raw.dateBasis==='ISSUANCE_DATE'&&zone(raw.eventTimezone)))return hold();
 if(hasVat){const v=raw.vatAllocation;if(!v||!shape(v,['treatment','accountId'])||v.treatment!==(raw.kind==='AP'?'VAT_INPUT':'VAT_OUTPUT')||!postingUuid(v.accountId)||[raw.debitAccountId,raw.creditAccountId].includes(v.accountId))return hold();
  return Object.freeze({...raw,vatAllocation:Object.freeze({...v})});}
 return Object.freeze({...raw});
}
export function pinInvoiceRuleReview(raw:InvoiceRuleReview,companyId:string,projectId:string,revisionId:string):InvoiceRuleReview{
 const hasVat=!!raw&&Object.hasOwn(raw,'vatAllocation');
 if(!shape(raw,[...keys,...extra,...(hasVat?['vatAllocation']:[])])||raw.companyId!==companyId||raw.projectId!==projectId||raw.revisionId!==revisionId||
  ![companyId,projectId,revisionId,raw.preparedByUserId].every(postingUuid)||!sha(raw.proposalPin))return hold();
 const proposal=Object.fromEntries([...keys,...(hasVat?['vatAllocation'] as const:[])].map(key=>[key,raw[key]])) as unknown as InvoiceRuleProposal;
 const checked=pinInvoiceRuleProposal(proposal);
 if(raw.state==='PREPARED'){
  if(raw.approvedByUserId!==null||raw.approvalReference!==null||raw.policyDigest!==null)return hold();
 }else if(raw.state==='APPROVED'){
  if(!postingUuid(raw.approvedByUserId)||raw.approvedByUserId===raw.preparedByUserId||!label(raw.approvalReference,200)||!sha(raw.policyDigest))return hold();
 }else return hold();
 return Object.freeze({...raw,...(checked.vatAllocation?{vatAllocation:checked.vatAllocation}:{})});
}
export function pinInvoiceRuleSelection(raw:InvoiceRuleSelection):InvoiceRuleSelection{
 if(!shape(raw,['companyId','projectId','invoiceId','kind','revisionId'])||![raw.companyId,raw.projectId,raw.invoiceId,raw.revisionId].every(postingUuid)||!['AP','AR'].includes(raw.kind))return hold();
 return Object.freeze({...raw});
}
/** Derive recognition date only from the independently approved date policy
 * and canonical source event. Never substitute today's or request date. */
export function invoiceRuleDate(rule:InvoiceRuleReview,source:{kind:'AP'|'AR';invoiceDate:string;authorization:{type:string;observedAt:string}}){
 const r=pinInvoiceRuleReview(rule,rule.companyId,rule.projectId,rule.revisionId);
 if(r.state!=='APPROVED'||r.kind!==source.kind||!postingDate(source.invoiceDate)||
  source.authorization.type!==(r.kind==='AP'?'AP_APPROVAL':'AR_CONFIRMED_ISSUANCE'))return hold();
 let date=source.invoiceDate;
 if(r.dateBasis!=='INVOICE_DATE'){
  const observed=new Date(source.authorization.observedAt);
  if(!Number.isFinite(observed.getTime())||observed.toISOString()!==source.authorization.observedAt||!r.eventTimezone)return hold();
  const parts=new Intl.DateTimeFormat('en-CA',{timeZone:r.eventTimezone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(observed);
  date=['year','month','day'].map(key=>parts.find(part=>part.type===key)?.value).join('-');
 }
 if(!postingDate(date)||date<r.effectiveFrom||date>r.effectiveThrough)return hold();
 return date;
}

export type InvoiceValidationCommand=Readonly<{selection:InvoiceRuleSelection;expectedSourcePin:string;accountingEvidenceReference:string;taxDisposition:typeof INVOICE_GROSS_DISPOSITION}>;
export function pinInvoiceValidationCommand(raw:InvoiceValidationCommand):InvoiceValidationCommand{
 if(!shape(raw,['selection','expectedSourcePin','accountingEvidenceReference','taxDisposition'])||!sha(raw.expectedSourcePin)||
   !label(raw.accountingEvidenceReference,200)||raw.taxDisposition!==INVOICE_GROSS_DISPOSITION)return hold();
 return Object.freeze({...raw,selection:pinInvoiceRuleSelection(raw.selection)});
}
