import {pinRuleProposal,validateRuleReceipt,validateRuleReview,validateRuleQueue,
 type RuleScope,type RuleAccount,type RuleProposal,type RuleApproval,type RulePolicy,type RuleReceipt,type RuleReview,type RuleListQuery,type RuleReviewPage} from './operational-gl-rule-workbench';
import type {OperationalGlRulePort} from './OperationalGlRuleWorkbench';

type Request=(path:string,options:RequestInit)=>Promise<unknown>;
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const pin=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const hold=():never=>{throw Error('OPERATIONAL_GL_RULE_HTTP_HOLD');};
const shape=(v:unknown,keys:readonly string[])=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k)&&Object.hasOwn(Object.getOwnPropertyDescriptor(v,k)!,'value'));
const proposalKeys=['revisionId','ruleCode','version','direction','effectiveFrom','effectiveThrough','debitAccountId','creditAccountId'] as const;
const reviewKeys=[...proposalKeys,'companyId','projectId','preparedByUserId','proposalPin','state'];
const policyKeys=[...proposalKeys,'companyId','projectId','sourceEvent','dateBasis','preparedByUserId','approvedByUserId','approvalReference','approvedAt'];

/** Explicit held API port. No navigation/provider registration or permission
 * grants. The existing authenticated apiRequest owns cookie and CSRF handling;
 * no user ID, credentials, or financial authority are accepted on the wire. */
export function createOperationalGlRuleHttpPort(request:Request,rawScope:RuleScope,rawAccounts:readonly RuleAccount[]):OperationalGlRulePort{
 const scope=Object.freeze({...rawScope}),accounts=Object.freeze(rawAccounts.map(a=>Object.freeze({...a})));
 if(![scope.companyId,scope.projectId,scope.userId].every(uuid))return hold();
 const wireScope=Object.freeze({companyId:scope.companyId,projectId:scope.projectId});
 const scoped=(s:RuleScope)=>{if(!s||s.companyId!==scope.companyId||s.projectId!==scope.projectId||s.userId!==scope.userId)return hold();};
 const proposal=(p:RuleProposal)=>{if(!shape(p,proposalKeys)||typeof p.version!=='number')return hold();return pinRuleProposal(scope,{...p,version:String(p.version)},accounts,p.revisionId);};
 const invoke=async<T>(route:'prepare'|'list'|'review'|'approve',body:object):Promise<T>=>{
  const raw=await request('/accounting/operational/rules/'+route,{method:'POST',cache:'no-store',body:JSON.stringify({scope:wireScope,...body})});
  if(!shape(raw,['data']))return hold();
  return (raw as {data:T}).data;
 };
 const review=(id:string,r:RuleReview)=>{if(!shape(r,reviewKeys))return hold();return validateRuleReview(scope,id,r,accounts);};
 return Object.freeze({
  async prepare(s:RuleScope,p:RuleProposal){
   scoped(s);const cmd=proposal(p);
   const r=await invoke<RuleReceipt>('prepare',{proposal:cmd});
   if(!shape(r,['revisionId','proposalPin','state']))return hold();
   return validateRuleReceipt(cmd,r);
  },
  async list(s:RuleScope,q:RuleListQuery){
   scoped(s);
   if(!shape(q,['state','afterId','limit'])||!['PREPARED','APPROVED'].includes(q.state)||(q.afterId!==null&&!uuid(q.afterId))||!Number.isInteger(q.limit)||q.limit<1||q.limit>50)return hold();
   const query=Object.freeze({...q});
   const r=await invoke<RuleReviewPage>('list',{query});
   if(!shape(r,['rows','nextCursor'])||!Array.isArray(r.rows)||!r.rows.every(row=>shape(row,reviewKeys)))return hold();
   return validateRuleQueue(scope,query,r,accounts);
  },
  async review(s:RuleScope,revisionId:string){
   scoped(s);if(!uuid(revisionId))return hold();return review(revisionId,await invoke<RuleReview>('review',{revisionId}));
  },
  async approve(s:RuleScope,c:RuleApproval){
   scoped(s);
   if(!shape(c,['revisionId','expectedProposalPin','reference'])||!uuid(c.revisionId)||!pin(c.expectedProposalPin)||
      typeof c.reference!=='string'||c.reference.length<1||c.reference.length>200||c.reference.trim()!==c.reference)return hold();
   const cmd=Object.freeze({...c}),p=await invoke<RulePolicy>('approve',cmd);
   if(!shape(p,policyKeys)||p.companyId!==scope.companyId||p.projectId!==scope.projectId||p.revisionId!==cmd.revisionId||
      !uuid(p.preparedByUserId)||p.preparedByUserId===scope.userId||p.approvedByUserId!==scope.userId||p.approvalReference!==cmd.reference||
      p.sourceEvent!=='APPROVED_PAYMENT'||p.dateBasis!=='PAYMENT_DATE'||typeof p.approvedAt!=='string'||
      !Number.isFinite(Date.parse(p.approvedAt))||new Date(p.approvedAt).toISOString()!==p.approvedAt)return hold();
   const fields=Object.fromEntries(proposalKeys.map(k=>[k,p[k]])) as RuleProposal;
   const normalized=proposal(fields);
   // The workbench separately checks the entire returned policy against the
   // immutable independently retrieved review, not merely this command ID.
   return Object.freeze({...normalized,companyId:p.companyId,projectId:p.projectId,sourceEvent:p.sourceEvent,dateBasis:p.dateBasis,
    preparedByUserId:p.preparedByUserId,approvedByUserId:p.approvedByUserId,approvalReference:p.approvalReference,approvedAt:p.approvedAt});
  },
 });
}
