// Existing opening-balance adapter with real SQLite relational SELECTs.
// Prisma query/transaction options and PostgreSQL marker are recorded only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {preflightOpeningBalanceSource} from './data-opening-balance-source.mjs';
import {pinOwnedOpeningBalanceMapping,reconcileOpeningBalance,pinMappedOpeningBalancePair,reconcileMappedOpeningBalancePair} from './data-opening-balance-reconcile.mjs';
const PASS='SYNTHETIC_OPENING_BALANCE_RECONCILED',PAIR='SYNTHETIC_OPENING_BALANCE_PAIR_RECONCILED';
async function fixture(fn){
 const identity=randomBytes(16).toString('hex'),url='postgresql://fixture:synthetic@127.0.0.1:5432/data_intake_'+identity,dir=mkdtempSync(join(tmpdir(),'erp-r10-opening-')),file=join(dir,'fixture.sqlite'),db=new DatabaseSync(file);
 db.exec('PRAGMA journal_mode=WAL');const writer=new DatabaseSync(file),env={NODE_ENV:'test',DATA_INTAKE_FIXTURE_DATABASE_URL:url,DATA_INTAKE_PODMAN_SERVER_ADDR:undefined},old=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));const apply=e=>{for(const [k,v] of Object.entries(e))v===undefined?delete process.env[k]:process.env[k]=v;};apply(env);
 try{
  db.exec('CREATE TABLE companies(id TEXT PRIMARY KEY,company_code TEXT UNIQUE,is_active INTEGER,base_currency_code TEXT); CREATE TABLE gl_accounts(id TEXT PRIMARY KEY,company_id TEXT,code TEXT,UNIQUE(company_id,code)); CREATE TABLE projects(id TEXT PRIMARY KEY,company_id TEXT,project_code TEXT,UNIQUE(company_id,project_code)); CREATE TABLE gl_rule_revisions(id TEXT PRIMARY KEY,company_id TEXT,evidence_reference TEXT); CREATE TABLE gl_journals(id TEXT PRIMARY KEY,company_id TEXT,source_event_key TEXT,source_type TEXT,rule_revision_id TEXT,sealed_at TEXT,reverses_journal_id TEXT,currency_code TEXT,UNIQUE(company_id,source_event_key)); CREATE TABLE gl_journal_lines(company_id TEXT,journal_id TEXT,line_no INTEGER,account_id TEXT,project_id TEXT,side TEXT,amount_satang TEXT,UNIQUE(journal_id,line_no))');
  const put=(t,...v)=>db.prepare('INSERT INTO '+t+' VALUES ('+v.map(()=>'?').join(',')+')').run(...v);
  const ids=[],scopes=[],event='SYNTHETIC:'+randomUUID();
  for(const tag of ['A','B']){
   const companyCode='SYN_OPEN_'+tag,companyId=randomUUID(),cash=randomUUID(),equity=randomUUID(),project=randomUUID(),rule=randomUUID(),journal=randomUUID();
   put('companies',companyId,companyCode,1,'THB');put('gl_accounts',cash,companyId,'CASH');put('gl_accounts',equity,companyId,'EQUITY');put('projects',project,companyId,'P1');put('gl_rule_revisions',rule,companyId,'DISPOSABLE_NATIVE_TEST_ONLY');put('gl_journals',journal,companyId,event,'SYNTHETIC_GENERAL',rule,'2026-12-04',null,'THB');
   put('gl_journal_lines',companyId,journal,1,cash,project,'DEBIT','9007199254740992');put('gl_journal_lines',companyId,journal,2,cash,project,'DEBIT','1');put('gl_journal_lines',companyId,journal,3,equity,null,'CREDIT','9007199254740993');
   const payload={sourceEventKey:event,currency:'THB',rows:[{accountCode:'CASH',projectCode:'P1',side:'DEBIT',satang:'9007199254740993'},{accountCode:'EQUITY',projectCode:null,side:'CREDIT',satang:'9007199254740993'}]};
   const s={identity,url,companyCode,payload,expectedSourceFingerprint:preflightOpeningBalanceSource(companyCode,payload).sourceFingerprint,targetPinMode:'fingerprint',mapping:{companyId,accounts:[{accountCode:'CASH',accountId:cash},{accountCode:'EQUITY',accountId:equity}],projects:[{projectCode:'P1',projectId:project}]}};s.expectedMappingFingerprint=pinOwnedOpeningBalanceMapping(s);assert.match(s.expectedMappingFingerprint,/^[a-f0-9]{64}$/);scopes.push(s);ids.push({companyId,cash,equity,project,rule,journal});
  }
  let transactions=0,reads=0,markers=0,validMarker=true,beforeSecond=null,disconnects=0;
  const query=(sql,...args)=>{assert.match(sql,/^SELECT /);assert.equal(db.prepare('PRAGMA query_only').get().query_only,1);reads++;return db.prepare(sql).all(...args);};
  const tx={$executeRaw:async s=>assert.equal(s.join(''),'SET TRANSACTION READ ONLY'),$queryRaw:async s=>{assert.match(s.join(''),/current_database/);markers++;return [{db:'data_intake_'+identity,address:'127.0.0.1',identity:validMarker?identity:'wrong'}];},
   company:{findFirst:async q=>{assert.deepEqual(q.select,{id:true});assert.equal(q.where.isActive,true);assert.equal(q.where.baseCurrencyCode,'THB');return query('SELECT id FROM companies WHERE company_code=? AND is_active=1 AND base_currency_code=?',q.where.companyCode,q.where.baseCurrencyCode)[0]??null;}},
   glJournal:{findFirst:async q=>{
    const w=q.where;assert.deepEqual(w.ruleRevision,{evidenceReference:'DISPOSABLE_NATIVE_TEST_ONLY'});assert.deepEqual(w.sealedAt,{not:null});assert.equal(w.reversesJournalId,null);assert.equal(w.reversal,null);assert.equal(w.sourceType,'SYNTHETIC_GENERAL');assert.equal(w.currencyCode,'THB');assert.equal(q.select.lines.take,1001);assert.deepEqual(q.select.lines.orderBy,{lineNo:'asc'});
    if(w.companyId===ids[1].companyId&&beforeSecond){const fn=beforeSecond;beforeSecond=null;fn();}
    const j=query('SELECT j.id,j.company_id AS companyId FROM gl_journals j JOIN gl_rule_revisions r ON r.id=j.rule_revision_id AND r.company_id=j.company_id WHERE j.company_id=? AND j.source_event_key=? AND j.source_type=? AND r.evidence_reference=? AND j.sealed_at IS NOT NULL AND j.reverses_journal_id IS NULL AND j.currency_code=? AND NOT EXISTS (SELECT 1 FROM gl_journals rev WHERE rev.company_id=j.company_id AND rev.reverses_journal_id=j.id)',w.companyId,w.sourceEventKey,w.sourceType,w.ruleRevision.evidenceReference,w.currencyCode)[0];if(!j)return null;
    // Deliberately allow malformed synthetic relation rows to exercise the
    // reader's defensive identity checks; production composite FKs differ.
    const ls=query('SELECT l.company_id AS companyId,l.journal_id AS journalId,l.line_no AS lineNo,l.account_id AS accountId,l.project_id AS projectId,l.side,l.amount_satang AS amountSatang,a.id AS aId,a.company_id AS aCompany,a.code,p.id AS pId,p.company_id AS pCompany,p.project_code AS projectCode FROM gl_journal_lines l LEFT JOIN gl_accounts a ON a.id=l.account_id LEFT JOIN projects p ON p.id=l.project_id WHERE l.journal_id=? ORDER BY l.line_no LIMIT ?',j.id,q.select.lines.take);
    const mapped=q.select.companyId===true,select=q.select.lines.select;if(mapped){for(const k of ['companyId','journalId','accountId','projectId'])assert.equal(select[k],true);assert.deepEqual(select.account.select,{code:true,id:true,companyId:true});assert.deepEqual(select.project.select,{projectCode:true,id:true,companyId:true});}
    return {id:j.id,...(mapped?{companyId:j.companyId}:{}),lines:ls.map(l=>({lineNo:l.lineNo,side:l.side,amountSatang:BigInt(l.amountSatang),...(mapped?{companyId:l.companyId,journalId:l.journalId,accountId:l.accountId,projectId:l.projectId}:{}),account:l.aId?{code:l.code,...(mapped?{id:l.aId,companyId:l.aCompany}:{})}:null,project:l.pId?{projectCode:l.projectCode,...(mapped?{id:l.pId,companyId:l.pCompany}:{})}:null}))};
   }} };
  const prisma={$transaction:async(cb,opt)=>{transactions++;assert.deepEqual(opt,{isolationLevel:'RepeatableRead'});db.exec('PRAGMA query_only=ON; BEGIN');try{const result=await cb(tx);db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;}finally{db.exec('PRAGMA query_only=OFF');}},$disconnect:async()=>{disconnects++;}};
  const run=s=>reconcileOpeningBalance(s,{prisma});
  // Capture the existing target receipt via the actual mapped readback path.
  for(const scope of scopes){const r=await run(scope);assert.equal(r.status,PASS);assert.equal(r.physicalMappingVerified,true);assert.equal(r.targetPinStatus,'CREATED');scope.targetPinMode='compare';scope.expectedTargetFingerprint=r.targetFingerprint;}
  const pair={scopes};pair.expectedPairFingerprint=pinMappedOpeningBalancePair(pair);assert.match(pair.expectedPairFingerprint,/^[a-f0-9]{64}$/);
  const counts=()=>({transactions,reads,markers,disconnects});const runPair=x=>reconcileMappedOpeningBalancePair(x??pair,{prisma});
  await fn({scopes,pair,ids,writer,run,runPair,counts,beforeSecond:fn=>{beforeSecond=fn;},wrongMarker:()=>{validMarker=false;}});
 }finally{writer.close();db.close();apply(old);rmSync(dir,{recursive:true,force:true});}
}
test('R10 mapped single and paired readback preserve exact split satang totals and existing legacy response',()=>fixture(async f=>{
 const before=f.counts(),r=await f.runPair();assert.equal(r.status,PAIR);assert.deepEqual(r.companies.map(c=>c.dimensionsMatched),[2,2]);assert.equal(r.writeCount,0);assert.equal(r.actualImport,false);assert.equal(f.counts().transactions,before.transactions+1);assert.equal(f.counts().reads,before.reads+6);assert.equal(f.counts().markers,before.markers+2);assert.equal(f.counts().disconnects,0);assert.doesNotMatch(JSON.stringify(r),/9007199254740993|postgresql/);
 const {mapping,expectedMappingFingerprint,expectedSourceFingerprint,targetPinMode,expectedTargetFingerprint,...legacy}=f.scopes[0];assert.deepEqual(await f.run(legacy),{status:PASS,dimensionsMatched:2,writeCount:0,actualImport:false,productionAuthorized:false});
}));
test('R10 same codes and amounts do not certify an incorrectly mapped physical Company/account/Project',()=>fixture(async f=>{
 for(const mutate of [s=>s.mapping.companyId=f.ids[1].companyId,s=>s.mapping.accounts[0].accountId=f.ids[1].cash,s=>s.mapping.projects[0].projectId=f.ids[1].project]){const s=structuredClone(f.scopes[0]);mutate(s);s.expectedMappingFingerprint=pinOwnedOpeningBalanceMapping(s);assert.ok(s.expectedMappingFingerprint);assert.equal((await f.run(s)).code,'OPENING_BALANCE_PHYSICAL_IDENTITY_MISMATCH');}
}));
test('R10 missing/extra/duplicate mapping, altered pin, source amount and URL deny before transaction',()=>fixture(async f=>{
 const before=f.counts();for(const mutate of [s=>s.mapping.accounts.pop(),s=>s.mapping.accounts.push({accountCode:'EXTRA',accountId:randomUUID()}),s=>s.mapping.accounts[1].accountId=s.mapping.accounts[0].accountId,s=>s.expectedMappingFingerprint='0'.repeat(64),s=>s.payload.rows.forEach(r=>r.satang='9007199254740994'),s=>s.url=s.url.replace('data_intake_','retained_'),s=>delete s.targetPinMode]){const s=structuredClone(f.scopes[0]);mutate(s);assert.equal((await f.run(s)).status,'HOLD');}assert.deepEqual(f.counts(),before);
}));
test('R10 actual malformed foreign account or Project relation cannot satisfy mapped readback even if code matches',()=>fixture(async f=>{
 const [a,b]=f.ids;for(const [col,bad,good] of [['account_id',b.cash,a.cash],['project_id',b.project,a.project]]){const stmt=f.writer.prepare('UPDATE gl_journal_lines SET '+col+'=? WHERE journal_id=? AND line_no=1');stmt.run(bad,a.journal);assert.equal((await f.run(f.scopes[0])).code,'OPENING_BALANCE_PHYSICAL_IDENTITY_MISMATCH');stmt.run(good,a.journal);}assert.equal((await f.run(f.scopes[0])).status,PASS);
}));
test('R10 one satang drift and same-total split-line drift reject independent target comparison',()=>fixture(async f=>{
 const id=f.ids[0].journal,stmt=f.writer.prepare('UPDATE gl_journal_lines SET amount_satang=? WHERE journal_id=? AND line_no=?');stmt.run('2',id,2);assert.equal((await f.run(f.scopes[0])).code,'OPENING_BALANCE_DIMENSION_MISMATCH');stmt.run('9007199254740991',id,1);assert.equal((await f.run(f.scopes[0])).code,'OPENING_BALANCE_TARGET_PIN_MISMATCH');stmt.run('9007199254740992',id,1);stmt.run('1',id,2);assert.equal((await f.run(f.scopes[0])).targetPinStatus,'MATCHED');
}));
test('R10 second Company reversed/unsealed journal suppresses all pair success',()=>fixture(async f=>{
 const b=f.ids[1];f.writer.prepare('UPDATE gl_journals SET sealed_at=NULL WHERE id=?').run(b.journal);let r=await f.runPair();assert.equal(r.status,'HOLD');assert.equal(r.companies,undefined);f.writer.prepare('UPDATE gl_journals SET sealed_at=? WHERE id=?').run('2026-12-04',b.journal);f.writer.prepare('INSERT INTO gl_journals VALUES (?,?,?,?,?,?,?,?)').run(randomUUID(),b.companyId,'SYNTHETIC:'+randomUUID(),'SYNTHETIC_GENERAL',b.rule,'2026-12-04',b.journal,'THB');r=await f.runPair();assert.equal(r.status,'HOLD');assert.equal(r.companies,undefined);
}));
test('R10 pair pin prevents fresh repinning, duplicate Company and reused physical IDs before transaction',()=>fixture(async f=>{
 const before=f.counts();for(const mutate of [x=>x.expectedPairFingerprint='0'.repeat(64),x=>x.scopes[1]=structuredClone(x.scopes[0]),x=>{x.scopes[1].mapping.accounts[0].accountId=x.scopes[0].mapping.accounts[0].accountId;x.scopes[1].expectedMappingFingerprint=pinOwnedOpeningBalanceMapping(x.scopes[1]);},x=>x.scopes[1].targetPinMode='fingerprint',x=>x.scopes[1].expectedTargetFingerprint='1'.repeat(64)]){const x=structuredClone(f.pair);mutate(x);assert.equal((await f.runPair(x)).status,'HOLD');}assert.deepEqual(f.counts(),before);
}));
test('R10 one actual WAL snapshot spans two Company journal reads and detects drift on a fresh read',()=>fixture(async f=>{
 const b=f.ids[1];f.beforeSecond(()=>f.writer.prepare('UPDATE gl_journal_lines SET amount_satang=? WHERE journal_id=? AND line_no=2').run('2',b.journal));assert.equal((await f.runPair()).status,PAIR);const r=await f.runPair();assert.equal(r.status,'HOLD');assert.equal(r.companies,undefined);
}));
test('R10 wrong fixture marker fails before reading Company or journal',()=>fixture(async f=>{const before=f.counts();f.wrongMarker();assert.equal((await f.runPair()).status,'HOLD');assert.equal(f.counts().reads,before.reads);assert.equal(f.counts().markers,before.markers+1);}));
