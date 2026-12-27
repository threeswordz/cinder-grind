import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {closeReviewDigest} from '../../dist/accounting/ledger-book-close-review.js';
const facts={periodOver:true,earlierOpen:0,movementsWaiting:0,movementsHeld:0,paymentsUnposted:0,invoicesUnposted:0,draftsUnposted:0,balanced:true,openingMissing:false,bankMonthsChecked:1,bankMonthsUnchecked:0};
const period={id:'PERIOD',startDate:new Date('2026-01-01'),endDate:new Date('2026-01-31'),closedAt:null};
const a={accountId:'a',code:'1000',name:'Bank',accountType:'ASSET',isActive:true,opening:'100.00',debit:'0.00',credit:'0.00',closing:'100.00'};
const b={...a,accountId:'b',code:'2000',name:'Payable',accountType:'LIABILITY',opening:'-100.00',closing:'-100.00'};
const input={companyId:'COMPANY',period,facts,rows:[a,b],journalFingerprint:'a'.repeat(64),bankFingerprint:'b'.repeat(64)};
const digest=(over={})=>closeReviewDigest({...input,...over});
const predecessor=rows=>createHash('sha256').update(JSON.stringify([period.id,facts,rows.map(row=>[row.accountId,row.opening,row.debit,row.credit])])).digest('hex');
test('old review collides when an included account stops; new digest binds the displayed state and metadata',()=>{
 const inactive=[{...a,isActive:false},b];
 assert.equal(predecessor(input.rows),predecessor(inactive),'reproduce exact predecessor review collision');
 assert.notEqual(digest(),digest({rows:inactive}));
 for(const change of [{name:'Different'},{code:'9999'},{accountType:'REVENUE'},{closing:'100.01'}])assert.notEqual(digest(),digest({rows:[{...a,...change},b]}));
});
test('same numerical facts with different journal or bank membership cannot reuse the review',()=>{
 for(const change of [{journalFingerprint:'c'.repeat(64)},{bankFingerprint:'d'.repeat(64)},{companyId:'OTHER'},{period:{...period,id:'NEXT'}},{period:{...period,endDate:new Date('2026-02-01')}},{period:{...period,closedAt:new Date('2026-02-02')}},{facts:{...facts,bankMonthsUnchecked:1}}])assert.notEqual(digest(),digest(change));
});
test('order-independent row identity, fixed fact fields, and no ambiguous or missing evidence',()=>{
 assert.equal(digest(),digest({rows:[b,a],facts:Object.fromEntries(Object.entries(facts).reverse())}));
 for(const change of [{journalFingerprint:'a'.repeat(64)+'\n'},{bankFingerprint:undefined},{journalFingerprint:'A'.repeat(64)},{rows:[a,a]}])assert.throws(()=>digest(change),/LEDGER_CLOSE_EVIDENCE_INVALID/);
});
