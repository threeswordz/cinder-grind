// Exercise the existing receipt journal's actual write/replay boundary.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {readFile,writeFile,rm,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createSyntheticReceiptWorkspace,runSyntheticReceiptJournal,readSealedSyntheticReceipt} from './data-owned-receipt-journal.mjs';
async function fixture(fn){
 const identity=randomBytes(16).toString('hex'),workspace=await createSyntheticReceiptWorkspace(identity),db=new DatabaseSync(join(workspace,'fixture.sqlite'));
 const binding={identity,companyId:randomUUID(),actorId:randomUUID(),correlationId:randomUUID(),ownedPlanFingerprint:'a'.repeat(64),planFingerprint:'b'.repeat(64),sourceFingerprint:'c'.repeat(64),beforeFingerprint:'d'.repeat(64),afterFingerprint:'e'.repeat(64),expectedCount:1,stageFingerprint:'1'.repeat(64)};
 const attempt=join(workspace,binding.correlationId+'.attempt.json'),commit=join(workspace,binding.correlationId+'.commit.json');
 try{
  db.exec('CREATE TABLE imported(id TEXT PRIMARY KEY); CREATE TABLE audit(pin TEXT)');let writes=0,replays=0;
  const auditFingerprint='f'.repeat(64);
  const count=()=>db.prepare('SELECT count(*) n FROM imported').get().n;
  const result=replay=>({status:replay?'SYNTHETIC_TRANSACTION_REPLAY_NOOP':'SYNTHETIC_TRANSACTION_RECONCILED',actualImport:false,productionAuthorized:false,planFingerprint:binding.planFingerprint,afterFingerprint:binding.afterFingerprint,simulatedInsertCount:replay?0:1,auditCount:1,auditFingerprint});
  const execute=async pin=>{if(pin!==undefined){replays++;assert.equal(pin,auditFingerprint);assert.equal(count(),1);assert.equal(db.prepare('SELECT pin FROM audit').get().pin,pin);return result(true);}
   writes++;db.exec('BEGIN');try{db.prepare('INSERT INTO imported VALUES (?)').run(binding.correlationId);db.prepare('INSERT INTO audit VALUES (?)').run(auditFingerprint);db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}return result(false);};
  const run=callback=>runSyntheticReceiptJournal({workspace,binding,execute:callback??execute});const read=()=>readSealedSyntheticReceipt({workspace,binding});
  await fn({run,read,execute,count,db,workspace,binding,attempt,commit,calls:()=>[writes,replays]});
 }finally{db.close();await rm(workspace,{recursive:true,force:true});}
}
for(const [name,bytes] of [['null','null'],['false','false'],['zero','0'],['empty string','""']])test('R10 present falsy '+name+' commit is not absence and cannot enter writer',()=>fixture(async f=>{
 await writeFile(f.commit,bytes,{mode:0o600,flag:'wx'});const files=await readdir(f.workspace);
 assert.equal((await f.run()).status,'HOLD');assert.deepEqual(f.calls(),[0,0]);assert.equal(f.count(),0);assert.deepEqual(await readdir(f.workspace),files);assert.equal(await readFile(f.commit,'utf8'),bytes);
}));
test('R10 malformed attempt and noncanonical or duplicate-key commit cannot invoke replay',()=>fixture(async f=>{
 assert.equal((await f.run()).journalStatus,'SEALED_COMMIT_RECORDED');const original=await readFile(f.commit,'utf8');const parsed=JSON.parse(original);
 const variants=[JSON.stringify(parsed),original.replace('{','{"bindingFingerprint":"'+parsed.bindingFingerprint+'",'),original.replace('"auditFingerprint"','"unexpected":null,"auditFingerprint"'),Buffer.concat([Buffer.from(original.slice(0,-2)),Buffer.from([0xff]),Buffer.from('}\n')]),Buffer.alloc(8193,32)];
 for(const v of variants){await writeFile(f.commit,v);assert.equal((await f.read()).status,'HOLD');assert.equal((await f.run()).status,'HOLD');assert.deepEqual(f.calls(),[1,0]);}
 await writeFile(f.commit,original);await writeFile(f.attempt,'null');assert.equal((await f.run()).status,'HOLD');assert.equal((await f.read()).status,'HOLD');assert.deepEqual(f.calls(),[1,0]);assert.equal(f.count(),1);
}));
test('R10 valid canonical receipt survives read-only retrieval and exact audit-bound replay',()=>fixture(async f=>{
 const first=await f.run();assert.equal(first.journalStatus,'SEALED_COMMIT_RECORDED');const files=await readdir(f.workspace),a=await readFile(f.attempt),c=await readFile(f.commit);
 const read=await f.read();assert.equal(read.status,'SYNTHETIC_SEALED_RECEIPT_READ');assert.equal(read.auditFingerprint,first.auditFingerprint);
 const replay=await f.run();assert.equal(replay.journalStatus,'SEALED_REPLAY_VERIFIED');assert.equal(replay.auditFingerprint,first.auditFingerprint);assert.deepEqual(f.calls(),[1,1]);assert.equal(f.count(),1);assert.deepEqual(await readdir(f.workspace),files);assert.deepEqual(await readFile(f.attempt),a);assert.deepEqual(await readFile(f.commit),c);
}));
test('R10 ambiguous response leaves real committed row but refuses any subsequent execution',()=>fixture(async f=>{
 assert.equal((await f.run(async pin=>{await f.execute(pin);throw Error('lost acknowledgement');})).status,'HOLD');assert.equal(f.count(),1);const names=await readdir(f.workspace);assert.equal((await f.run()).status,'HOLD');assert.equal((await f.read()).status,'HOLD');assert.deepEqual(f.calls(),[1,0]);assert.deepEqual(await readdir(f.workspace),names);
}));
