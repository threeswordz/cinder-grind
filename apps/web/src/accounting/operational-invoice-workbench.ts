export type InvoiceScope=Readonly<{companyId:string;projectId:string;userId:string}>;
export type InvoiceChoice=Readonly<{invoiceId:string;kind:'AP'|'AR';revisionId:string}>;
type Selection=InvoiceChoice&Readonly<{companyId:string;projectId:string}>;
const hold=():never=>{throw Error('OPERATIONAL_INVOICE_WORKBENCH_HOLD');};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const hash=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const exact=(v:unknown,keys:readonly string[]):v is Record<string,unknown>=>record(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k)&&Object.hasOwn(Object.getOwnPropertyDescriptor(v,k)!,'value'));
const day=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
const stamp=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
const amount=(v:unknown):v is string=>typeof v==='string'&&/^(0|[1-9]\d{0,15})\.\d{2}$/.test(v);
const minor=(v:unknown)=>{if(!amount(v))return hold();return BigInt(v.replace('.',''));};
const label=(v:unknown):v is string=>typeof v==='string'&&v.length>0&&v.length<=200&&v.trim()===v&&!/[\u0000-\u001f]/.test(v);
export const GROSS_ONLY='GROSS_ONLY_NO_SEPARATE_TAX_LINES' as const;
export function invoiceCapabilities(permissions:readonly string[],kind:InvoiceChoice['kind']){
 const preview=['accounting.operational.preview','accounting.operational.invoice.rule.review',...(kind==='AP'?['finance.ap.view','finance.supplier_invoice.view']:['finance.ar.view','finance.client_invoice.view'])].every(p=>permissions.includes(p));
 return {preview,validate:preview&&['accounting.operational.post','accounting.operational.invoice.validate'].every(p=>permissions.includes(p)),tax:preview&&permissions.includes('accounting.operational.tax.review')};
}
export function pinInvoiceChoice(scope:InvoiceScope,choice:InvoiceChoice):Selection{
 if(![scope.companyId,scope.projectId,scope.userId,choice.invoiceId,choice.revisionId].every(uuid)||!['AP','AR'].includes(choice.kind))return hold();
 return Object.freeze({companyId:scope.companyId,projectId:scope.projectId,invoiceId:choice.invoiceId,kind:choice.kind,revisionId:choice.revisionId});
}
export function validateInvoicePreview(s:Selection,raw:unknown){
 if(!record(raw)||raw.companyId!==s.companyId||raw.projectId!==s.projectId||raw.invoiceId!==s.invoiceId||raw.kind!==s.kind||raw.ruleRevisionId!==s.revisionId||
 raw.sourceEventKey!=='OPERATIONAL_INVOICE:'+s.kind+':'+s.invoiceId||raw.state!=='APPROVED_MAPPING_REVIEW_ONLY'||raw.currencyCode!=='THB'||
 raw.sourceAuthorization!==(s.kind==='AP'?'AP_APPROVAL':'AR_CONFIRMED_ISSUANCE')||!uuid(raw.sourceAuthorizationId)||!uuid(raw.periodId)||!day(raw.invoiceDate)||!day(raw.proposedPostingDate)||
 !hash(raw.reviewPin)||!hash(raw.sourcePin)||!hash(raw.ruleDigest)||!label(raw.taxPolicyReference)||!amount(raw.invoiceTotal)||minor(raw.invoiceTotal)<=0n||
 raw.totalDebit!==raw.invoiceTotal||raw.totalCredit!==raw.invoiceTotal||raw.mappingApproved!==true||raw.accountingValidated!==false||
 raw.taxAllocationVerified!==false||raw.postingAuthorized!==false||raw.journalPosted!==false)return hold();
 const lines=raw.lines;
 if(!Array.isArray(lines)||lines.length!==2||lines.some((l,i)=>!exact(l,['accountId','projectId','side','amount'])||!uuid(l.accountId)||l.projectId!==s.projectId||l.side!==(i?'CREDIT':'DEBIT')||l.amount!==raw.invoiceTotal)||lines[0].accountId===lines[1].accountId)return hold();
 if(!Array.isArray(raw.items)||!raw.items.length||raw.items.length>1000)return hold();
 const ids=new Set<string>(),numbers=new Set<number>();let sum=0n;
 const items=raw.items.map(i=>{
  if(!exact(i,['id','lineNo','amount','updatedAt'])||!uuid(i.id)||ids.has(i.id)||typeof i.lineNo!=='number'||!Number.isSafeInteger(i.lineNo)||i.lineNo<1||numbers.has(i.lineNo)||!amount(i.amount)||minor(i.amount)<=0n||!stamp(i.updatedAt))return hold();
  ids.add(i.id);numbers.add(i.lineNo);sum+=minor(i.amount);return Object.freeze({id:i.id,lineNo:i.lineNo,amount:i.amount});
 });
 if(sum!==minor(raw.invoiceTotal))return hold();
 return Object.freeze({selection:Object.freeze({...s}),sourcePin:raw.sourcePin,reviewPin:raw.reviewPin,ruleDigest:raw.ruleDigest,periodId:raw.periodId,invoiceDate:raw.invoiceDate,
  postingDate:raw.proposedPostingDate,total:raw.invoiceTotal,sourceAuthorization:s.kind==='AP'?'AP_APPROVAL' as const:'AR_CONFIRMED_ISSUANCE' as const,sourceAuthorizationId:raw.sourceAuthorizationId,
  taxPolicyReference:raw.taxPolicyReference,debitAccountId:lines[0].accountId as string,creditAccountId:lines[1].accountId as string,items:Object.freeze(items)});
}
export type InvoiceReview=ReturnType<typeof validateInvoicePreview>;
export function pinInvoiceValidation(review:InvoiceReview,reference:string,attested:boolean){
 if(!label(reference)||attested!==true||!hash(review.sourcePin))return hold();
 return Object.freeze({selection:Object.freeze({...review.selection}),expectedSourcePin:review.sourcePin,accountingEvidenceReference:reference,taxDisposition:GROSS_ONLY});
}
export type InvoiceValidation=ReturnType<typeof pinInvoiceValidation>;
export function validateInvoiceReceipt(scope:InvoiceScope,review:InvoiceReview,cmd:InvoiceValidation,raw:unknown){
 const s=review.selection;
 if(!exact(raw,['sourceEventKey','invoiceId','kind','projectId','ruleRevisionId','ruleDigest','sourcePin','periodId','postingDate','amountSatang','taxPolicyReference',
 'accountingEvidenceReference','taxDisposition','validatedByUserId','journalId','state','accountingValidated','journalPosted','statutoryTaxCalculated'])||
 !uuid(raw.journalId)||!['POSTED','REPLAYED'].includes(String(raw.state))||raw.invoiceId!==s.invoiceId||raw.kind!==s.kind||raw.projectId!==scope.projectId||
 raw.ruleRevisionId!==s.revisionId||raw.ruleDigest!==review.ruleDigest||raw.sourcePin!==cmd.expectedSourcePin||raw.sourceEventKey!=='OPERATIONAL_INVOICE:'+s.kind+':'+s.invoiceId||
 raw.periodId!==review.periodId||raw.postingDate!==review.postingDate||raw.amountSatang!==minor(review.total).toString()||raw.taxPolicyReference!==review.taxPolicyReference||
 raw.accountingEvidenceReference!==cmd.accountingEvidenceReference||raw.taxDisposition!==GROSS_ONLY||raw.validatedByUserId!==scope.userId||
 raw.accountingValidated!==true||raw.journalPosted!==true||raw.statutoryTaxCalculated!==false)return hold();
 return Object.freeze({journalId:raw.journalId,replayed:raw.state==='REPLAYED',invoiceId:s.invoiceId,total:review.total,postingDate:review.postingDate});
}
export type InvoiceTaxInput=Readonly<{documentReference:string;documentDate:string;proposedTaxBase:string;proposedTaxAmount:string}>;
export function pinInvoiceTax(review:InvoiceReview,input:InvoiceTaxInput,expectedReviewPin:string|null){
 if(!exact(input,['documentReference','documentDate','proposedTaxBase','proposedTaxAmount'])||!label(input.documentReference)||!day(input.documentDate)||!amount(input.proposedTaxBase)||!amount(input.proposedTaxAmount)||
 minor(input.proposedTaxBase)<=0n||minor(input.proposedTaxBase)+minor(input.proposedTaxAmount)!==minor(review.total)||(expectedReviewPin!==null&&!hash(expectedReviewPin)))return hold();
 const s=review.selection;
 return Object.freeze({companyId:s.companyId,projectId:s.projectId,expectedReviewPin,rows:Object.freeze([Object.freeze({sourceId:s.invoiceId,
 sourceKind:s.kind==='AP'?'SUPPLIER_INVOICE':'CLIENT_INVOICE',treatment:s.kind==='AP'?'VAT_INPUT':'VAT_OUTPUT',recordedAmount:review.total,documentReference:input.documentReference,documentDate:input.documentDate,proposedTaxBase:input.proposedTaxBase,proposedTaxAmount:input.proposedTaxAmount})])});
}
type TaxCommand=ReturnType<typeof pinInvoiceTax>;
export function validateInvoiceTax(cmd:TaxCommand,raw:unknown){
 const row=cmd.rows[0]!;
 if(!record(raw)||raw.state!=='STATUTORY_DOCUMENT_REVIEW_ONLY'||raw.companyId!==cmd.companyId||raw.projectId!==cmd.projectId||
 !hash(raw.reviewPin)||(cmd.expectedReviewPin!==null&&raw.reviewPin!==cmd.expectedReviewPin)||
 !['taxPointEstablished','taxBaseVerified','taxDocumentVerified','policyApproved','postingAuthorized','journalPosted','filingAuthorized','settlementVerified'].every(k=>raw[k]===false)||
 !Array.isArray(raw.rows)||raw.rows.length!==1)return hold();
 const r=raw.rows[0],totals=raw.proposedTotals;
 if(!exact(r,[...Object.keys(row),'sourceRevisionId','allocationPin'])||!Object.entries(row).every(([k,v])=>r[k]===v)||!hash(r.sourceRevisionId)||r.allocationPin!==null||
 !exact(totals,['VAT_INPUT','VAT_OUTPUT','WHT_OUTBOUND','WHT_INBOUND'])||!Object.keys(totals).every(k=>totals[k]===(k===row.treatment?row.proposedTaxAmount:'0.00')))return hold();
 return Object.freeze({reviewPin:raw.reviewPin,sourceRevisionId:r.sourceRevisionId,base:row.proposedTaxBase,tax:row.proposedTaxAmount,treatment:row.treatment});
}
type Request=(path:string,init:RequestInit)=>Promise<unknown>;
export function createOperationalInvoicePort(request:Request,identity:InvoiceScope){
 const scope=Object.freeze({...identity});
 const scoped=(s:InvoiceScope)=>{if(s.companyId!==scope.companyId||s.projectId!==scope.projectId||s.userId!==scope.userId)return hold();};
 const reviewScope=(r:InvoiceReview)=>{if(r.selection.companyId!==scope.companyId||r.selection.projectId!==scope.projectId)return hold();};
 const invoke=async(route:string,body:object)=>{
  const raw=await request('/accounting/operational/'+route,{method:'POST',cache:'no-store',body:JSON.stringify(body)});
  if(!exact(raw,['data']))return hold();return raw.data;
 };
 return Object.freeze({
  preview:async(s:InvoiceScope,choice:InvoiceChoice)=>{scoped(s);const selection=pinInvoiceChoice(scope,choice);return validateInvoicePreview(selection,await invoke('invoices/validation/preview',{selection}));},
  validate:async(s:InvoiceScope,r:InvoiceReview,c:InvoiceValidation)=>{
   scoped(s);reviewScope(r);const cmd=pinInvoiceValidation(r,c.accountingEvidenceReference,c.taxDisposition===GROSS_ONLY);
   if(c.expectedSourcePin!==cmd.expectedSourcePin||JSON.stringify(c.selection)!==JSON.stringify(cmd.selection))return hold();
   return validateInvoiceReceipt(scope,r,cmd,await invoke('invoices/validate-and-post',cmd));
  },
  tax:async(s:InvoiceScope,r:InvoiceReview,input:InvoiceTaxInput,pin:string|null)=>{scoped(s);reviewScope(r);const cmd=pinInvoiceTax(r,input,pin);return validateInvoiceTax(cmd,await invoke('reviews/tax',cmd));}
 });
}
export type InvoicePort=ReturnType<typeof createOperationalInvoicePort>;
