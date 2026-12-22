import test from 'node:test';
import assert from 'node:assert/strict';
import {validRetainedXpAllocation as valid} from './xp-budget-retained-allocation.ts';
const d=text=>({toFixed:()=>text});
const source=()=>({
 allocationCompanyId:'c',allocationProjectId:'p',purchaseRequestLineId:'pr',rfqId:'rfq',rfqLineId:'rl',
 supplierQuotationId:'q',supplierQuotationLineId:'ql',quotationAwardId:'a',uomId:'u',
 quantity:d('7.0001'),unitPrice:d('12'),amount:d('84.0012'),wbsId:'w',costCodeId:'cc',
 purchaseRequestLine:{id:'pr',uomId:'u',quantity:d('10'),purchaseRequest:{companyId:'c',projectId:'p'},rfqLines:[
  {id:'rl',rfqId:'rfq',uomId:'u',quantity:d('10'),rfq:{id:'rfq',companyId:'c',projectId:'p'},
   award:{id:'a',rfqLineId:'rl',rfqId:'rfq',uomId:'u',quantity:d('10')}}]},
 rfq:{id:'rfq',companyId:'c',projectId:'p'},rfqLine:{id:'rl',rfqId:'rfq',purchaseRequestLineId:'pr',uomId:'u',quantity:d('10')},
 supplierQuotation:{id:'q',companyId:'c',rfqId:'rfq',supplierId:'s',currencyCode:'THB'},
 supplierQuotationLine:{id:'ql',supplierQuotationId:'q',rfqLineId:'rl',uomId:'u',quantity:d('10')},
 quotationAward:{id:'a',supplierId:'s',rfqId:'rfq',rfqLineId:'rl',supplierQuotationId:'q',supplierQuotationLineId:'ql',uomId:'u',quantity:d('10')},
 wbs:{projectId:'p'},costCode:{companyId:'c'}
});
test('exact eight-decimal allocation conserves quantity times price',()=>{
 const l=source();assert.equal(valid('c','s',l),true);
 l.amount=d('84.00120001');assert.equal(valid('c','s',l),false);
});
test('foreign demand, award, quote, currency, UOM or category is denied',()=>{
 for(const change of [
  x=>x.purchaseRequestLine.purchaseRequest.companyId='foreign',
  x=>x.rfq.projectId='other',x=>x.rfqLine.purchaseRequestLineId='other',
  x=>x.quotationAward.supplierQuotationLineId='other',
  x=>x.supplierQuotation.supplierId='other',x=>x.supplierQuotation.currencyCode='SGD',
  x=>x.supplierQuotationLine.uomId='other',x=>x.wbs.projectId='other',
  x=>x.costCode.companyId='foreign',x=>x.wbsId=null,
 ]){const l=source();change(l);assert.equal(valid('c','s',l),false);}
});
test('non-finite amounts, excess quantity, precision overflow and negative cost are denied',()=>{
 for(const change of [
  x=>x.amount=d('NaN'),x=>x.unitPrice=d('-12'),x=>x.quantity=d('0'),
  x=>x.quotationAward.quantity=d('7'),x=>x.rfqLine.quantity=d('7'),
  x=>x.quantity=d('7.00011'),x=>x.amount=d('84.001200001')
 ]){const l=source();change(l);assert.equal(valid('c','s',l),false);}
});

test('retained demand reconciles split awards exactly, holds excessive and missing aggregate evidence',()=>{
 const l=source(),row=l.purchaseRequestLine.rfqLines[0];
 l.purchaseRequestLine.quantity=d('12.0001');
 const second={id:'rl2',rfqId:'rfq2',uomId:'u',quantity:d('2.0001'),rfq:{id:'rfq2',companyId:'c',projectId:'p'},
  award:{id:'a2',rfqLineId:'rl2',rfqId:'rfq2',uomId:'u',quantity:d('2.0001')}};
 l.purchaseRequestLine.rfqLines.push(second);
 assert.equal(valid('c','s',l),true);
 l.purchaseRequestLine.quantity=d('12');assert.equal(valid('c','s',l),false);
 l.purchaseRequestLine.quantity=d('12.0001');
 second.award.id='a';assert.equal(valid('c','s',l),false);
 second.award.id='a2';second.rfq.projectId='foreign';assert.equal(valid('c','s',l),false);
 second.rfq.projectId='p';row.award=null;assert.equal(valid('c','s',l),false);
});

test('retained demand requires explicit selected award evidence, even for an otherwise valid source',()=>{
 for(const change of [
  x=>delete x.purchaseRequestLine.rfqLines,
  x=>x.purchaseRequestLine.rfqLines=[],
  x=>x.purchaseRequestLine.rfqLines[0].award=null,
  x=>x.purchaseRequestLine.rfqLines[0].rfq.companyId='foreign',
 ]){const l=source();change(l);assert.equal(valid('c','s',l),false);}
});
