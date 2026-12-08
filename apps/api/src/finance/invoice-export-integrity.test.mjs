import test from 'node:test';
import assert from 'node:assert/strict';
import {invoiceExportReconciled as check,approvedAllocationScopeMatches as scopeCheck} from './invoice-export-integrity.ts';
const d = text => ({toFixed: (...args) => {assert.equal(args.length,0);return text;}});
const row = (overrides={}) => ({id:'invoice-1',currencyCode:'THB',totalAmount:d('9007199254740993.01'),allocatedAmount:d('0.02'),outstandingAmount:d('9007199254740992.99'),allocations:[{allocatedAmount:d('0.01')},{allocatedAmount:d('0.01')}],...overrides});
test('exact invoice arithmetic, mixed historical currencies, zero invoices and empty exports',()=>{
 assert.equal(check([row(),row({id:'invoice-2',currencyCode:'USD',totalAmount:d('1.25'),allocatedAmount:d('1.25'),outstandingAmount:d('0'),allocations:[{allocatedAmount:d('1.25')}]}),row({id:'invoice-3',totalAmount:d('0'),allocatedAmount:d('0'),outstandingAmount:d('0'),allocations:[]})]),true);
 assert.equal(check([]),true);
});
test('one-satang drift, fractional satang, invalid currency and duplicates hold',()=>{
 for(const change of [{outstandingAmount:d('9007199254740992.98')},{totalAmount:d('9007199254740993.011')},{currencyCode:'thb'},{totalAmount:d('1e3')},{id:''}])assert.equal(check([row(change)]),false);
 assert.equal(check([row(),row()]),false);
});
test('overallocated invoice, missing trace and netted negative or zero allocations hold',()=>{
 for(const change of [{totalAmount:d('0.01'),outstandingAmount:d('-0.01')},{allocations:[]},{allocations:[{allocatedAmount:d('0.03')},{allocatedAmount:d('-0.01')}]},{allocations:[{allocatedAmount:d('0.02')},{allocatedAmount:d('0')}]},{allocations:[{allocatedAmount:d('0.0201')}]}])assert.equal(check([row(change)]),false);
});

const scope={id:'I',companyId:'C',projectId:'P',counterpartyId:'U',currencyCode:'USD',direction:'OUTBOUND'};
const allocation=(changes={})=>({id:'A',invoiceId:'I',payment:{id:'PAY',companyId:'C',projectId:'P',counterpartyId:'U',currencyCode:'USD',paymentDirection:'OUTBOUND',state:'APPROVED',cancelledAt:null,...changes}});
test('scoped approved balance accepts historical currencies, no allocation and multiple distinct allocations',()=>{
 assert.equal(scopeCheck(scope,[]),true);
 assert.equal(scopeCheck(scope,[allocation(),{...allocation(),id:'B'}]),true);
 assert.equal(scopeCheck({...scope,direction:'INBOUND'},[allocation({paymentDirection:'INBOUND'})]),true);
});
test('approved balance rejects foreign scope, wrong target, duplicates, wrong currency/direction and cancelled/non-approved payment',()=>{
 for(const change of [{companyId:'OTHER'},{projectId:'OTHER'},{counterpartyId:null},{counterpartyId:'OTHER'},{currencyCode:'THB'},{paymentDirection:'INBOUND'},{state:'DRAFT'},{state:'SUBMITTED'},{cancelledAt:new Date()},{id:''}])assert.equal(scopeCheck(scope,[allocation(change)]),false);
 assert.equal(scopeCheck(scope,[{...allocation(),invoiceId:'OTHER'}]),false);
 assert.equal(scopeCheck(scope,[allocation(),allocation()]),false);
 assert.equal(scopeCheck(scope,[{...allocation(),id:''}]),false);
});
