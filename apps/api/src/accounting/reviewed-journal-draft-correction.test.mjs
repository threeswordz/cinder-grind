import {test} from 'node:test';
import assert from 'node:assert/strict';
import {reconcileReviewedDraftCorrection as reconcile,reviewedDraftProjectIds} from './reviewed-journal-draft-correction.ts';
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const oldPin='a'.repeat(64),newPin='b'.repeat(64);
const pair=(amount,projectId=null)=>[{accountId:id(7),projectId,side:'DEBIT',amount},{accountId:id(8),projectId:null,side:'CREDIT',amount}];
const draft=(period,version,lines)=>({id:id(period*10+version),periodId:id(period),sourceEventKey:'SYNTHETIC:'+id(period),version,lines});
const compare=(before,after)=>reconcile(before,after,oldPin,newPin);
test('asset correction independently offsets +1 and -1 THB across two periods, no duplicate expense basis',()=>{
 const first=compare(draft(1,1,pair('12.00')),draft(1,2,pair('13.00')));
 const second=compare(draft(2,1,pair('88.00')),draft(2,2,pair('87.00')));
 assert.equal(first.previousDebitSatang,'1200');assert.equal(first.replacementDebitSatang,'1300');
 assert.equal(second.previousDebitSatang,'8800');assert.equal(second.replacementDebitSatang,'8700');
 assert.deepEqual(first.offsets,[{accountId:id(7),projectId:null,side:'DEBIT',amountSatang:'100'},{accountId:id(8),projectId:null,side:'CREDIT',amountSatang:'100'}]);
 assert.deepEqual(second.offsets,first.offsets.map(row=>({...row,side:row.side==='DEBIT'?'CREDIT':'DEBIT'})));
 assert.equal(BigInt(first.basisDeltaSatang)+BigInt(second.basisDeltaSatang),0n);
 assert.deepEqual(compare(draft(1,1,pair('12.00')),draft(1,2,pair('13.00'))),first);
 assert.equal(first.postingAuthorized,false);assert.equal(first.journalPosted,false);
});
test('payroll aggregate-only 120.01 to 132.35 THB comparison matches project change with credit offset',()=>{
 const before=draft(3,1,pair('120.01'));
 const after=draft(3,2,[...pair('120.01'),...pair('12.34',id(9))]);
 const receipt=compare(before,after);
 assert.deepEqual(receipt.offsets,[{accountId:id(7),projectId:id(9),side:'DEBIT',amountSatang:'1234'},{accountId:id(8),projectId:null,side:'CREDIT',amountSatang:'1234'}]);
 assert.equal(receipt.offsetDebitSatang,'1234');assert.equal(receipt.offsetCreditSatang,'1234');
 assert.equal(receipt.basisDeltaSatang,'1234');assert.deepEqual(reviewedDraftProjectIds(after.lines),[id(9)]);
 assert.equal(receipt.previousDraftId,before.id);assert.equal(receipt.replacementDraftId,after.id);
 assert.match(receipt.correctionPin,/^[a-f0-9]{64}$/);
 assert.notEqual(reconcile(before,after,oldPin,'c'.repeat(64)).correctionPin,receipt.correctionPin);
});
test('unchanged net is zero, changed account/project offsets remain separate and balanced',()=>{
 const before=draft(3,1,pair('90071992547409.93',id(9)));
 const unchanged=compare(before,draft(3,2,pair('90071992547409.93',id(9))));
 assert.deepEqual(unchanged.offsets,[]);assert.equal(unchanged.offsetDebitSatang,'0');
 const remapped=compare(before,draft(3,2,pair('90071992547409.93',id(10))));
 assert.equal(remapped.basisDeltaSatang,'0');assert.equal(remapped.offsetDebitSatang,'9007199254740993');
 assert.equal(remapped.offsetCreditSatang,remapped.offsetDebitSatang);
 assert.deepEqual(remapped.offsets.map(({projectId,side})=>[projectId,side]),[[id(9),'CREDIT'],[id(10),'DEBIT']]);
});
test('unpaired, stale, wrong source, invalid row, and conflicting pins fail closed',()=>{
 const before=draft(3,1,pair('120.01')),valid=draft(3,2,pair('132.35'));
 for(const after of [{...valid,id:before.id},{...valid,periodId:id(4)},{...valid,version:3},
  {...valid,sourceEventKey:'SYNTHETIC:'+id(5)}, {...valid,lines:pair('0.00')},
  {...valid,lines:pair('1.001')},{...valid,lines:[valid.lines[0]]},
  {...valid,lines:[valid.lines[0],{...valid.lines[1],amount:'132.34'}]},
  {...valid,lines:[{...valid.lines[0],workerId:id(4)},valid.lines[1]]}])
   assert.throws(()=>compare(before,after),/CORRECTION_HOLD/);
 assert.throws(()=>reconcile(before,valid,oldPin,oldPin),/CORRECTION_HOLD/);
 assert.throws(()=>reconcile(before,valid,'bad',newPin),/CORRECTION_HOLD/);
});
