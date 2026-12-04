// Exercise the new fixture input path with real file-backed SQLite reads.
// PG marker and Prisma-shaped selections are recorded; not native PostgreSQL.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Readable} from 'node:stream';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {preflightOpeningBalanceSource} from './data-opening-balance-source.mjs';
import {bindOpeningTargetPin} from './data-opening-balance-target-pin.mjs';
import {pinOwnedOpeningBalanceMapping,pinMappedOpeningBalancePair,runMappedOpeningBalanceFixtureInput} from './data-opening-balance-reconcile.mjs';
const cli=fileURLToPath(new URL('./data-opening-balance-reconcile.mjs',import.meta.url));
const PASS='SYNTHETIC_OPENING_BALANCE_PAIR_RECONCILED';
async function fixture(fn){
 const identity=randomBytes(16).toString('hex'),url='postgresql://fixture:secret@127.0.0.1:5432/data_intake_'+identity,dir=mkdtempSync(join(tmpdir(),'erp-r11-opening-')),db=new DatabaseSync(join(dir,'fixture.sqlite'));
 const env={NODE_ENV:'test',DATA_INTAKE_FIXTURE_IDENTITY:identity,DATA_INTAKE_FIXTURE_DATABASE_URL:url,DATA_INTAKE_PODMAN_SERVER_ADDR:undefined},old=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));const apply=e=>{for(const [k,v] of Object.entries(e))v===undefined?delete process.env[k]:process.env[k]=v;};apply(env);
 try{
  db.exec('CREATE TABLE companies(id,code); CREATE TABLE journals(id,company,event,sealed); CREATE TABLE accounts(id,company,code); CREATE TABLE lines(journal,company,no,account,side,satang)');
  const scopes=[],event='SYNTHETIC:'+randomUUID();
  for(const tag of ['A','B']){
   const companyCode='SYN_R11_'+tag,companyId=randomUUID(),journalId=randomUUID(),cash=randomUUID(),equity=randomUUID();
   db.prepare('INSERT INTO companies VALUES (?,?)').run(companyId,companyCode);db.prepare('INSERT INTO journals VALUES (?,?,?,1)').run(journalId,companyId,event);
   for(const [id,code] of [[cash,'CASH'],[equity,'EQUITY']])db.prepare('INSERT INTO accounts VALUES (?,?,?)').run(id,companyId,code);
   const sourceRows=[{accountCode:'CASH',projectCode:null,side:'DEBIT',satang:'9007199254740993'},{accountCode:'EQUITY',projectCode:null,side:'CREDIT',satang:'9007199254740993'}];
   const lines=[{lineNo:1,account:{code:'CASH'},project:null,side:'DEBIT',amountSatang:9007199254740992n},{lineNo:2,account:{code:'CASH'},project:null,side:'DEBIT',amountSatang:1n},{lineNo:3,account:{code:'EQUITY'},project:null,side:'CREDIT',amountSatang:9007199254740993n}];
   for(const l of lines)db.prepare('INSERT INTO lines VALUES (?,?,?,?,?,?)').run(journalId,companyId,l.lineNo,l.account.code==='CASH'?cash:equity,l.side,l.amountSatang.toString());
   const payload={sourceEventKey:event,currency:'THB',rows:sourceRows},expectedSourceFingerprint=preflightOpeningBalanceSource(companyCode,payload).sourceFingerprint,mapping={companyId,accounts:[{accountCode:'CASH',accountId:cash},{accountCode:'EQUITY',accountId:equity}],projects:[]};
   const scope={companyCode,payload,mapping,expectedSourceFingerprint,expectedTargetFingerprint:bindOpeningTargetPin({mode:'fingerprint',sourcePin:expectedSourceFingerprint,journalId,lines}).targetFingerprint};scope.expectedMappingFingerprint=pinOwnedOpeningBalanceMapping({...scope,identity});assert.ok(scope.expectedMappingFingerprint);scopes.push(scope);
  }
  const input={scopes,expectedPairFingerprint:pinMappedOpeningBalancePair({scopes:scopes.map(s=>({...s,identity,url,targetPinMode:'compare'}))})};assert.match(input.expectedPairFingerprint,/^[a-f0-9]{64}$/);
  let txs=0,reads=0;const select=(q,...args)=>{assert.equal(db.prepare('PRAGMA query_only').get().query_only,1);reads++;return db.prepare(q).all(...args);};
  const tx={$executeRaw:async s=>assert.equal(s.join(''),'SET TRANSACTION READ ONLY'),$queryRaw:async s=>{assert.match(s.join(''),/current_database/);return [{db:'data_intake_'+identity,address:'127.0.0.1',identity}];},company:{findFirst:async q=>select('SELECT id FROM companies WHERE code=?',q.where.companyCode)[0]},glJournal:{findFirst:async q=>{
   assert.equal(q.select.companyId,true);assert.equal(q.select.lines.select.accountId,true);assert.equal(q.where.reversal,null);
   const j=select('SELECT id,company AS companyId FROM journals WHERE company=? AND event=? AND sealed=1',q.where.companyId,q.where.sourceEventKey)[0];if(!j)return null;
   return {...j,lines:select('SELECT l.company AS companyId,l.journal AS journalId,l.no AS lineNo,l.account AS accountId,l.side,l.satang,a.company AS accountCompany,a.code FROM lines l JOIN accounts a ON a.id=l.account WHERE l.journal=? ORDER BY l.no',j.id).map(l=>({companyId:l.companyId,journalId:l.journalId,lineNo:l.lineNo,accountId:l.accountId,projectId:null,side:l.side,amountSatang:BigInt(l.satang),account:{id:l.accountId,companyId:l.accountCompany,code:l.code},project:null}))};
  }}};
  const prisma={$transaction:async(cb,opt)=>{txs++;assert.deepEqual(opt,{isolationLevel:'RepeatableRead'});db.exec('PRAGMA query_only=ON; BEGIN');try{const r=await cb(tx);db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}finally{db.exec('PRAGMA query_only=OFF');}}};
  const run=(raw=Buffer.from(JSON.stringify(input)))=>runMappedOpeningBalanceFixtureInput(Readable.from([raw]),{prisma});
  await fn({input,run,counts:()=>[txs,reads],db,url});
 }finally{apply(old);db.close();rmSync(dir,{recursive:true,force:true});}
}
test('R11 fixture stream invokes pinned mapped pair with one real read-only transaction and exact split satang',()=>fixture(async f=>{const r=await f.run();assert.equal(r.status,PASS);assert.deepEqual(r.companies.map(c=>c.dimensionsMatched),[2,2]);assert.equal(r.writeCount,0);assert.deepEqual(f.counts(),[1,6]);assert.doesNotMatch(JSON.stringify(r),/secret|9007199254740993/);assert.equal(f.db.prepare('SELECT count(*) n FROM lines').get().n,6);}));
test('R11 fixture input cannot override connection identity, pin mode or inject an extra scope',()=>fixture(async f=>{for(const mutate of [x=>x.url=f.url,x=>x.scopes[0].url=f.url,x=>x.scopes[0].identity='a'.repeat(32),x=>x.scopes[0].targetPinMode='fingerprint',x=>x.scopes.push(x.scopes[0]),x=>delete x.scopes[0].expectedTargetFingerprint]){const x=structuredClone(f.input);mutate(x);assert.equal((await f.run(Buffer.from(JSON.stringify(x)))).status,'HOLD');}assert.deepEqual(f.counts(),[0,0]);}));
test('R11 fixture input denies invalid bytes, oversized stream, changed pair pin and missing runner identity',()=>fixture(async f=>{for(const raw of [Buffer.from([0xff]),Buffer.alloc(1024*1024+1,32),Buffer.from('{'),Buffer.from(JSON.stringify({...f.input,expectedPairFingerprint:'0'.repeat(64)}))])assert.equal((await f.run(raw)).status,'HOLD');delete process.env.DATA_INTAKE_FIXTURE_IDENTITY;assert.equal((await f.run()).status,'HOLD');assert.deepEqual(f.counts(),[0,0]);}));
test('R11 fixture stream suppresses positive pair on second Company persisted drift without rewriting journal',()=>fixture(async f=>{const b=f.input.scopes[1].mapping.companyId;f.db.prepare('UPDATE lines SET satang=? WHERE company=? AND no=2').run('2',b);const r=await f.run();assert.equal(r.status,'HOLD');assert.equal(r.companies,undefined);assert.deepEqual(f.counts(),[1,6]);assert.equal(f.db.prepare('SELECT satang FROM lines WHERE company=? AND no=2').get(b).satang,'2');}));
test('R11 actual CLI rejects malformed fixture envelope and extra CLI arguments with sanitized nonzero exit',()=>fixture(async f=>{for(const [args,input] of [[['--mapped-pair'],JSON.stringify({...f.input,url:f.url})],[['--mapped-pair','extra'],JSON.stringify(f.input)]]){const r=spawnSync(process.execPath,[cli,...args],{input,encoding:'utf8',timeout:10000});assert.equal(r.status,1);assert.equal(JSON.parse(r.stdout).status,'HOLD');assert.doesNotMatch(r.stdout+r.stderr,/secret|postgresql/);}}));
