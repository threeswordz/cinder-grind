import assert from 'node:assert/strict';
import test from 'node:test';
import {registerHooks} from 'node:module';
const hook=registerHooks({resolve(specifier,context,next){if(context.parentURL?.includes('/accounting/')&&['./ledger-contract','./operational-gl-policy','./operational-invoice-close','./operational-invoice-rule','./operational-invoice-vat'].includes(specifier))return next(specifier+'.ts',context);return next(specifier,context);}});
const {reconcileLedgerCensus,attachOperationalLedgerMovement}=await import('./operational-ledger-census.ts');hook.deregister();
const id=n=>'00000000-0000-0000-0000-'+String(n).padStart(12,'0'),scope={companyId:id(1),periodId:id(2),from:'2026-01-01',through:'2026-01-31'};
const accounts=[{id:id(3),companyId:scope.companyId,code:'A',name:'Cash',accountType:'ASSET'},{id:id(4),companyId:scope.companyId,code:'B',name:'Liability',accountType:'LIABILITY'},{id:id(5),companyId:scope.companyId,code:'C',name:'Held',accountType:'EXPENSE'}];
const journal=(n,sourceType,value,account=3,sealed=true)=>{const j={id:id(n),...scope,sourceType,postingDate:new Date('2026-01-03Z'),sealedAt:sealed?new Date('2026-01-04Z'):null};return {...j,lines:[{id:id(n+100),companyId:scope.companyId,journalId:j.id,accountId:id(account),side:'DEBIT',amountSatang:value},{id:id(n+101),companyId:scope.companyId,journalId:j.id,accountId:id(4),side:'CREDIT',amountSatang:value}]};};
const p=journal(10,'OPERATIONAL_PAYMENT_APPROVED',9007199254740993n),i=journal(20,'OPERATIONAL_INVOICE_ACCRUAL',7n),h=journal(30,'UNKNOWN_PRIVATE_SOURCE',432100n,5),u=journal(40,'UNKNOWN_UNSEALED',16n,5,false);
const groups=js=>js.flatMap(j=>j.lines.length?j.lines.map(l=>({journalId:j.id,companyId:j.companyId,periodId:j.periodId,postingDate:j.postingDate.toISOString().slice(0,10),sourceType:j.sourceType,sealed:!!j.sealedAt,accountId:l.accountId,side:l.side,lineCount:1,amountSatang:l.amountSatang.toString()})):[{journalId:j.id,companyId:j.companyId,periodId:j.periodId,postingDate:j.postingDate.toISOString().slice(0,10),sourceType:j.sourceType,sealed:!!j.sealedAt,accountId:null,side:null,lineCount:0,amountSatang:'0'}]);
test('independent header/account-side groups reconcile admitted high value movements, privately count other journals',()=>{
 const js=[p,i,h,u],g=groups(js),r=reconcileLedgerCensus(scope,js,accounts,g);
 assert.equal(r.totalDebit,'90071992547410.00');assert.equal(r.totalCredit,r.totalDebit);assert.equal(r.admittedJournalCount,2);assert.equal(r.heldSealedJournalCount,1);assert.equal(r.heldUnsealedJournalCount,1);assert.equal(r.heldLineCount,4);
 assert.ok(!JSON.stringify(r).includes('4321.00'));assert.ok(!r.rows.some(a=>a.accountId===id(5)));
 assert.equal(r.openingBalancesVerified,false);assert.equal(r.fullLedgerComplete,false);assert.equal(r.censusPin,reconcileLedgerCensus(scope,[...js].reverse(),accounts,[...g].reverse()).censusPin);
});
test('omitted, duplicate, wrong-period/date, foreign or changed independent journal groups hold',()=>{
 const js=[p,i],g=groups(js);for(const bad of [g.slice(1),[...g.slice(1),g[1]],[{...g[0],periodId:id(99)},...g.slice(1)],[{...g[0],postingDate:'2026-02-01'},...g.slice(1)],[{...g[0],companyId:id(90)},...g.slice(1)],[{...g[0],lineCount:2},...g.slice(1)],[{...g[0],amountSatang:'9007199254740994'},...g.slice(1)], [...g,{...g[0],journalId:id(99)}]])assert.throws(()=>reconcileLedgerCensus(scope,js,accounts,bad),/HOLD/);
 assert.throws(()=>reconcileLedgerCensus(scope,[{...p,periodId:id(99)}],accounts,groups([p])),/HOLD/);
 assert.throws(()=>reconcileLedgerCensus(scope,[{...p,lines:[{...p.lines[0],companyId:id(99)},p.lines[1]]}],accounts,groups([p])),/HOLD/);
});
test('empty unsealed header is counted, not admitted; repeated same account groups conserve count and sum',()=>{
 const empty={...u,lines:[]},r=reconcileLedgerCensus(scope,[empty],accounts,groups([empty]));assert.equal(r.journalCount,1);assert.equal(r.heldUnsealedJournalCount,1);assert.equal(r.lineCount,0);
 const both={...p,lines:[{...p.lines[0],amountSatang:9007199254740992n},{...p.lines[0],id:id(400),amountSatang:1n},p.lines[1]]};
 const g=groups([p]);g[0].lineCount=2;assert.equal(reconcileLedgerCensus(scope,[both],accounts,g).admittedLineCount,3);
 assert.throws(()=>reconcileLedgerCensus(scope,[{...empty,sealedAt:new Date()}],accounts,groups([{...empty,sealedAt:new Date()}])),/HOLD/);
});
test('close source reconciliation must match independently corroborated movement totals and counts',()=>{
 const r=reconcileLedgerCensus(scope,[p,i,h,u],accounts,groups([p,i,h,u]));
 const close={counts:{paymentJournals:1,invoiceJournals:1,otherJournals:2,unsealedJournals:1},paymentMovement:{totalDebit:'90071992547409.93',totalCredit:'90071992547409.93'},invoiceMovement:{totalDebit:'0.07',totalCredit:'0.07'},reviewPin:'a'.repeat(64)};
 assert.notEqual(attachOperationalLedgerMovement(close,r).reviewPin,close.reviewPin);
 assert.throws(()=>attachOperationalLedgerMovement({...close,paymentMovement:{...close.paymentMovement,totalDebit:'0.00'}},r),/HOLD/);
 assert.throws(()=>attachOperationalLedgerMovement({...close,counts:{...close.counts,otherJournals:1}},r),/HOLD/);
});
