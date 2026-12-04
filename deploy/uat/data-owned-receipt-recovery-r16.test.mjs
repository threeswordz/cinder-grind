// Actual file-backed synthetic transaction and recovery copy; SQLite is a
// relational fixture, not PostgreSQL or a canonical ERP service execution.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID,createHash} from 'node:crypto';
import {readFile,writeFile,rm,open,stat,rename,copyFile,mkdtemp,realpath} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {createSyntheticReceiptWorkspace,runSyntheticReceiptJournal,readSealedSyntheticReceipt} from './data-owned-receipt-journal.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
async function fixture(fn){
 const identity=randomBytes(16).toString('hex'),workspace=await createSyntheticReceiptWorkspace(identity),backup=await mkdtemp(join(await realpath(tmpdir()),'erp-syn-r16-independent-')),recovered=await createSyntheticReceiptWorkspace(identity);
 const binding={identity,companyId:randomUUID(),actorId:randomUUID(),correlationId:randomUUID(),ownedPlanFingerprint:'a'.repeat(64),planFingerprint:'b'.repeat(64),sourceFingerprint:'c'.repeat(64),beforeFingerprint:'d'.repeat(64),afterFingerprint:'e'.repeat(64),expectedCount:1,stageFingerprint:'1'.repeat(64)};
 const attempt=binding.correlationId+'.attempt.json',commit=binding.correlationId+'.commit.json',source=join(backup,'source.sqlite'),target=join(backup,'target.sqlite');let db=new DatabaseSync(source),calls=0;
 const rows=db=>db.prepare('SELECT company_id,correlation_id,amount FROM records ORDER BY company_id,correlation_id').all();
 try{
  db.exec('CREATE TABLE records(company_id TEXT,correlation_id TEXT,amount TEXT); CREATE TABLE audit(pin TEXT)');
  const original=await runSyntheticReceiptJournal({workspace,binding,execute:async()=>{calls++;db.exec('BEGIN');db.prepare('INSERT INTO records VALUES(?,?,?)').run(binding.companyId,binding.correlationId,'9007199254740993');const auditFingerprint=sha(JSON.stringify(rows(db)));db.prepare('INSERT INTO audit VALUES(?)').run(auditFingerprint);db.exec('COMMIT');return {status:'SYNTHETIC_TRANSACTION_RECONCILED',actualImport:false,productionAuthorized:false,planFingerprint:binding.planFingerprint,afterFingerprint:binding.afterFingerprint,simulatedInsertCount:1,auditCount:1,auditFingerprint};}});
  assert.equal(original.journalStatus,'SEALED_COMMIT_RECORDED');const pin=original.auditFingerprint;
  db.close();db=undefined;await copyFile(source,target);
  const retained={};for(const name of ['fixture.identity',attempt,commit]){const bytes=await readFile(join(workspace,name));retained[name]={bytes,pin:sha(bytes)};await writeFile(join(backup,name),bytes,{mode:0o600,flag:'wx'});}
  const read=(path=workspace)=>readSealedSyntheticReceipt({workspace:path,binding});
  const restore=async()=>{for(const name of [attempt,commit]){const bytes=await readFile(join(backup,name));assert.equal(sha(bytes),retained[name].pin);await writeFile(join(recovered,name),bytes,{mode:0o600,flag:'wx'});}};
  const reconcileTarget=async()=>{const receipt=await read(recovered);if(receipt.status!=='SYNTHETIC_SEALED_RECEIPT_READ'||receipt.auditFingerprint!==pin)return 'HOLD';const d=new DatabaseSync(target,{readOnly:true});try{return sha(JSON.stringify(rows(d)))===pin&&d.prepare('SELECT pin FROM audit').get().pin===pin?'MATCH':'HOLD';}finally{d.close();}};
  await fn({workspace,recovered,backup,binding,attempt,commit,retained,read,restore,reconcileTarget,target,calls:()=>calls,pin});
 }finally{db?.close();await Promise.all([workspace,recovered,backup].map(p=>rm(p,{recursive:true,force:true})));}
}
// Timing seam only: actual reads and mutations use the filesystem. The
// original FileHandle.read result is never replaced.
async function duringCommit(f,mutate){const commitInode=(await stat(join(f.workspace,f.commit),{bigint:true})).ino,fd=await open(join(f.workspace,f.commit),'r'),proto=Object.getPrototypeOf(fd);await fd.close();const original=proto.read;let changed=false;
 try{proto.read=async function(...args){const result=await original.apply(this,args);if(!changed&&(await this.stat({bigint:true})).ino===commitInode){changed=true;await mutate();}return result;};const result=await f.read();assert.equal(changed,true);return result;}finally{proto.read=original;}}
test('R16 lost attempt during later commit read holds, independently retained original receipt restores target proof',()=>fixture(async f=>{
 const r=await duringCommit(f,()=>rm(join(f.workspace,f.attempt)));assert.equal(r.status,'HOLD');assert.equal((await f.read()).status,'HOLD');assert.equal(await f.reconcileTarget(),'HOLD');
 await f.restore();assert.equal(await f.reconcileTarget(),'MATCH');assert.equal(f.calls(),1);assert.equal((await f.read(f.recovered)).auditFingerprint,f.pin);assert.deepEqual(await readFile(join(f.recovered,f.commit)),f.retained[f.commit].bytes);
 const db=new DatabaseSync(f.target);try{db.prepare('UPDATE records SET amount=?').run('9007199254740994');}finally{db.close();}assert.equal(await f.reconcileTarget(),'HOLD');
}));
test('R16 identical-byte attempt replacement while commit is read holds',()=>fixture(async f=>{const r=await duringCommit(f,async()=>{const temp=join(f.workspace,'replacement');await writeFile(temp,f.retained[f.attempt].bytes,{mode:0o600});await rename(temp,join(f.workspace,f.attempt));});assert.equal(r.status,'HOLD');assert.equal(f.calls(),1);}));
test('R16 identity-marker rewrite while commit is read holds even when bytes are identical',()=>fixture(async f=>{const r=await duringCommit(f,()=>writeFile(join(f.workspace,'fixture.identity'),f.retained['fixture.identity'].bytes));assert.equal(r.status,'HOLD');assert.equal(f.calls(),1);}));
