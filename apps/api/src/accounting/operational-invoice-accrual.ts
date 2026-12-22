// Read-only proposed gross accrual. This is not a recognized/posted invoice,
// approved rule, statutory tax allocation, or payment/settlement instruction.
import {createHash} from 'node:crypto';
import {postingUuid,postingDate} from './operational-gl-policy';
import {thbSatang,satangText} from './ledger-contract';

export type InvoiceAccrualCommand=Readonly<{companyId:string;projectId:string;invoiceId:string;kind:'AP'|'AR';periodId:string;proposedPostingDate:string;debitAccountId:string;creditAccountId:string}>;
export type InvoiceAccrualSource=Readonly<{
 companyId:string;projectId:string;invoiceId:string;counterpartyId:string;kind:'AP'|'AR';
 currencyCode:'THB';invoiceDate:string;updatedAt:string;amount:string;
 authorization:Readonly<{type:'AP_APPROVAL'|'AR_CONFIRMED_ISSUANCE';sourceId:string;actionId:string;makerId:string;checkerId:string;observedAt:string;sourceDigest:string}>;
 items:readonly Readonly<{id:string;companyId:string;projectId:string;invoiceId:string;lineNo:number;amount:string;updatedAt:string}>[];
}>;
const hold=():never=>{throw Error('OPERATIONAL_INVOICE_ACCRUAL_HOLD');};
const sha=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const iso=(value:unknown):value is string=>typeof value==='string'&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const commandKeys=['companyId','projectId','invoiceId','kind','periodId','proposedPostingDate','debitAccountId','creditAccountId'] as const;
export function pinInvoiceAccrualCommand(raw:InvoiceAccrualCommand):InvoiceAccrualCommand{
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==commandKeys.length||
   !commandKeys.every(key=>Object.hasOwn(raw,key)&&Object.hasOwn(Object.getOwnPropertyDescriptor(raw,key)!,'value'))||
   ![raw.companyId,raw.projectId,raw.invoiceId,raw.periodId,raw.debitAccountId,raw.creditAccountId].every(postingUuid)||
   !['AP','AR'].includes(raw.kind)||!postingDate(raw.proposedPostingDate)||raw.debitAccountId===raw.creditAccountId)return hold();
 return Object.freeze({...raw});
}
type ScopeFacts=Readonly<{
 period:{id:string;companyId:string;startDate:string;endDate:string;closed:boolean};
 accounts:readonly {id:string;companyId:string;isActive:boolean;code:string;name:string;accountType:string}[];
 existingEvent:boolean;
}>;
/** Trusted, same-transaction source facts only; proposed mapping is never a
 * persisted or approved rule. Independent source custody is not GL approval. */
export function projectInvoiceAccrualReview(raw:InvoiceAccrualCommand,source:InvoiceAccrualSource,facts:ScopeFacts){
 const cmd=pinInvoiceAccrualCommand(raw),a=source?.authorization;
 if(!source||source.companyId!==cmd.companyId||source.projectId!==cmd.projectId||source.invoiceId!==cmd.invoiceId||source.kind!==cmd.kind||
   !postingUuid(source.counterpartyId)||source.currencyCode!=='THB'||!postingDate(source.invoiceDate)||!iso(source.updatedAt)||
   !a||a.type!==(cmd.kind==='AP'?'AP_APPROVAL':'AR_CONFIRMED_ISSUANCE')||
   ![a.sourceId,a.actionId,a.makerId,a.checkerId].every(postingUuid)||a.makerId===a.checkerId||!iso(a.observedAt)||!sha(a.sourceDigest)||
   !Array.isArray(source.items)||source.items.length<1||source.items.length>1000)return hold();
 const p=facts?.period;
 if(!p||p.id!==cmd.periodId||p.companyId!==cmd.companyId||p.closed!==false||!postingDate(p.startDate)||!postingDate(p.endDate)||
   p.startDate>cmd.proposedPostingDate||p.endDate<cmd.proposedPostingDate||facts.existingEvent!==false||
   !Array.isArray(facts.accounts)||facts.accounts.length!==2)return hold();
 const accounts=[cmd.debitAccountId,cmd.creditAccountId].map(id=>{
  const matched=facts.accounts.filter(account=>account.id===id);
  const account=matched[0];
  if(matched.length!==1||!account||account.companyId!==cmd.companyId||account.isActive!==true||
   !account.code||!account.name||!['ASSET','LIABILITY','EQUITY','REVENUE','EXPENSE'].includes(account.accountType))return hold();
  return {id,code:account.code,name:account.name,accountType:account.accountType};
 });
 const seen=new Set<string>(),lineNumbers=new Set<number>();
 let total=0n;
 const items=source.items.map(i=>{
  if(!i||!postingUuid(i.id)||seen.has(i.id)||i.companyId!==cmd.companyId||i.projectId!==cmd.projectId||
   i.invoiceId!==cmd.invoiceId||!Number.isSafeInteger(i.lineNo)||i.lineNo<1||lineNumbers.has(i.lineNo)||!iso(i.updatedAt))return hold();
  const amount=thbSatang(i.amount);total+=amount;seen.add(i.id);lineNumbers.add(i.lineNo);
  return {id:i.id,lineNo:i.lineNo,amount:satangText(amount),updatedAt:i.updatedAt};
 }).sort((left,right)=>left.lineNo-right.lineNo);
 if(total!==thbSatang(source.amount))return hold();
 const amount=satangText(total);
 const sourceEventKey='OPERATIONAL_INVOICE:'+cmd.kind+':'+cmd.invoiceId;
 const reviewPin=digest(['OPERATIONAL_INVOICE_ACCRUAL_REVIEW_V1',cmd.companyId,cmd.projectId,cmd.invoiceId,cmd.kind,cmd.periodId,cmd.proposedPostingDate,
  cmd.debitAccountId,cmd.creditAccountId,source.counterpartyId,source.invoiceDate,source.updatedAt,amount,
  [a.type,a.sourceId,a.actionId,a.makerId,a.checkerId,a.observedAt,a.sourceDigest],items,accounts,[p.startDate,p.endDate]]);
 return {state:'PROPOSED_GROSS_ACCRUAL_ONLY' as const,companyId:cmd.companyId,projectId:cmd.projectId,invoiceId:cmd.invoiceId,kind:cmd.kind,
   sourceEventKey,invoiceDate:source.invoiceDate,periodId:cmd.periodId,proposedPostingDate:cmd.proposedPostingDate,sourceAuthorization:a.type,
   sourceAuthorizationId:a.sourceId,reviewPin,currencyCode:'THB' as const,invoiceTotal:amount,totalDebit:amount,totalCredit:amount,items,
   lines:[{accountId:cmd.debitAccountId,projectId:cmd.projectId,side:'DEBIT' as const,amount},{accountId:cmd.creditAccountId,projectId:cmd.projectId,side:'CREDIT' as const,amount}],
   mappingApproved:false as const,taxAllocationVerified:false as const,postingAuthorized:false as const,journalPosted:false as const};
}

export function verifyInvoiceAccrualReview(expectedReviewPin:string,fresh:ReturnType<typeof projectInvoiceAccrualReview>){
 if(!sha(expectedReviewPin)||fresh.reviewPin!==expectedReviewPin||fresh.state!=='PROPOSED_GROSS_ACCRUAL_ONLY'||
   fresh.mappingApproved!==false||fresh.taxAllocationVerified!==false||fresh.postingAuthorized!==false||fresh.journalPosted!==false)
   throw Error('OPERATIONAL_INVOICE_ACCRUAL_REVIEW_CHANGED');
 return fresh;
}
