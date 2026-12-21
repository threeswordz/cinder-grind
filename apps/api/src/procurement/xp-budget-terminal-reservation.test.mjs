import assert from 'node:assert/strict';
import test from 'node:test';
import {certificationRejectionReleases,poCancellationReleases,supplierRejectionReleases,terminalReservationDecision} from '../../dist/procurement/xp-budget-terminal-reservation.js';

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
 const evidence='Supplier confirmed withdrawal of all quantities';
 const reason='PUR10 verified Ben cancellation; supplier evidence: '+evidence;
 const source={companyId:'company',projectId:'project',orderId:'order',poNumber:'PO1',revisionNo:2};
 const base={...source,caseId:'00000000-0000-4000-8000-000000000001',orderUpdatedAt:t.toISOString(),makerUserId:'jai'};
 const events=[['PROPOSE','jai','PM_PENDING',null,null],['PM_FORWARD','pm','BEN_PENDING','pm',null],['BEN_APPROVE','checker','BEN_APPROVED','pm','checker'],['FINALIZE','checker','FINALIZED','pm','checker']].map(([action,actorUserId,status,pmUserId,benUserId],i)=>({
  id:'event-'+i,action,actorUserId,actorCompanyId:'company',newValues:{...base,status,pmUserId,benUserId,version:i+1,
   previousEventId:i?'event-'+(i-1):null,effect:i===3?'PO_CANCELLED':'NO_PO_CHANGE',
   ...(i===3?{poCancelled:true,financePosted:false,supplierAgreed:true,noDepositOrPenalty:true,noDeliveryOrInvoice:true,supplierAgreementEvidence:evidence}:{})}
 }));
 const approved={...input,state:'APPROVED',decision:null,reason,audits:[{...audit,oldValues:{lifecycleState:'APPROVED'},newValues:{...audit.newValues,cancellationReason:reason}}],reviewedCase:{...source,events}};
 assert.equal(poCancellationReleases(approved),true);
 assert.equal(poCancellationReleases({...approved,decision:cancel}),false);
 assert.equal(poCancellationReleases({...approved,reviewedCase:undefined}),false,'generic audit cannot release an approved commitment');
 assert.equal(poCancellationReleases({...approved,reviewedCase:{...source,events:[...events].reverse()}}),true,'explicit chain, not retrieval order');
 for(const changed of [events.slice(0,3),[...events,events[0]],events.map((e,i)=>i===1?{...e,actorCompanyId:'foreign'}:e),
  events.map((e,i)=>i===2?{...e,newValues:{...e.newValues,pmUserId:'wrong'}}:e),
  events.map((e,i)=>i===3?{...e,newValues:{...e.newValues,previousEventId:'wrong'}}:e),
  events.map((e,i)=>i===3?{...e,newValues:{...e.newValues,supplierAgreementEvidence:'Different supplier agreement'}}:e),
  events.map((e,i)=>i===3?{...e,newValues:{...e.newValues,noDeliveryOrInvoice:false}}:e),
  events.map((e,i)=>i===3?{...e,newValues:{...e.newValues,financePosted:true}}:e),
  events.map(e=>({...e,newValues:{...e.newValues,orderId:'other'}})),
  events.map(e=>({...e,newValues:{...e.newValues,caseId:'malformed'}}))])
  assert.equal(poCancellationReleases({...approved,reviewedCase:{...source,events:changed}}),false);
});


test('historical certification rejection releases only reciprocal independent terminal usage',()=>{
 const d={...decision,workflowEntityType:'SUBCONTRACT_CERTIFICATION'};
 const audit={actorUserId:'checker',actorCompanyId:'company',occurredAt:t,newValues:{approvalInstanceId:'approval-cert',approvalState:'REJECTED'}};
 const input={decision:d,companyId:'company',approvalInstanceId:'approval-cert',completedAt:later,
   makerId:'maker',submittedBy:'submitter',rejectedBy:'checker',rejectedAt:later,decidedAt:later,
   approvedBy:null,approvedAt:null,reversedAt:null,audits:[audit]};
 assert.equal(certificationRejectionReleases(input),true);
 // Valid audit timestamp may precede the completedAt wall clock inside the
 // transaction; a conflicting header or an absent/duplicate audit may not.
 for(const patch of [{makerId:'checker'},{submittedBy:'checker'},{rejectedBy:'other'},{rejectedAt:t},
   {decidedAt:t},{approvedBy:'checker'},{approvedAt:later},{reversedAt:later},{completedAt:null},
   {decision:null},{decision:{...d,actorCompanyId:'foreign'}},{audits:[]},{audits:[audit,audit]},
   {audits:[{...audit,actorCompanyId:'foreign'}]},
   {audits:[{...audit,newValues:{...audit.newValues,approvalInstanceId:'other'}}]},
   {audits:[{...audit,newValues:{...audit.newValues,approvalState:'APPROVED'}}]}])
   assert.equal(certificationRejectionReleases({...input,...patch}),false);
});
