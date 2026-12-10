import test from 'node:test';
import assert from 'node:assert/strict';
import {readSelectedPaymentSnapshot as read,reconcileDisposableBankStatement as run} from './bank-disposable-snapshot.mjs';
const id='aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa',projectId='bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb',companyId='cccccccc-cccc-4ccc-cccc-cccccccccccc',identity='d'.repeat(32);
const payload=()=>({companyCode:'SYN_COMPANY',accountCode:'SYN_BANK',currency:'THB',projectId,fromDate:'2026-12-01',toDate:'2026-12-02',bankCsv:'id,date,direction,satang,reference\nB1,2026-12-01,INBOUND,9007199254740993,R1\n',paymentIds:[id]});
const row=(extra={})=>({id,companyId,projectId,paymentDate:new Date('2026-12-01T00:00:00Z'),paymentDirection:'INBOUND',amount:{toFixed:()=> '90071992547409.93'},currencyCode:'THB',reference:'R1',state:'APPROVED',cancelledAt:null,...extra});
function fixture(rows=[row()],proof={db:'data_intake_'+identity,address:'127.0.0.1',identity}){
 const calls=[];const tx={$executeRaw:async strings=>{calls.push('readonly');assert.equal(strings[0],'SET TRANSACTION READ ONLY');},$queryRaw:async()=>{calls.push('marker');return [proof];},company:{findFirst:async q=>{calls.push('company');assert.deepEqual(q.where,{companyCode:'SYN_COMPANY',isActive:true,baseCurrencyCode:'THB'});return {id:companyId};}},project:{findFirst:async q=>{calls.push('project');assert.equal(q.where.companyId,companyId);return {id:q.where.id};}},payment:{findMany:async q=>{calls.push('payments');assert.equal(q.where.companyId,companyId);assert.equal(q.where.projectId,projectId);assert.deepEqual(q.where.id.in,[id]);assert.deepEqual(q.orderBy,{id:'asc'});return rows;}}};return {tx,calls};
}
test('canonical selected Payment snapshot is exact and detached, read-only marker first',async()=>{
 const {tx,calls}=fixture(),p=payload();const result=await read(tx,p,identity);assert.deepEqual(calls,['readonly','marker','company','project','payments']);assert.equal(result.status,'SYNTHETIC_EXACT_CANDIDATES_ONLY');assert.equal(result.totals.matched.inflowSatang,'9007199254740993');assert.equal(result.accountAssignmentVerified,false);assert.equal(result.statementCompletenessVerified,false);assert.equal(result.actualReconciliation,false);assert(!JSON.stringify(result).includes(id.toUpperCase()));assert.equal((await read(fixture().tx,p,identity,result.snapshotFingerprint)).pinStatus,'MATCHED');
});
test('declared balances bind to the selected Payment snapshot before any handoff', async () => {
 const statementBalances = {openingSatang: '7', closingSatang: '9007199254741000'};
 const p = {...payload(), statementBalances};
 const observed = await read(fixture().tx, p, identity);
 assert.equal(observed.balanceControlStatus, 'MATCHED');
 assert.equal(observed.statementCompletenessVerified, false);
 assert.equal((await read(fixture().tx, p, identity, observed.snapshotFingerprint)).pinStatus, 'MATCHED');
 const changed = {...p, statementBalances: {openingSatang: '8', closingSatang: '9007199254741001'}};
 assert.equal((await read(fixture().tx, changed, identity, observed.snapshotFingerprint)).issues[0].code, 'BANK_SNAPSHOT_PIN_MISMATCH');
 const mismatch = {...p, statementBalances: {...statementBalances, closingSatang: '0'}};
 assert.equal((await run({payload: mismatch, url: 'invalid', identity})).issues[0].code, 'BANK_SNAPSHOT_INPUT_INVALID');
});
test('foreign, missing, repeated or changed selection cannot be substituted',async()=>{
 for(const rows of [[],[row({companyId:'foreign'})],[row({projectId:'foreign'})],[row({id:'foreign'})],[row(),row()]])assert.equal((await read(fixture(rows).tx,payload(),identity)).issues[0].code,'BANK_SNAPSHOT_SELECTION_MISMATCH');
 const p=payload(),pin=(await read(fixture().tx,p,identity)).snapshotFingerprint;
 assert.equal((await read(fixture([row({amount:{toFixed:()=> '90071992547409.94'}})]).tx,p,identity,pin)).issues[0].code,'BANK_SNAPSHOT_PIN_MISMATCH');
 assert.equal((await read(fixture([row({amount:{toFixed:()=> '1.001'}})]).tx,p,identity)).issues[0].code,'BANK_SNAPSHOT_AMOUNT_INVALID');
});
test('fixture proof failure stops all data reads and cancelled Payments remain unresolved',async()=>{
 const f=fixture([row()],{db:'wrong',address:'127.0.0.1',identity});assert.equal((await read(f.tx,payload(),identity)).issues[0].code,'DISPOSABLE_DATABASE_REQUIRED');assert.deepEqual(f.calls,['readonly','marker']);
 const r=await read(fixture([row({state:'CANCELLED',cancelledAt:new Date()})]).tx,payload(),identity);assert.equal(r.status,'SYNTHETIC_CANDIDATE_EXCEPTIONS');assert.equal(r.counts.excludedPayments,1);assert.equal(r.counts.exactCandidates,0);
});
test('invalid source, duplicate IDs and nonfixture URLs fail before client construction',async()=>{
 const p=payload();for(const invalid of [{...p,paymentIds:[id,id]},{...p,companyCode:'REAL'},{...p,payments:[]},{...p,bankCsv:'invalid'}])assert.equal((await run({payload:invalid,url:'invalid',identity})).issues[0].code,'BANK_SNAPSHOT_INPUT_INVALID');
 assert.equal((await run({payload:p,url:'postgresql://user:password@localhost:1234/data_intake_'+identity,identity})).issues[0].code,'DISPOSABLE_DATABASE_REQUIRED');
});

test('bank adapter uses shared explicit Podman identity and fails before data reads on mismatch',async()=>{
 const key='DATA_INTAKE_PODMAN_SERVER_ADDR',prior=process.env[key];
 try{
  const address='10.88.0.12',base={db:'data_intake_'+identity,address,identity,podman_address:address};
  delete process.env[key];
  const unpinned=fixture([row()],base);assert.equal((await read(unpinned.tx,payload(),identity)).issues[0].code,'DISPOSABLE_DATABASE_REQUIRED');assert.deepEqual(unpinned.calls,['readonly','marker']);
  process.env[key]=address;
  const matching=fixture([row()],base);assert.equal((await read(matching.tx,payload(),identity)).status,'SYNTHETIC_EXACT_CANDIDATES_ONLY');
  for(const proof of [{...base,address:'10.88.0.13'},{...base,podman_address:'10.88.0.13'},{...base,identity:'e'.repeat(32)},{...base,db:'wrong'},{...base,podman_address:null}]){
   const f=fixture([row()],proof);assert.equal((await read(f.tx,payload(),identity)).issues[0].code,'DISPOSABLE_DATABASE_REQUIRED');assert.deepEqual(f.calls,['readonly','marker']);
  }
  process.env[key]='8.8.8.8';const publicAddr=fixture([row()],{...base,address:'8.8.8.8',podman_address:'8.8.8.8'});assert.equal((await read(publicAddr.tx,payload(),identity)).issues[0].code,'DISPOSABLE_DATABASE_REQUIRED');assert.deepEqual(publicAddr.calls,['readonly','marker']);
 }finally{if(prior===undefined)delete process.env[key];else process.env[key]=prior;}
});
