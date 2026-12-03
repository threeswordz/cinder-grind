import assert from 'node:assert/strict';
import test from 'node:test';
import {Prisma} from '@prisma/client';
import {ConflictException,ForbiddenException} from '@nestjs/common';
import {resolveXpNewOrderAllocations,resolveXpAffectedRevisionScope,resolveXpDraftAdditionalAllocations} from './xp-allocation-source';
const id=(n:string)=>n.repeat(8)+'-'+n.repeat(4)+'-4'+n.repeat(3)+'-8'+n.repeat(3)+'-'+n.repeat(12);
const A=id('1'),B=id('2'),company=id('3'),supplier=id('4'),projectA=id('5'),projectB=id('6'),uom=id('7');
const dec=(v:string)=>new Prisma.Decimal(v);
function award(key:string,projectId:string){
 const source={id:'pr-'+key,lineType:'MATERIAL',materialId:'mat',materialCodeSnapshot:'M',description:'Synthetic',quantity:dec('3'),uomId:uom,wbsId:null,costCodeId:null,requiredOnSite:null,
  reviewDecision:'APPROVED',purchaseRequest:{id:'request-'+key,companyId:company,projectId,cancelledAt:null,approvalInstanceId:'approval-'+key,approvalInstance:{id:'approval-'+key,companyId:company,entityType:'PURCHASE_REQUEST',entityId:'request-'+key,approvalState:'APPROVED',completedAt:new Date() as Date|null}},material:{companyId:company,isActive:true},uom:{companyId:company,isActive:true},wbs:null,costCode:null};
 return {id:key,supplierId:supplier,supplier:{id:supplier,companyId:company,isActive:true},rfqId:'rfq-'+key,rfq:{id:'rfq-'+key,companyId:company,projectId},
 rfqLineId:'line-'+key,rfqLine:{id:'line-'+key,rfqId:'rfq-'+key,purchaseRequestLineId:source.id,purchaseRequestLine:source,lineType:'MATERIAL',uomId:uom,quantity:dec('3')},
 supplierQuotationId:'quote-'+key,supplierQuotation:{id:'quote-'+key,companyId:company,rfqId:'rfq-'+key,supplierId:supplier,currencyCode:'THB' as string|null},
 supplierQuotationLineId:'ql-'+key,supplierQuotationLine:{id:'ql-'+key,supplierQuotationId:'quote-'+key,rfqLineId:'line-'+key,uomId:uom,quantity:dec('3')},
 quantity:dec('2'),uomId:uom,uomCodeSnapshot:'EA',unitPrice:dec('10.25'),amount:dec('20.50')};
}
function fixture(){
 const awards=[award(B,projectB),award(A,projectA)], visible=[{id:projectA},{id:projectB}], calls:string[]=[];
 let reused=false,locked=true;
 const tx={$queryRaw:async(_strings:TemplateStringsArray,key:string)=>{calls.push(key);return [{acquired:locked}];},
  quotationAward:{findMany:async()=>{calls.push('awards');return awards;}},
  project:{findMany:async()=>{calls.push('projects');return visible;}},
  purchaseOrderLine:{findFirst:async()=>{calls.push('prior');return reused?{id:'prior'}:null;}}};
 const context={tx,auth:{companyId:company,permissions:['procurement.po.create']}} as unknown as Parameters<typeof resolveXpNewOrderAllocations>[0];
 const access={scopeWhere:async(_auth:unknown,client:unknown)=>{assert.equal(client,tx);return {};}} as unknown as Parameters<typeof resolveXpNewOrderAllocations>[1];
 return {awards,visible,calls,context,access,reuse:()=>{reused=true;},block:()=>{locked=false;},run:(keys=[B,A])=>resolveXpNewOrderAllocations(context,access,keys)};
}
test('distinct source allocation without a fabricated header Project or writes',async()=>{
 const f=fixture(),result=await f.run();
 assert.equal(result.projectId,null);assert.equal(result.scopeKind,'CONSOLIDATED');assert.equal(result.currencyCode,'THB');
 assert.deepEqual(result.projectIds,[projectA,projectB]);
 assert.deepEqual(result.lines.map(x=>[x.quotationAwardId,x.allocationProjectId,x.amount.toString()]),[[A,projectA,'20.5'],[B,projectB,'20.5']]);
 assert.deepEqual(f.calls,['po-award:'+A,'po-award:'+B,'awards','projects','prior']);
});
test('duplicate or malformed keys denied before locks',async()=>{const f=fixture();await assert.rejects(f.run([A,A]),ForbiddenException);await assert.rejects(f.run(['bad']),ForbiddenException);assert.equal(f.calls.length,0);});
test('partial scope and forged single Project denied without prior family lookup',async()=>{
 const f=fixture();f.visible.pop();await assert.rejects(f.run(),ForbiddenException);assert.ok(!f.calls.includes('prior'));
 const g=fixture();g.awards[0]!.rfq.projectId=projectA;await assert.rejects(g.run(),ForbiddenException);assert.ok(!g.calls.includes('prior'));
});
test('source Project, quotation, returned demand and exact amount mismatches denied',async()=>{
 for(const mutate of [
  (a:ReturnType<typeof award>)=>{a.rfqLine.purchaseRequestLine.purchaseRequest.projectId=projectA;},
  (a:ReturnType<typeof award>)=>{a.supplierQuotation.supplierId='wrong';},
  (a:ReturnType<typeof award>)=>{a.supplierQuotation.currencyCode='USD';},
  (a:ReturnType<typeof award>)=>{a.supplierQuotation.currencyCode=null;},
  (a:ReturnType<typeof award>)=>{a.rfqLine.purchaseRequestLine.reviewDecision='RETURNED';},
  (a:ReturnType<typeof award>)=>{a.rfqLine.purchaseRequestLine.purchaseRequest.approvalInstance.entityId='other-request';},
  (a:ReturnType<typeof award>)=>{a.rfqLine.purchaseRequestLine.purchaseRequest.approvalInstance.companyId='other-company';},
  (a:ReturnType<typeof award>)=>{a.rfqLine.purchaseRequestLine.purchaseRequest.approvalInstance.completedAt=null;},
  (a:ReturnType<typeof award>)=>{a.amount=dec('20.51');},
 ]){const f=fixture();mutate(f.awards[0]!);await assert.rejects(f.run(),ForbiddenException);assert.ok(!f.calls.includes('prior'));}
});
test('used award denied only after scope validation; busy lock aborts',async()=>{
 const f=fixture();f.reuse();await assert.rejects(f.run(),ForbiddenException);assert.equal(f.calls.at(-1),'prior');
 const g=fixture();g.block();await assert.rejects(g.run(),ConflictException);assert.equal(g.calls.length,1);
});

test('exact stored award amount uses full decimal capacity, not default significant-digit multiplication',async()=>{
 const f=fixture(),a=f.awards[0]!;
 a.quantity=dec('99999999999999.9999');a.unitPrice=dec('99999999999999.9999');
 a.amount=dec('9999999999999999980000000000.00000001');
 a.rfqLine.quantity=a.quantity;a.rfqLine.purchaseRequestLine.quantity=a.quantity;a.supplierQuotationLine.quantity=a.quantity;
 const result=await f.run();assert.equal(result.lines.find(l=>l.quotationAwardId===a.id)?.amount.toFixed(8),a.amount.toFixed(8));
});
function revisionFixture(){
 const line=(pid:string,consolidated:boolean)=>({allocationCompanyId:consolidated?company:null,allocationProjectId:consolidated?pid:null,
  purchaseRequestLine:{purchaseRequest:{companyId:company,projectId:pid}},rfq:{companyId:company,projectId:pid},supplierQuotation:{companyId:company,supplierId:supplier}});
 const revisions=[{id:A,companyId:company,scopeKind:'SINGLE_PROJECT',projectId:projectA as string|null,supplierId:supplier,approvalInstanceId:null as string|null,submittedAt:null as Date|null,submittedByUserId:null as string|null,cancelledAt:null as Date|null,lines:[line(projectA,false)]},
  {id:B,companyId:company,scopeKind:'CONSOLIDATED',projectId:null,supplierId:supplier,approvalInstanceId:null as string|null,submittedAt:null as Date|null,submittedByUserId:null as string|null,cancelledAt:null as Date|null,lines:[line(projectA,true),line(projectB,true)]}];
 const visible=[{id:projectA},{id:projectB}];
 const tx={purchaseOrder:{findFirst:async()=>({poNumber:'PO-1',supplierId:supplier}),findMany:async()=>revisions},project:{findMany:async()=>visible}};
 const context={tx,auth:{companyId:company}} as unknown as Parameters<typeof resolveXpAffectedRevisionScope>[0];
 const access={scopeWhere:async(_auth:unknown,client:unknown)=>{assert.equal(client,tx);return {};}} as unknown as Parameters<typeof resolveXpAffectedRevisionScope>[1];
 return {revisions,visible,run:(ids=[A,B])=>resolveXpAffectedRevisionScope(context,access,B,ids)};
}
test('revision scope union includes both legacy and consolidated source Projects',async()=>{
 const f=revisionFixture();assert.deepEqual(await f.run(),[projectA,projectB]);
 f.visible.pop();await assert.rejects(f.run(),ForbiddenException);
});
test('revision union rejects missing revision and mismatched stored allocation',async()=>{
 const f=revisionFixture();f.revisions.pop();await assert.rejects(f.run(),ForbiddenException);
 const g=revisionFixture();g.revisions[1]!.lines[0]!.allocationProjectId=projectB;await assert.rejects(g.run(),ForbiddenException);
 const k=revisionFixture();await assert.rejects(k.run([A,A,B]),ForbiddenException);
});

test('draft addition permits one newly authorized source Project but rejects supplier or prior-family collision',async()=>{
 const f=fixture();
 f.awards.splice(0,1);f.visible.splice(1,1);
 f.context.auth.permissions.push('procurement.po.edit');
 const family={id:id('8'),poNumber:'PO-1',supplierId:supplier};
 const result=await resolveXpDraftAdditionalAllocations(f.context,f.access,[A],family);
 assert.deepEqual(result.projectIds,[projectA]);
 assert.equal(result.lines[0]?.quotationAwardId,A);
 await assert.rejects(resolveXpDraftAdditionalAllocations(f.context,f.access,[A],{...family,supplierId:id('9')}),ForbiddenException);
 f.reuse();
 await assert.rejects(resolveXpDraftAdditionalAllocations(f.context,f.access,[A],family),ForbiddenException);
});

test('new nonempty incomplete draft may use one authorized Project',async()=>{
 const f=fixture();f.awards.splice(0,1);f.visible.splice(1,1);
 const result=await f.run([A]);assert.deepEqual(result.projectIds,[projectA]);assert.equal(result.lines.length,1);
});
test('revision scope allows one Project only in a genuine unsubmitted uncancelled draft',async()=>{
 const f=revisionFixture();f.revisions[1]!.lines.pop();f.visible.pop();
 assert.deepEqual(await f.run(),[projectA]);
 const r=f.revisions[1]!;
 for(const field of ['approvalInstanceId','submittedAt','submittedByUserId','cancelledAt'] as const){
  if(field==='submittedAt'||field==='cancelledAt')r[field]=new Date();else r[field]=A;
  await assert.rejects(f.run(),ForbiddenException);r[field]=null;
 }
 r.lines.pop();await assert.rejects(f.run(),ForbiddenException);
});
