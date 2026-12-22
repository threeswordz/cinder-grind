import assert from 'node:assert/strict';
import test from 'node:test';
import {pinRuleProposal,pinRuleApproval,validateRuleReview,validateRuleReceipt,validateRuleApproval,ruleCapabilities,blankRuleFields} from '../accounting/operational-gl-rule-workbench.ts';
const id=n=>'00000000-0000-0000-0000-'+String(n).padStart(12,'0');
const scope={companyId:id(1),projectId:id(2),userId:id(3)};
const account=n=>({id:id(n),companyId:scope.companyId,code:'A'+n,name:'Account '+n,isActive:true});
const accounts=[account(4),account(5)];
const fields={...blankRuleFields,ruleCode:'APPROVED-PAYMENT',version:'1',direction:'OUTBOUND',effectiveFrom:'2026-01-01',effectiveThrough:'2026-01-31',debitAccountId:id(4),creditAccountId:id(5)};
const proposal=pinRuleProposal(scope,fields,accounts,id(6)),review={...proposal,companyId:scope.companyId,projectId:scope.projectId,preparedByUserId:id(7),proposalPin:'a'.repeat(64),state:'PREPARED'},hold=/HOLD/;
test('explicit valid rule and immutable identical retry; no default financial mapping',()=>{
 assert.throws(()=>pinRuleProposal(scope,blankRuleFields,accounts,id(6)),hold);
 assert.ok(Object.isFrozen(proposal));assert.deepEqual(pinRuleProposal(scope,fields,accounts,id(6)),proposal);
 for(const bad of [{version:'1.0'},{direction:''},{effectiveFrom:'2026-02-30'},{effectiveThrough:'2025-12-31'},{creditAccountId:id(4)}])assert.throws(()=>pinRuleProposal(scope,{...fields,...bad},accounts,id(6)),hold);
 for(const bad of [[accounts[0],{...accounts[1],companyId:id(9)}],[accounts[0],{...accounts[1],isActive:false}],[...accounts,accounts[1]]])assert.throws(()=>pinRuleProposal(scope,fields,bad,id(6)),hold);
});
test('receipt must bind the proposal identity and a valid pin, including exact recovery',()=>{
 const receipt={revisionId:proposal.revisionId,proposalPin:review.proposalPin,state:'PREPARED'};
 assert.deepEqual(validateRuleReceipt(proposal,receipt),receipt);assert.throws(()=>validateRuleReceipt(proposal,{...receipt,revisionId:id(9)}),hold);
 assert.throws(()=>validateRuleReceipt(proposal,{...receipt,proposalPin:'not a pin'}),hold);
});
test('checker cannot approve own, stale scope, already approved or now-inactive account',()=>{
 assert.deepEqual(validateRuleReview(scope,proposal.revisionId,review,accounts),review);
 const command=pinRuleApproval(scope,review,accounts,'Accountant evidence');
 assert.deepEqual(command,{revisionId:proposal.revisionId,expectedProposalPin:review.proposalPin,reference:'Accountant evidence'});
 assert.ok(Object.isFrozen(command));
 for(const bad of [{...review,preparedByUserId:scope.userId},{...review,projectId:id(9)},{...review,companyId:id(9)},{...review,state:'APPROVED'},{...review,proposalPin:'bad'}])assert.throws(()=>pinRuleApproval(scope,bad,accounts,'Evidence'),hold);
 assert.throws(()=>pinRuleApproval(scope,review,[accounts[0],{...accounts[1],isActive:false}],'Evidence'),hold);
});
test('approval receipt must corroborate same revision, mapping, actors and explicit reference',()=>{
 const command=pinRuleApproval(scope,review,accounts,'Accountant evidence');
 const policy={...proposal,companyId:scope.companyId,projectId:scope.projectId,sourceEvent:'APPROVED_PAYMENT',dateBasis:'PAYMENT_DATE',preparedByUserId:review.preparedByUserId,approvedByUserId:scope.userId,approvalReference:command.reference,approvedAt:'2026-01-02T00:00:00.000Z'};
 assert.deepEqual(validateRuleApproval(scope,review,command,policy),policy);
 for(const bad of [{approvalReference:'wrong'},{approvedByUserId:id(8)},{creditAccountId:id(9)},{revisionId:id(9)},{sourceEvent:'TAX'},{projectId:id(9)}])assert.throws(()=>validateRuleApproval(scope,review,command,{...policy,...bad}),hold);
});
test('prepare, review and approve grants are separate, never inferred from administration',()=>{
 assert.deepEqual(ruleCapabilities(['ADMIN','accounting.operational.rule.approve']),{prepare:false,review:false,approve:false});
 assert.equal(ruleCapabilities(['accounting.operational.rule.prepare']).prepare,true);
 assert.equal(ruleCapabilities(['accounting.operational.rule.review','accounting.operational.rule.approve']).approve,true);
});
