import test from 'node:test';
import assert from 'node:assert/strict';
import {readSelectedPaymentSnapshot as read,prepareDisposableBankExceptionHandoff as prepare} from './bank-disposable-snapshot.mjs';
const identity='d'.repeat(32),id='aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa',projectId='bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb',companyId='cccccccc-cccc-4ccc-cccc-cccccccccccc';
const payload={companyCode:'SYN_COMPANY',accountCode:'SYN_BANK',currency:'THB',projectId,fromDate:'2026-12-01',toDate:'2026-12-02',bankCsv:'id,date,direction,satang,reference\nB1,2026-12-01,INBOUND,100,R1\n',paymentIds:[id]};
const fixture=(reference='R2')=>({$executeRaw:async()=>{},$queryRaw:async()=>[{db:'data_intake_'+identity,address:'127.0.0.1',identity}],company:{findFirst:async()=>({id:companyId})},project:{findFirst:async()=>({id:projectId})},payment:{findMany:async()=>[{id,companyId,projectId,paymentDate:new Date('2026-12-01T00:00:00Z'),paymentDirection:'INBOUND',amount:{toFixed:()=> '1.00'},currencyCode:'THB',reference,state:'APPROVED',cancelledAt:null}]}});
test('fresh selected snapshot binds handoff without accepting caller-supplied rows',async()=>{
 const initial=await read(fixture(),payload,identity);assert.equal(initial.status,'SYNTHETIC_CANDIDATE_EXCEPTIONS');
 const review={sourceFingerprint:initial.sourceFingerprint,referrals:[{side:'bank',row:1},{side:'payments',row:1}]};
 const result=await read(fixture(),payload,identity,initial.snapshotFingerprint,{review});
 assert.equal(result.status,'SYNTHETIC_HANDOFF_PREPARED');assert.equal(result.pinStatus,'MATCHED');assert.equal(result.pendingCount,0);assert.equal(result.closeAuthorized,false);assert.equal(result.accountAssignmentVerified,false);
 assert.equal((await read(fixture('R1'),payload,identity,initial.snapshotFingerprint,{review})).issues[0].code,'BANK_SNAPSHOT_PIN_MISMATCH');
 assert.equal((await read(fixture(),payload,identity,undefined,{review})).issues[0].code,'BANK_HANDOFF_PIN_REQUIRED');
 assert.equal((await prepare({payload,identity,expectedFingerprint:undefined})).issues[0].code,'BANK_HANDOFF_PIN_REQUIRED');
});
test('exception handoff retains the verified arithmetic check with the exact snapshot', async () => {
 const withBalances = {...payload, statementBalances: {openingSatang: '-20', closingSatang: '80'}};
 const initial = await read(fixture(), withBalances, identity);
 const review = {sourceFingerprint: initial.sourceFingerprint, referrals: [{side: 'bank', row: 1}, {side: 'payments', row: 1}]};
 const result = await read(fixture(), withBalances, identity, initial.snapshotFingerprint, {review});
 assert.equal(result.status, 'SYNTHETIC_HANDOFF_PREPARED');
 assert.equal(result.balanceControlStatus, 'MATCHED');
 assert.equal(result.statementCompletenessVerified, false);
 assert.equal(result.closeAuthorized, false);
 assert.equal((await read(fixture(), payload, identity, initial.snapshotFingerprint, {review})).issues[0].code, 'BANK_SNAPSHOT_PIN_MISMATCH');
});
