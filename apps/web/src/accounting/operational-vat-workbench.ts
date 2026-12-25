import {invoiceCapabilities,pinInvoiceChoice,validateInvoicePreview,pinInvoiceValidation,validateInvoiceReceipt,GROSS_ONLY,type InvoiceChoice,type InvoiceScope} from './operational-invoice-workbench';
const hold=():never=>{throw Error('OPERATIONAL_VAT_WORKBENCH_HOLD');};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const hash=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const label=(v:unknown,max=200):v is string=>typeof v==='string'&&v.length>0&&v.length<=max&&v.trim()===v&&!/[\u0000-\u001f]/.test(v);
const day=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const exact=(v:unknown,k:readonly string[]):v is Record<string,unknown>=>record(v)&&Object.keys(v).length===k.length&&k.every(x=>Object.hasOwn(v,x));
const minor=(v:unknown)=>{if(typeof v!=='string'||!/^(0|[1-9]\d{0,15})\.\d{2}$/.test(v))return hold();return BigInt(v.replace('.',''));};
const same=(a:unknown,b:unknown):boolean=>record(a)&&record(b)?Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(k=>Object.hasOwn(b,k)&&same(a[k],b[k])):a===b;
const zone=(v:unknown):v is string=>{if(!label(v,100))return false;try{new Intl.DateTimeFormat('en',{timeZone:v});return true;}catch{return false;}};
export const VAT_DISPOSITION='DECLARED_VAT_SEPARATE_LINES' as const;
export type VatEvidence=Readonly<{documentReference:string;documentDate:string;base:string;tax:string}>;
export type VatRuleInput=Readonly<{revisionId:string;kind:'AP'|'AR';ruleCode:string;version:string;effectiveFrom:string;effectiveThrough:string;dateBasis:'INVOICE_DATE'|'APPROVAL_DATE'|'ISSUANCE_DATE';eventTimezone:string;debitAccountId:string;creditAccountId:string;taxAccountId:string;taxPolicyReference:string}>;
export function vatCapabilities(p:readonly string[],kind:InvoiceChoice['kind']){
 const c=invoiceCapabilities(p,kind),tax=p.includes('accounting.operational.tax.review'),review=p.includes('accounting.operational.invoice.rule.review');
 return {preview:c.tax,post:c.tax&&c.validate,prepare:tax&&p.includes('accounting.operational.invoice.rule.prepare'),review:tax&&review,approve:tax&&review&&p.includes('accounting.operational.invoice.rule.approve')};
}
export function pinVatRule(i:VatRuleInput){
 if(!['AP','AR'].includes(i.kind)||![i.revisionId,i.debitAccountId,i.creditAccountId,i.taxAccountId].every(uuid)||new Set([i.debitAccountId,i.creditAccountId,i.taxAccountId]).size!==3||
 !label(i.ruleCode,50)||!label(i.taxPolicyReference)||!day(i.effectiveFrom)||!day(i.effectiveThrough)||i.effectiveFrom>i.effectiveThrough||!/^[1-9]\d{0,9}$/.test(i.version)||Number(i.version)>2147483647||
 !(i.kind==='AP'&&i.dateBasis==='INVOICE_DATE'&&i.eventTimezone===''||i.kind==='AP'&&i.dateBasis==='APPROVAL_DATE'&&zone(i.eventTimezone)||i.kind==='AR'&&i.dateBasis==='ISSUANCE_DATE'&&zone(i.eventTimezone)))return hold();
 return Object.freeze({revisionId:i.revisionId,kind:i.kind,ruleCode:i.ruleCode,version:Number(i.version),effectiveFrom:i.effectiveFrom,effectiveThrough:i.effectiveThrough,dateBasis:i.dateBasis,eventTimezone:i.eventTimezone||null,debitAccountId:i.debitAccountId,creditAccountId:i.creditAccountId,taxPolicyReference:i.taxPolicyReference,vatAllocation:Object.freeze({treatment:i.kind==='AP'?'VAT_INPUT' as const:'VAT_OUTPUT' as const,accountId:i.taxAccountId})});
}
const proposalKeys=['revisionId','kind','ruleCode','version','effectiveFrom','effectiveThrough','dateBasis','eventTimezone','debitAccountId','creditAccountId','taxPolicyReference','vatAllocation'];
export function validateVatRule(scope:InvoiceScope,id:string,raw:unknown){
 if(!exact(raw,[...proposalKeys,'companyId','projectId','proposalPin','preparedByUserId','approvedByUserId','approvalReference','policyDigest','state'])||raw.companyId!==scope.companyId||raw.projectId!==scope.projectId||raw.revisionId!==id||!hash(raw.proposalPin)||!uuid(raw.preparedByUserId)||!exact(raw.vatAllocation,['treatment','accountId']))return hold();
 const p=pinVatRule({...raw,version:String(raw.version),eventTimezone:raw.eventTimezone??'',taxAccountId:raw.vatAllocation.accountId} as unknown as VatRuleInput);
 if(!same(p,Object.fromEntries(proposalKeys.map(k=>[k,raw[k]]))))return hold();
 if(raw.state==='PREPARED'){if(raw.approvedByUserId!==null||raw.approvalReference!==null||raw.policyDigest!==null)return hold();}
 else if(raw.state==='APPROVED'){if(!uuid(raw.approvedByUserId)||raw.approvedByUserId===raw.preparedByUserId||!label(raw.approvalReference)||!hash(raw.policyDigest))return hold();}
 else return hold();
 return Object.freeze({proposal:p,proposalPin:raw.proposalPin,preparedByUserId:raw.preparedByUserId,state:raw.state as 'PREPARED'|'APPROVED',approvedByUserId:raw.approvedByUserId as string|null,approvalReference:raw.approvalReference as string|null,policyDigest:raw.policyDigest as string|null});
}
type Rule=ReturnType<typeof validateVatRule>;
export function pinVatEvidence(e:VatEvidence){
 if(!exact(e,['documentReference','documentDate','base','tax'])||!label(e.documentReference)||!day(e.documentDate)||minor(e.base)<=0n||minor(e.tax)<=0n)return hold();
 return Object.freeze({...e});
}
export function validateVatPreview(s:ReturnType<typeof pinInvoiceChoice>,e:VatEvidence,raw:unknown){
 if(!record(raw)||!hash(raw.taxReviewPin)||!hash(raw.canonicalTaxReviewPin)||raw.statutoryTaxCalculated!==false||raw.taxDocumentVerified!==false||
 !exact(raw.vatAllocation,['treatment','taxAccountId','debitAccountId','creditAccountId','documentReference','documentDate','baseSatang','taxSatang'])||!Array.isArray(raw.lines)||raw.lines.length!==3)return hold();
 const v=raw.vatAllocation;
 if(v.treatment!==(s.kind==='AP'?'VAT_INPUT':'VAT_OUTPUT')||![v.taxAccountId,v.debitAccountId,v.creditAccountId].every(uuid)||new Set([v.taxAccountId,v.debitAccountId,v.creditAccountId]).size!==3||
 v.documentReference!==e.documentReference||v.documentDate!==e.documentDate||v.baseSatang!==minor(e.base).toString()||v.taxSatang!==minor(e.tax).toString()||minor(e.base)+minor(e.tax)!==minor(raw.invoiceTotal))return hold();
 const lines=[{accountId:v.debitAccountId as string,projectId:s.projectId,side:'DEBIT',amount:s.kind==='AP'?e.base:raw.invoiceTotal as string},{accountId:v.creditAccountId as string,projectId:s.projectId,side:'CREDIT',amount:s.kind==='AR'?e.base:raw.invoiceTotal as string},{accountId:v.taxAccountId as string,projectId:s.projectId,side:s.kind==='AP'?'DEBIT':'CREDIT',amount:e.tax}];
 if(!lines.every((l,i)=>same(l,(raw.lines as unknown[])[i])))return hold();
 // Reuse canonical source, scope, authorization, amounts and held-state checks.
 const invoice=validateInvoicePreview(s,{...raw,lines:lines.slice(0,2).map(l=>({...l,amount:raw.invoiceTotal}))});
 return Object.freeze({invoice,evidence:pinVatEvidence(e),taxReviewPin:raw.taxReviewPin,canonicalTaxReviewPin:raw.canonicalTaxReviewPin,allocation:Object.freeze({...v}),lines:Object.freeze(lines.map(l=>Object.freeze(l)))});
}
type Review=ReturnType<typeof validateVatPreview>;
export function pinVatValidation(r:Review,reference:string,attested:boolean){
 if(!label(reference)||attested!==true||!hash(r.taxReviewPin))return hold();
 return Object.freeze({selection:r.invoice.selection,evidence:r.evidence,expectedTaxReviewPin:r.taxReviewPin,accountingEvidenceReference:reference,taxDisposition:VAT_DISPOSITION});
}
type Command=ReturnType<typeof pinVatValidation>;
export function validateVatReceipt(s:InvoiceScope,r:Review,c:Command,raw:unknown){
 if(!record(raw)||raw.taxDisposition!==VAT_DISPOSITION||raw.taxReviewPin!==r.taxReviewPin||raw.taxReviewPin!==c.expectedTaxReviewPin||raw.taxDocumentVerified!==false||!same(raw.vatAllocation,r.allocation))return hold();
 const {vatAllocation,taxReviewPin,taxDocumentVerified,...gross}=raw;
 return validateInvoiceReceipt(s,r.invoice,pinInvoiceValidation(r.invoice,c.accountingEvidenceReference,true),{...gross,taxDisposition:GROSS_ONLY});
}
type Request=(path:string,init:RequestInit)=>Promise<unknown>;
export function createOperationalVatPort(request:Request,identity:InvoiceScope){
 const scope=Object.freeze({...identity}),wireScope={companyId:scope.companyId,projectId:scope.projectId};
 const scoped=(s:InvoiceScope)=>{if(!same(scope,s)||![s.companyId,s.projectId,s.userId].every(uuid))return hold();};
 const invoke=async(route:string,body:object)=>{const raw=await request('/accounting/operational/invoices/'+route,{method:'POST',cache:'no-store',body:JSON.stringify(body)});if(!exact(raw,['data']))return hold();return raw.data;};
 return Object.freeze({
  prepare:async(s:InvoiceScope,input:VatRuleInput)=>{scoped(s);const proposal=pinVatRule(input),r=validateVatRule(scope,proposal.revisionId,await invoke('rules/prepare',{scope:wireScope,proposal}));if(!same(r.proposal,proposal)||r.preparedByUserId!==scope.userId||r.state!=='PREPARED')return hold();return r;},
  reviewRule:async(s:InvoiceScope,id:string)=>{scoped(s);if(!uuid(id))return hold();return validateVatRule(scope,id,await invoke('rules/review',{scope:wireScope,revisionId:id}));},
  approve:async(s:InvoiceScope,r:Rule,reference:string)=>{scoped(s);if(r.state!=='PREPARED'||r.preparedByUserId===s.userId||!label(reference)||!hash(r.proposalPin))return hold();const result=validateVatRule(scope,r.proposal.revisionId,await invoke('rules/approve',{scope:wireScope,revisionId:r.proposal.revisionId,expectedProposalPin:r.proposalPin,reference}));if(result.state!=='APPROVED'||result.approvedByUserId!==s.userId||result.approvalReference!==reference||result.proposalPin!==r.proposalPin||result.preparedByUserId!==r.preparedByUserId||!same(result.proposal,r.proposal))return hold();return result;},
  preview:async(s:InvoiceScope,choice:InvoiceChoice,e:VatEvidence)=>{scoped(s);const selection=pinInvoiceChoice(s,choice),evidence=pinVatEvidence(e);return validateVatPreview(selection,evidence,await invoke('vat/preview',{selection,evidence}));},
  post:async(s:InvoiceScope,r:Review,c:Command)=>{scoped(s);if(r.invoice.selection.companyId!==s.companyId||r.invoice.selection.projectId!==s.projectId||!same(c,pinVatValidation(r,c.accountingEvidenceReference,true)))return hold();return validateVatReceipt(scope,r,c,await invoke('vat/validate-and-post',c));}
 });
}
export type VatPort=ReturnType<typeof createOperationalVatPort>;
