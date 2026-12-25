// Configuration boundary for the payment-approved event. No defaults, seeded
// grants, statutory mappings, HTTP input or activation of production rules.
import {createHash} from 'node:crypto';

export const PAYMENT_POSTING_SOURCE='OPERATIONAL_PAYMENT_APPROVED';
export const OPERATIONAL_GL_PREVIEW='accounting.operational.preview';
export const OPERATIONAL_GL_POST='accounting.operational.post';
export type PaymentDirection='INBOUND'|'OUTBOUND';
export type PaymentPostingSelection=Readonly<{companyId:string;projectId:string;paymentId:string;direction:PaymentDirection}>;
export type PaymentPostingPolicy=Readonly<{
  companyId:string;projectId:string;direction:PaymentDirection;
  revisionId:string;ruleCode:string;version:number;
  sourceEvent:'APPROVED_PAYMENT';dateBasis:'PAYMENT_DATE';
  effectiveFrom:string;effectiveThrough:string;
  debitAccountId:string;creditAccountId:string;
  preparedByUserId:string;approvedByUserId:string;approvalReference:string;approvedAt:string;
}>;
const fail=():never=>{throw Error('OPERATIONAL_GL_POLICY_HOLD');};
export const postingUuid=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value);
export const postingDate=(value:unknown):value is string=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value;
const time=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
const label=(v:unknown,max:number):v is string=>typeof v==='string'&&v.length>0&&v.length<=max&&v.trim()===v;
const fields=['companyId','projectId','direction','revisionId','ruleCode','version','sourceEvent','dateBasis','effectiveFrom','effectiveThrough','debitAccountId','creditAccountId','preparedByUserId','approvedByUserId','approvalReference','approvedAt'] as const;
const selectionFields=['companyId','projectId','paymentId','direction'] as const;
const direction=(v:unknown):v is PaymentDirection=>v==='INBOUND'||v==='OUTBOUND';
function exactShape(v:unknown,keys:readonly string[]){
  return !!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k)&&Object.hasOwn(Object.getOwnPropertyDescriptor(v,k)!,'value'));
}
export function pinPaymentPostingSelection(value:PaymentPostingSelection):PaymentPostingSelection{
  if(!exactShape(value,selectionFields)||![value.companyId,value.projectId,value.paymentId].every(postingUuid)||!direction(value.direction))return fail();
  return Object.freeze({...value});
}
export function pinPaymentPostingPolicy(value:PaymentPostingPolicy):PaymentPostingPolicy{
  if(!exactShape(value,fields)||![value.companyId,value.projectId,value.revisionId,value.debitAccountId,value.creditAccountId,value.preparedByUserId,value.approvedByUserId].every(postingUuid)||
    !direction(value.direction)||!label(value.ruleCode,50)||!Number.isSafeInteger(value.version)||value.version<1||value.version>2147483647||
    value.sourceEvent!=='APPROVED_PAYMENT'||value.dateBasis!=='PAYMENT_DATE'||!postingDate(value.effectiveFrom)||!postingDate(value.effectiveThrough)||value.effectiveFrom>value.effectiveThrough||
    value.debitAccountId===value.creditAccountId||value.preparedByUserId===value.approvedByUserId||!label(value.approvalReference,200)||!time(value.approvedAt))return fail();
  return Object.freeze({...value});
}
export function paymentPolicyDigest(value:PaymentPostingPolicy){
  const m=pinPaymentPostingPolicy(value);
  return createHash('sha256').update(JSON.stringify(['OPERATIONAL_GL_POLICY_V1',...fields.map(k=>m[k])])).digest('hex');
}
export function paymentPolicyEvidenceReference(value:PaymentPostingPolicy){
  return 'OPERATIONAL_GL_POLICY_V1:'+paymentPolicyDigest(value);
}
/** Trusted server composition only. Entries are immutable and effective ranges
 * cannot overlap; unknown event/direction/project/date has no fallback. */
export class OperationalGlPolicyRegistry {
  readonly #policies:readonly PaymentPostingPolicy[];
  constructor(policies:readonly PaymentPostingPolicy[]=[]){
    if(!Array.isArray(policies)||policies.length>10000)throw Error('OPERATIONAL_GL_POLICY_HOLD');
    const pinned=policies.map(pinPaymentPostingPolicy);
    const revisions=new Set<string>();
    for(const [i,p] of pinned.entries()){
      const key=p.companyId+':'+p.revisionId;
      if(revisions.has(key)||pinned.slice(0,i).some(q=>q.companyId===p.companyId&&q.projectId===p.projectId&&q.direction===p.direction&&q.effectiveFrom<=p.effectiveThrough&&p.effectiveFrom<=q.effectiveThrough))throw Error('OPERATIONAL_GL_POLICY_HOLD');
      revisions.add(key);
    }
    this.#policies=Object.freeze(pinned);
  }
  resolve(raw:PaymentPostingSelection,date:string,now:Date):PaymentPostingPolicy{
    const s=pinPaymentPostingSelection(raw);
    if(!postingDate(date)||!Number.isFinite(now.getTime()))return fail();
    const matches=this.#policies.filter(p=>p.companyId===s.companyId&&p.projectId===s.projectId&&p.direction===s.direction&&p.effectiveFrom<=date&&date<=p.effectiveThrough);
    const p=matches[0];
    if(matches.length!==1||!p||Date.parse(p.approvedAt)>now.getTime())return fail();
    return p;
  }
}
export function operationalPostingReviewPin(rule:PaymentPostingPolicy,selection:PaymentPostingSelection,periodId:string,date:string,sourceFacts:readonly unknown[]){
  const s=pinPaymentPostingSelection(selection);
  if(!postingUuid(periodId)||!postingDate(date)||!Array.isArray(sourceFacts))return fail();
  return createHash('sha256').update(JSON.stringify(['OPERATIONAL_PAYMENT_REVIEW_V1',paymentPolicyDigest(rule),s.companyId,s.projectId,s.paymentId,s.direction,periodId,date,sourceFacts])).digest('hex');
}

/** An accountant-reviewed batch is restricted to one Company/Project and
 * period; order is immaterial but duplicate economic events are forbidden. */
export function pinPaymentPostingBatch(raw:readonly PaymentPostingSelection[]):readonly PaymentPostingSelection[]{
  if(!Array.isArray(raw)||raw.length<2||raw.length>20)return fail();
  const rows=raw.map(pinPaymentPostingSelection).sort((a,b)=>a.paymentId<b.paymentId?-1:a.paymentId>b.paymentId?1:0);
  const first=rows[0]!;
  if(new Set(rows.map(row=>row.paymentId)).size!==rows.length||
    rows.some(row=>row.companyId!==first.companyId||row.projectId!==first.projectId))return fail();
  return Object.freeze(rows);
}
export function operationalPostingBatchPin(entries:readonly {selection:PaymentPostingSelection;reviewPin:string;periodId:string}[]){
  const rows=pinPaymentPostingBatch(entries.map(entry=>entry.selection));
  const first=entries[0]!;
  if(!postingUuid(first.periodId)||entries.some(entry=>entry.periodId!==first.periodId||!/^[a-f0-9]{64}$/.test(entry.reviewPin)))return fail();
  const byPayment=new Map(entries.map(entry=>[entry.selection.paymentId,entry]));
  return createHash('sha256').update(JSON.stringify(['OPERATIONAL_PAYMENT_BATCH_V1',first.periodId,rows.map(row=>[row.companyId,row.projectId,row.paymentId,row.direction,byPayment.get(row.paymentId)!.reviewPin])])).digest('hex');
}

export type GlWriterCredentials=Readonly<{sessionToken:string;csrfToken:string}>;
export type GlRuleProposal=Readonly<Pick<PaymentPostingPolicy,'revisionId'|'ruleCode'|'version'|'direction'|'effectiveFrom'|'effectiveThrough'|'debitAccountId'|'creditAccountId'>>;
const shape=(v:unknown,fields:readonly string[])=>!!v&&typeof v==='object'&&Object.keys(v).length===fields.length&&fields.every(k=>Object.hasOwn(v,k)&&Object.hasOwn(Object.getOwnPropertyDescriptor(v,k)!,'value'));
export function pinGlWriterCredentials(raw:GlWriterCredentials):GlWriterCredentials{
  if(!shape(raw,['sessionToken','csrfToken'])||![raw.sessionToken,raw.csrfToken].every(v=>typeof v==='string'&&/^[A-Za-z0-9_-]{43}$/.test(v)))return fail();
  return Object.freeze({...raw});
}
export function pinGlRuleProposal(raw:GlRuleProposal):GlRuleProposal{
  if(!shape(raw,['revisionId','ruleCode','version','direction','effectiveFrom','effectiveThrough','debitAccountId','creditAccountId'])||
    ![raw.revisionId,raw.debitAccountId,raw.creditAccountId].every(postingUuid)||raw.debitAccountId===raw.creditAccountId||
    typeof raw.ruleCode!=='string'||raw.ruleCode.length<1||raw.ruleCode.length>50||raw.ruleCode.trim()!==raw.ruleCode||
    !Number.isSafeInteger(raw.version)||raw.version<1||raw.version>2147483647||
    !['INBOUND','OUTBOUND'].includes(raw.direction)||!postingDate(raw.effectiveFrom)||!postingDate(raw.effectiveThrough)||raw.effectiveFrom>raw.effectiveThrough)return fail();
  return Object.freeze({...raw});
}

export type GlRuleReviewState='PREPARED'|'APPROVED';
export type GlRuleListQuery=Readonly<{state:GlRuleReviewState;afterId:string|null;limit:number}>;
export type GlRuleReview=GlRuleProposal&Readonly<{companyId:string;projectId:string;preparedByUserId:string;proposalPin:string;state:GlRuleReviewState}>;
export type GlRuleReviewPage=Readonly<{rows:readonly GlRuleReview[];nextCursor:string|null}>;
export function pinGlRuleListQuery(raw:GlRuleListQuery):GlRuleListQuery{
 if(!shape(raw,['state','afterId','limit'])||!['PREPARED','APPROVED'].includes(raw.state)||
   (raw.afterId!==null&&!postingUuid(raw.afterId))||!Number.isInteger(raw.limit)||raw.limit<1||raw.limit>50)return fail();
 return Object.freeze({...raw});
}
/** The DB page is scoped, ordered and bounded. Validate the returned wire
 * contract before exposing it; a cursor never authorizes a proposal. */
export function pinGlRuleReviewPage(companyId:string,projectId:string,rawQuery:GlRuleListQuery,raw:GlRuleReviewPage):GlRuleReviewPage{
 const q=pinGlRuleListQuery(rawQuery);
 if(!postingUuid(companyId)||!postingUuid(projectId)||!shape(raw,['rows','nextCursor'])||
   !Array.isArray(raw.rows)||raw.rows.length>q.limit)return fail();
 let last=q.afterId;
 const rows=raw.rows.map(row=>{
   if(!shape(row,['revisionId','ruleCode','version','direction','effectiveFrom','effectiveThrough','debitAccountId','creditAccountId','companyId','projectId','preparedByUserId','proposalPin','state'])||
     row.companyId!==companyId||row.projectId!==projectId||row.state!==q.state||!postingUuid(row.preparedByUserId)||
     typeof row.proposalPin!=='string'||!/^[a-f0-9]{64}$/.test(row.proposalPin)||(last!==null&&row.revisionId<=last))return fail();
   const proposal=pinGlRuleProposal({revisionId:row.revisionId,ruleCode:row.ruleCode,version:row.version,direction:row.direction,effectiveFrom:row.effectiveFrom,effectiveThrough:row.effectiveThrough,debitAccountId:row.debitAccountId,creditAccountId:row.creditAccountId});
   last=proposal.revisionId;
   return Object.freeze({...proposal,companyId,projectId,preparedByUserId:row.preparedByUserId,proposalPin:row.proposalPin,state:row.state});
 });
 if(raw.nextCursor!==null&&(rows.length!==q.limit||!postingUuid(raw.nextCursor)||raw.nextCursor!==last))return fail();
 return Object.freeze({rows:Object.freeze(rows),nextCursor:raw.nextCursor});
}
