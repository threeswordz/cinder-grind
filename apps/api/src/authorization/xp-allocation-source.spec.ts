import assert from 'node:assert/strict';
import test from 'node:test';
import {Prisma} from '@prisma/client';
import {ConflictException,ForbiddenException} from '@nestjs/common';
import {resolveXpNewOrderAllocations} from './xp-allocation-source';
const id=(n:string)=>n.repeat(8)+'-'+n.repeat(4)+'-4'+n.repeat(3)+'-8'+n.repeat(3)+'-'+n.repeat(12);
const A=id('1'),B=id('2'),company=id('3'),supplier=id('4'),projectA=id('5'),projectB=id('6'),uom=id('7');
const dec=(v:string)=>new Prisma.Decimal(v);
function award(key:string,projectId:string){
 const source={id:'pr-'+key,lineType:'MATERIAL',materialId:'mat',materialCodeSnapshot:'M',description:'Synthetic',quantity:dec('3'),uomId:uom,wbsId:null,costCodeId:null,requiredOnSite:null,
  reviewDecision:'APPROVED',purchaseRequest:{companyId:company,projectId,cancelledAt:null,approvalInstance:{approvalState:'APPROVED'}},material:{companyId:company,isActive:true},uom:{companyId:company,isActive:true},wbs:null,costCode:null};
 return {id:key,supplierId:supplier,supplier:{id:supplier,companyId:company,isActive:true},rfqId:'rfq-'+key,rfq:{id:'rfq-'+key,companyId:company,projectId},
 rfqLineId:'line-'+key,rfqLine:{id:'line-'+key,rfqId:'rfq-'+key,purchaseRequestLineId:source.id,purchaseRequestLine:source,lineType:'MATERIAL',uomId:uom,quantity:dec('3')},
 supplierQuotationId:'quote-'+key,supplierQuotation:{id:'quote-'+key,companyId:company,rfqId:'rfq-'+key,supplierId:supplier},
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
 assert.equal(result.projectId,null);assert.equal(result.scopeKind,'CONSOLIDATED');
 assert.deepEqual(result.projectIds,[projectA,projectB]);
 assert.deepEqual(result.lines.map(x=>[x.quotationAwardId,x.allocationProjectId,x.amount.toString()]),[[A,projectA,'20.5'],[B,projectB,'20.5']]);
 assert.deepEqual(f.calls,['po-award:'+A,'po-award:'+B,'awards','projects','prior']);
});
test('duplicate or malformed keys denied before locks',async()=>{const f=fixture();await assert.rejects(f.run([A,A]),ForbiddenException);await assert.rejects(f.run(['bad']),ForbiddenException);assert.equal(f.calls.length,0);});
test('single Project and partial scope denied without prior family lookup',async()=>{
 const f=fixture();f.visible.pop();await assert.rejects(f.run(),ForbiddenException);assert.ok(!f.calls.includes('prior'));
 const g=fixture();g.awards[0]!.rfq.projectId=projectA;await assert.rejects(g.run(),ForbiddenException);assert.ok(!g.calls.includes('prior'));
});
test('source Project, quotation, returned demand and exact amount mismatches denied',async()=>{
 for(const mutate of [
  (a:ReturnType<typeof award>)=>{a.rfqLine.purchaseRequestLine.purchaseRequest.projectId=projectA;},
  (a:ReturnType<typeof award>)=>{a.supplierQuotation.supplierId='wrong';},
  (a:ReturnType<typeof award>)=>{a.rfqLine.purchaseRequestLine.reviewDecision='RETURNED';},
  (a:ReturnType<typeof award>)=>{a.amount=dec('20.51');},
 ]){const f=fixture();mutate(f.awards[0]!);await assert.rejects(f.run(),ForbiddenException);assert.ok(!f.calls.includes('prior'));}
});
test('used award denied only after scope validation; busy lock aborts',async()=>{
 const f=fixture();f.reuse();await assert.rejects(f.run(),ForbiddenException);assert.equal(f.calls.at(-1),'prior');
 const g=fixture();g.block();await assert.rejects(g.run(),ConflictException);assert.equal(g.calls.length,1);
});
