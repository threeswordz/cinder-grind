import assert from 'node:assert/strict';
import test from 'node:test';
import { ConflictException, ForbiddenException } from '@nestjs/common';
import { bindXpConsolidatedPoApprovalSource } from './xp-approval-binding';

const uuid=(n:string)=>n.repeat(8)+'-'+n.repeat(4)+'-4'+n.repeat(3)+'-8'+n.repeat(3)+'-'+n.repeat(12);
const A=uuid('1'),B=uuid('2'),P=uuid('3'),Q=uuid('4'),R=uuid('5');
const company=uuid('6'),supplier=uuid('7');
function fixture(){
 const line=(pid:string)=>({allocationCompanyId:company,allocationProjectId:pid,
   purchaseRequestLine:{purchaseRequest:{companyId:company,projectId:pid}},
   rfq:{companyId:company,projectId:pid},supplierQuotation:{companyId:company,supplierId:supplier}});
 const header={companyId:company,poNumber:'PO1',scopeKind:'CONSOLIDATED',projectId:null as string|null,
  supplierId:supplier,currencyCode:'THB',cancelledAt:null,approvalInstanceId:'approval',
  createdByUserId:'maker',submittedByUserId:'submitter',submittedAt:new Date()};
 const approval=(entityId:string,id:string,approvalState:string)=>({id,companyId:company,entityType:'PURCHASE_ORDER',entityId,approvalState,
  completedAt:approvalState==='SUBMITTED'?null:new Date()});
 const family=[{...header,id:A,revisionNo:0,previousRevisionId:null as string|null,approvalInstanceId:'predecessor-approval',
  approvalInstance:approval(A,'predecessor-approval','APPROVED'),lines:[line(P),line(Q)]},
  {...header,id:B,revisionNo:1,previousRevisionId:A,approvalInstance:approval(B,'approval','SUBMITTED'),lines:[line(Q),line(R)]}];
 const visible=[{id:P},{id:Q},{id:R}];
 const calls:string[]=[];
 let busy=false, missingLock=false;
 const tx={
  purchaseOrder:{findFirst:async()=>family[1],findMany:async()=>family},
  purchaseOrderLine:{findMany:async()=>[{quotationAwardId:'b'},{quotationAwardId:'a'},{quotationAwardId:'b'}]},
  project:{findMany:async()=>visible},
  $queryRaw:async(parts:TemplateStringsArray,...values:unknown[])=>{
   const sql=parts.join('');
   if(sql.includes('pg_try_advisory_xact_lock')){calls.push(String(values[0]));return [{acquired:!busy}];}
   if(sql.includes('purchase_orders')){calls.push('family-rows');return missingLock?[{id:B}]:[{id:A},{id:B}];}
   calls.push('approval-row');return [{id:values[0]}];
  },
  approvalInstance:{findFirst:async()=>({currentStepNo:1,workflow:{companyId:company,entityType:'PURCHASE_ORDER',isActive:true,
   steps:[{stepNo:1,stepRoles:[{role:{companyId:company,roleCode:'MANAGEMENT',isActive:true}}]}]}})},
 };
 const auth={companyId:company,userId:'checker',permissions:['procurement.po.approve'],roleCodes:['MANAGEMENT']};
 const context={tx,auth,epoch:1n} as unknown as Parameters<typeof bindXpConsolidatedPoApprovalSource>[0];
 const access={scopeWhere:async(_auth:unknown,db:unknown)=>{assert.equal(db,tx);return {};}} as unknown as Parameters<typeof bindXpConsolidatedPoApprovalSource>[1];
 return {family,visible,calls,auth,block:()=>{busy=true;},loseLock:()=>{missingLock=true;},
  run:()=>bindXpConsolidatedPoApprovalSource(context,access,B,'APPROVE')};
}
test('consolidated binding derives entire revision Project union and ordered canonical locks',async()=>{
 const f=fixture();const result=await f.run();
 assert.deepEqual(result,{entityType:'PURCHASE_ORDER',entityId:B,approvalInstanceId:'approval',makerUserIds:['maker','submitter'],projectIds:[P,Q,R]});
 assert.deepEqual(f.calls,['purchase-order:PO1','receipt-po:'+company+':PO1','family-rows',
  'po-award:a','po-award:b','receipt-award:a','receipt-award:b','approval-row']);
});
test('missing predecessor Project, mixed kind, invalid ancestry, maker and lost row deny',async()=>{
 for(const mutate of [
  (f:ReturnType<typeof fixture>)=>{f.visible.shift();},
  (f:ReturnType<typeof fixture>)=>{f.family[0]!.scopeKind='SINGLE_PROJECT';},
  (f:ReturnType<typeof fixture>)=>{f.family[1]!.previousRevisionId=null;},
  (f:ReturnType<typeof fixture>)=>{f.family[0]!.approvalInstance.approvalState='SUBMITTED';f.family[0]!.approvalInstance.completedAt=null;},
  (f:ReturnType<typeof fixture>)=>{f.family[0]!.approvalInstance.entityId=B;},
  (f:ReturnType<typeof fixture>)=>{f.family[1]!.submittedByUserId='checker';},
  (f:ReturnType<typeof fixture>)=>{f.loseLock();},
  (f:ReturnType<typeof fixture>)=>{f.auth.permissions=[];},
 ]){const f=fixture();mutate(f);await assert.rejects(f.run(),ForbiddenException);}
});
test('family contention aborts without row locks or approval lookup',async()=>{
 const f=fixture();f.block();await assert.rejects(f.run(),ConflictException);assert.deepEqual(f.calls,['purchase-order:PO1']);
});
