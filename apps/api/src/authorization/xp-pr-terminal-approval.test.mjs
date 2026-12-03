import assert from 'node:assert/strict';
import test from 'node:test';
import {hasXpApprovedDemand as approved,xpPrApprovalSelect as select} from './xp-pr-approval-ancestry.ts';
const source=()=>({id:'request',companyId:'co',approvalInstanceId:'approval',cancelledAt:null,approvalInstance:{id:'approval',companyId:'co',entityType:'PURCHASE_REQUEST',entityId:'request',approvalState:'APPROVED',completedAt:new Date('2026-12-03T00:00:00Z')}});
test('approved demand must include the terminal completion field from persisted relation',()=>{
 assert.equal(select.completedAt,true);assert.equal(approved(source(),'co'),true);
 for(const completedAt of [null,undefined,'2026-12-03',new Date('invalid'),0]){
  const s=source();s.approvalInstance.completedAt=completedAt;assert.equal(approved(s,'co'),false);
 }
});
test('a valid terminal timestamp cannot rescue wrong approval state or cancelled demand',()=>{
 for(const state of ['SUBMITTED','REJECTED','RETURNED','CANCELLED']){const s=source();s.approvalInstance.approvalState=state;assert.equal(approved(s,'co'),false);}
 const s=source();s.cancelledAt=new Date();assert.equal(approved(s,'co'),false);
});
