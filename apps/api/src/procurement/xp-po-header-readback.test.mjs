import test from 'node:test';
import assert from 'node:assert/strict';
import {matchesXpPoDraftHeader,matchesXpPoRevisionHeader} from './xp-po-header-readback.ts';
const decimal=n=>({n:BigInt(n),eq(other){return this.n===other.n;}});
const date=n=>new Date(n);
const source={id:'order',companyId:'company',projectId:null,scopeKind:'CONSOLIDATED',supplierId:'supplier',poNumber:'PO-1',displayNumber:'PO-S-1',supplierShortNameSnapshot:'S',currencyCode:'THB',revisionNo:0,previousRevisionId:null,revisionReason:null,remarks:'old',deliveryLocation:'site',deliveryContact:'contact',deliveryTerms:'terms',paymentTerms:'net',creditTerms:null,discountAmount:decimal(100),freightAmount:null,additionalChargeAmount:decimal(0),vatRatePercent:decimal(700),supplierQuoteExceptionReason:null,approvalInstanceId:null,createdByUserId:'maker',submittedByUserId:null,cancelledByUserId:null,createdAt:date(100),updatedAt:date(200),submittedAt:null,cancelledAt:null,cancellationReason:null};
const patch={remarks:null,freightAmount:decimal(123),discountAmount:decimal(200)};
const observed={...source,...patch,discountAmount:decimal(200),freightAmount:decimal(123),updatedAt:date(201)};
const draft=(row,p=patch,at=date(201))=>matchesXpPoDraftHeader(source,p,row,at);
test('draft header exact values including null, zero and detached decimals',()=>{
 assert.equal(draft(observed),true);
 assert.equal(draft({...source,updatedAt:date(201)},{}),true);
 assert.equal(draft({...observed,discountAmount:decimal(201)}),false);
 assert.equal(draft({...observed,additionalChargeAmount:null}),false);
 assert.equal(draft({...observed,remarks:''}),false);
 assert.equal(draft({...observed,freightAmount:null}),false);
});
test('draft header rejects untouched scalar or identity drift',()=>{
 for(const [key,value] of Object.entries({id:'other',companyId:'other',projectId:'project',scopeKind:'SINGLE_PROJECT',supplierId:'other',poNumber:'PO-2',displayNumber:null,supplierShortNameSnapshot:null,currencyCode:'USD',revisionNo:1,previousRevisionId:'other',revisionReason:'other',deliveryLocation:null,deliveryContact:null,deliveryTerms:null,paymentTerms:null,creditTerms:'other',supplierQuoteExceptionReason:'other',approvalInstanceId:'approval',createdByUserId:'other',submittedByUserId:'other',cancelledByUserId:'other',cancellationReason:'other'}))assert.equal(draft({...observed,[key]:value}),false,key);
});
test('draft header rejects missing row and changed creation, submission, cancellation or edit version',()=>{
 assert.equal(draft(null),false);
 for(const key of ['createdAt','updatedAt','submittedAt','cancelledAt'])assert.equal(draft({...observed,[key]:date(300)}),false,key);
 assert.equal(draft({...observed,updatedAt:date(200)},patch,date(200)),false);
 assert.equal(draft({...observed,updatedAt:date(NaN)},patch,date(NaN)),false);
});
const predecessor={...source,approvalInstanceId:'old-approval',submittedByUserId:'old-maker',submittedAt:date(190)};
const successor={...source,id:'successor',revisionNo:1,previousRevisionId:'order',revisionReason:'correct',createdByUserId:'new-maker',createdAt:date(400),updatedAt:date(401)};
const revision=row=>matchesXpPoRevisionHeader(predecessor,row,'successor','new-maker','correct');
test('revision header copies exact commercial fields but clears prior workflow state',()=>{
 assert.equal(revision({...successor,discountAmount:decimal(100)}),true);
 for(const [key,value] of Object.entries({id:'order',revisionNo:2,previousRevisionId:'other',revisionReason:'other',createdByUserId:'maker',approvalInstanceId:'old-approval',submittedByUserId:'old-maker',submittedAt:date(190),cancelledByUserId:'other',cancelledAt:date(191),cancellationReason:'other',supplierId:'other',freightAmount:decimal(0),vatRatePercent:decimal(701),remarks:null,companyId:'other',createdAt:date(NaN),updatedAt:null}))assert.equal(revision({...successor,[key]:value}),false,key);
 assert.equal(revision(null),false);
});
