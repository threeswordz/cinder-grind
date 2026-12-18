import assert from 'node:assert/strict';
import test from 'node:test';
import {poCancellationReleases,supplierRejectionReleases,terminalReservationDecision} from '../../dist/procurement/xp-budget-terminal-reservation.js';

const t=new Date('2026-12-17T10:00:00.000Z'), later=new Date(t.getTime()+1000);
const decision={action:'REJECT',actorId:'checker',actorCompanyId:'company',stepWorkflowId:'workflow',workflowCompanyId:'company',workflowEntityType:'SUPPLIER_INVOICE',stepNo:1,actionAt:t};
const terminal={companyId:'company',entityType:'SUPPLIER_INVOICE',workflowId:'workflow',stepNo:1,completedAt:later,action:'REJECT',makerId:'maker',decisions:[decision]};
test('terminal decision is single, reciprocal, timely and maker-checker bound',()=>{
 assert.equal(terminalReservationDecision(terminal),decision);
 for(const change of [{decisions:[]},{decisions:[decision,decision]},{completedAt:null},{completedAt:new Date(t.getTime()-1)},{makerId:'checker'},
  {decisions:[{...decision,actorCompanyId:'foreign'}]},{decisions:[{...decision,workflowCompanyId:'foreign'}]},{decisions:[{...decision,workflowEntityType:'PAYMENT'}]},{decisions:[{...decision,stepWorkflowId:'other'}]},{decisions:[{...decision,stepNo:2}]}])assert.equal(terminalReservationDecision({...terminal,...change}),null);
});
test('supplier rejection cannot release merely from state or incorrect decision facts',()=>{
 const input={decision,rejectedBy:'checker',rejectedAt:t,decidedAt:t,approvedBy:null,approvedAt:null};
 assert.equal(supplierRejectionReleases(input),true);
 for(const change of [{decision:null},{rejectedBy:'other'},{decidedAt:later},{rejectedAt:null},{approvedBy:'checker'},{approvedAt:t}])assert.equal(supplierRejectionReleases({...input,...change}),false);
});
test('pending PO cancellation requires exact retained approval action and reviewed audit, approved cancellation has separate shape',()=>{
 const cancel={...decision,action:'CANCEL'};
 const audit={actorUserId:'checker',oldValues:{lifecycleState:'SUBMITTED'},newValues:{lifecycleState:'CANCELLED',cancelledAt:later.toISOString(),cancellationReason:'Reviewed'}};
 const input={state:'CANCELLED',cancelledBy:'checker',cancelledAt:later,reason:'Reviewed',decision:cancel,audits:[audit]};
 assert.equal(poCancellationReleases(input),true);
 for(const change of [{decision:null},{audits:[]},{audits:[audit,audit]},{reason:'Changed'},{state:'REJECTED'},{cancelledBy:'other'},{cancelledAt:t}])assert.equal(poCancellationReleases({...input,...change}),false);
 const approved={...input,state:'APPROVED',decision:null,audits:[{...audit,oldValues:{lifecycleState:'APPROVED'}}]};
 assert.equal(poCancellationReleases(approved),true);
 assert.equal(poCancellationReleases({...approved,decision:cancel}),false);
});
