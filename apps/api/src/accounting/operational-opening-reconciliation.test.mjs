import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
const hook=registerHooks({resolve(s,c,n){if(c.parentURL?.includes('/accounting/')&&['./ledger-contract','./operational-gl-policy'].includes(s))return n(s+'.ts',c);return n(s,c);}});
const {reconcileRecordedOpening}=await import('./operational-opening-reconciliation.ts');hook.deregister();
const id=n=>'00000000-0000-0000-0000-'+String(n).padStart(12,'0');
const rows=(d,c)=>[{accountId:id(8),code:'A',name:'Cash',accountType:'ASSET',debit:d,credit:c},{accountId:id(9),code:'B',name:'Payable',accountType:'LIABILITY',debit:c,credit:d}];
function review(n,from,through,dr,cr,total,held=0,closed=true){
 return {scope:{companyId:id(1),periodId:id(n),from,through,closedAt:closed?'2026-12-01T00:00:00.000Z':null},reviewPin:String(n).repeat(64),counts:{unpostedPayments:1,unpostedDrafts:0},ledgerMovement:{censusPin:'a'.repeat(64),recordedJournalCensusReconciled:true,openingBalancesVerified:false,fullLedgerComplete:false,journalCount:1+held,admittedJournalCount:1,heldSealedJournalCount:held,heldUnsealedJournalCount:0,rows:rows(dr,cr),totalDebit:total,totalCredit:total}};
}
const jan=review(2,'2026-01-01','2026-01-31','90071992547409.93','0.00','90071992547409.93',1);
const mar=review(3,'2026-03-01','2026-03-31','0.00','0.02','0.02',0,false);
const apr=review(4,'2026-04-01','2026-04-30','0.00','90071992547409.90','90071992547409.90');
const groups=[{periodId:id(2),journalCount:2},{periodId:id(3),journalCount:1}];
test('corroborated historical gross and exact net rollforward across periods, gap and held sources',()=>{
 const o=reconcileRecordedOpening(apr,[mar,jan],groups).openingReconciliation;
 assert.equal(o.priorDebit,'90071992547409.95');assert.equal(o.openingDebit,'90071992547409.91');assert.equal(o.endingDebit,'0.01');
 assert.equal(o.rows[0].endingDebit,'0.01');assert.equal(o.rows[1].endingCredit,'0.01');assert.equal(o.gapWindows,1);assert.equal(o.openPeriods,1);assert.equal(o.heldJournalCount,1);
 assert.equal(o.openingBalancesVerified,false);assert.equal(o.initialBalanceVerified,false);assert.equal(o.financialYearRolloverApplied,false);
 assert.equal(o.openingPin,reconcileRecordedOpening(apr,[jan,mar],[...groups].reverse()).openingReconciliation.openingPin);
});
test('history must exactly match independently grouped pre-cutoff population and non-overlap',()=>{
 for(const g of [[],groups.slice(1),[...groups,groups[0]],[...groups,{periodId:id(99),journalCount:1}],[{...groups[0],journalCount:1},groups[1]]])assert.throws(()=>reconcileRecordedOpening(apr,[jan,mar],g),/HOLD/);
 assert.throws(()=>reconcileRecordedOpening(apr,[jan,{...mar,scope:{...mar.scope,from:'2026-01-31'}}],groups),/HOLD/);
 assert.throws(()=>reconcileRecordedOpening(apr,[jan,{...mar,scope:{...mar.scope,companyId:id(99)}}],groups),/HOLD/);
 assert.throws(()=>reconcileRecordedOpening(apr,[jan,{...mar,ledgerMovement:{...mar.ledgerMovement,rows:rows('0.00','0.03')}}],groups),/HOLD/);
});
test('first recorded period is not a verified zero opening and historical pin drift invalidates close pin',()=>{
 const r=reconcileRecordedOpening(jan,[],[]);assert.equal(r.openingReconciliation.priorPeriodCount,0);assert.equal(r.openingReconciliation.openingDebit,'0.00');assert.equal(r.openingReconciliation.initialBalanceVerified,false);
 const a=reconcileRecordedOpening(apr,[jan,mar],groups),b=reconcileRecordedOpening(apr,[{...jan,reviewPin:'9'.repeat(64)},mar],groups);assert.notEqual(a.reviewPin,b.reviewPin);
});
