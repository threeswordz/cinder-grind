// Client-side custody only. Server rechecks live identity, scope, proposal
// pin, accounts, overlap and independent approval. Never grant permissions.
export type RuleScope=Readonly<{companyId:string;projectId:string;userId:string}>;
export type RuleAccount=Readonly<{id:string;companyId:string;code:string;name:string;isActive:boolean}>;
export type RuleFields=Readonly<{ruleCode:string;version:string;direction:''|'INBOUND'|'OUTBOUND';effectiveFrom:string;effectiveThrough:string;debitAccountId:string;creditAccountId:string}>;
export type RuleProposal=Readonly<{revisionId:string;ruleCode:string;version:number;direction:'INBOUND'|'OUTBOUND';effectiveFrom:string;effectiveThrough:string;debitAccountId:string;creditAccountId:string}>;
export type RuleReview=RuleProposal&Readonly<{companyId:string;projectId:string;preparedByUserId:string;proposalPin:string;state:'PREPARED'|'APPROVED'}>;
export type RuleApproval=Readonly<{revisionId:string;expectedProposalPin:string;reference:string}>;
export type RuleReceipt=Readonly<{revisionId:string;proposalPin:string;state:'PREPARED'|'APPROVED'}>;
export type RulePolicy=RuleProposal&Readonly<{companyId:string;projectId:string;sourceEvent:'APPROVED_PAYMENT';dateBasis:'PAYMENT_DATE';preparedByUserId:string;approvedByUserId:string;approvalReference:string;approvedAt:string}>;
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const pin=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const day=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
const label=(v:unknown,max:number):v is string=>typeof v==='string'&&v.length>0&&v.length<=max&&v===v.trim();
const hold=():never=>{throw Error('OPERATIONAL_GL_RULE_WORKBENCH_HOLD');};
const sameScope=(s:RuleScope,r:{companyId:string;projectId:string})=>s.companyId===r.companyId&&s.projectId===r.projectId;
const validScope=(s:RuleScope)=>[s.companyId,s.projectId,s.userId].every(uuid);
const proposalKeys=['revisionId','ruleCode','version','direction','effectiveFrom','effectiveThrough','debitAccountId','creditAccountId'] as const;
const sameProposal=(a:RuleProposal,b:RuleProposal)=>proposalKeys.every(k=>a[k]===b[k]);
export const blankRuleFields:RuleFields=Object.freeze({ruleCode:'',version:'',direction:'',effectiveFrom:'',effectiveThrough:'',debitAccountId:'',creditAccountId:''});
export const ruleCapabilities=(permissions:readonly string[])=>Object.freeze({prepare:permissions.includes('accounting.operational.rule.prepare'),review:permissions.includes('accounting.operational.rule.review'),approve:permissions.includes('accounting.operational.rule.review')&&permissions.includes('accounting.operational.rule.approve')});

function activeAccounts(s:RuleScope,accounts:readonly RuleAccount[],debit:string,credit:string){
 if(debit===credit||!uuid(debit)||!uuid(credit)||!validScope(s))return false;
 return [debit,credit].every(id=>accounts.filter(a=>a.id===id).length===1&&accounts.some(a=>a.id===id&&a.companyId===s.companyId&&a.isActive));
}
export function pinRuleProposal(scope:RuleScope,fields:RuleFields,accounts:readonly RuleAccount[],revisionId:string):RuleProposal{
 const version=Number(fields.version);
 if(!uuid(revisionId)||!label(fields.ruleCode,50)||!/^[1-9][0-9]*$/.test(fields.version)||!Number.isSafeInteger(version)||version>2147483647||
  (fields.direction!=='INBOUND'&&fields.direction!=='OUTBOUND')||!day(fields.effectiveFrom)||!day(fields.effectiveThrough)||fields.effectiveFrom>fields.effectiveThrough||
  !activeAccounts(scope,accounts,fields.debitAccountId,fields.creditAccountId))return hold();
 return Object.freeze({revisionId,ruleCode:fields.ruleCode,version,direction:fields.direction,effectiveFrom:fields.effectiveFrom,effectiveThrough:fields.effectiveThrough,debitAccountId:fields.debitAccountId,creditAccountId:fields.creditAccountId});
}
export function validateRuleReceipt(proposal:RuleProposal,result:RuleReceipt):RuleReceipt{
 if(!result||result.revisionId!==proposal.revisionId||!pin(result.proposalPin)||!['PREPARED','APPROVED'].includes(result.state))return hold();
 return Object.freeze({revisionId:result.revisionId,proposalPin:result.proposalPin,state:result.state});
}
export function validateRuleReview(scope:RuleScope,id:string,result:RuleReview,accounts:readonly RuleAccount[]):RuleReview{
 if(!result||!sameScope(scope,result)||result.revisionId!==id||!uuid(result.preparedByUserId)||!pin(result.proposalPin)||!['PREPARED','APPROVED'].includes(result.state))return hold();
 // Historical approved rules may reference now-inactive accounts. They can be
 // inspected, never approved from this panel unless currently active.
 const historical=accounts.map(a=>({...a,isActive:true}));
 const p=pinRuleProposal(scope,{...result,version:String(result.version)},historical,id);
 if(!sameProposal(p,result))return hold();
 return Object.freeze({...p,companyId:result.companyId,projectId:result.projectId,preparedByUserId:result.preparedByUserId,proposalPin:result.proposalPin,state:result.state});
}
export function pinRuleApproval(scope:RuleScope,review:RuleReview,accounts:readonly RuleAccount[],reference:string):RuleApproval{
 const r=validateRuleReview(scope,review.revisionId,review,accounts);
 if(r.state!=='PREPARED'||r.preparedByUserId===scope.userId||!label(reference,200)||!activeAccounts(scope,accounts,r.debitAccountId,r.creditAccountId))return hold();
 return Object.freeze({revisionId:r.revisionId,expectedProposalPin:r.proposalPin,reference});
}
export function validateRuleApproval(scope:RuleScope,review:RuleReview,command:RuleApproval,policy:RulePolicy):RulePolicy{
 if(!policy||!sameScope(scope,policy)||!sameProposal(review,policy)||command.revisionId!==review.revisionId||command.expectedProposalPin!==review.proposalPin||
  policy.preparedByUserId!==review.preparedByUserId||policy.approvedByUserId!==scope.userId||policy.approvedByUserId===policy.preparedByUserId||
  policy.approvalReference!==command.reference||policy.sourceEvent!=='APPROVED_PAYMENT'||policy.dateBasis!=='PAYMENT_DATE'||
  !Number.isFinite(Date.parse(policy.approvedAt))||new Date(policy.approvedAt).toISOString()!==policy.approvedAt)return hold();
 return Object.freeze({...policy});
}

export function ruleFieldErrors(scope:RuleScope,fields:RuleFields,accounts:readonly RuleAccount[]):Partial<Record<keyof RuleFields,string>>{
 const selectable=accounts.filter(a=>a.companyId===scope.companyId&&a.isActive);
 const errors:Partial<Record<keyof RuleFields,string>>={};
 const validDay=(v:string)=>/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
 if(!fields.ruleCode||fields.ruleCode!==fields.ruleCode.trim()||fields.ruleCode.length>50)errors.ruleCode='Enter 1–50 characters without surrounding spaces.';
 if(!/^[1-9][0-9]*$/.test(fields.version)||Number(fields.version)>2147483647)errors.version='Enter a whole number from 1 to 2147483647.';
 if(fields.direction!=='INBOUND'&&fields.direction!=='OUTBOUND')errors.direction='Select a payment direction.';
 if(!validDay(fields.effectiveFrom))errors.effectiveFrom='Enter a valid start date.';
 if(!validDay(fields.effectiveThrough))errors.effectiveThrough='Enter a valid end date.';
 else if(!errors.effectiveFrom&&fields.effectiveThrough<fields.effectiveFrom)errors.effectiveThrough='End date must not precede start date.';
 for(const key of ['debitAccountId','creditAccountId'] as const){
  const id=fields[key];
  if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)||accounts.filter(a=>a.id===id).length!==1||!selectable.some(a=>a.id===id))errors[key]='Select a unique active account in this company.';
 }
 if(fields.debitAccountId&&fields.debitAccountId===fields.creditAccountId)errors.creditAccountId='Credit and debit accounts must differ.';
 return errors;
}

export type RuleListQuery=Readonly<{state:RuleReview['state'];afterId:string|null;limit:number}>;
export type RuleReviewPage=Readonly<{rows:readonly RuleReview[];nextCursor:string|null}>;
export const ruleQueueQuery=(state:RuleReview['state'],afterId:string|null=null):RuleListQuery=>{
 if(!['PREPARED','APPROVED'].includes(state)||(afterId!==null&&!uuid(afterId)))return hold();
 return Object.freeze({state,afterId,limit:20});
};
/** Queue summaries never serve as approval evidence. Fetch the exact proposal
 * again before enabling an independent approval. */
export function validateRuleQueue(scope:RuleScope,query:RuleListQuery,result:RuleReviewPage,accounts:readonly RuleAccount[]):RuleReviewPage{
 if(!validScope(scope)||!['PREPARED','APPROVED'].includes(query.state)||(query.afterId!==null&&!uuid(query.afterId))||
  !Number.isInteger(query.limit)||query.limit<1||query.limit>50||!result||!Array.isArray(result.rows)||result.rows.length>query.limit)return hold();
 let last=query.afterId;
 const rows=result.rows.map(row=>{
  const verified=validateRuleReview(scope,row.revisionId,row,accounts);
  if(verified.state!==query.state||(last!==null&&verified.revisionId<=last))return hold();
  last=verified.revisionId;
  return verified;
 });
 if(result.nextCursor!==null&&(!uuid(result.nextCursor)||rows.length!==query.limit||result.nextCursor!==last))return hold();
 return Object.freeze({rows:Object.freeze(rows),nextCursor:result.nextCursor});
}
