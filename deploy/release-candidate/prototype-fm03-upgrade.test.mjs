import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,cp,symlink,link,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'node:net';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {privateInventory,verifyDocumentInventory,validUpgradeDelta,upgrade,hasSoleListenerPid} from '../uat/prototype-fm03-upgrade.mjs';
import {verifyFm03Migration,fm03Snapshot,digest,normalizeFm03SessionEpoch,normalizeObservedAuthEpoch,createAuthEpochObserver} from '../uat/prototype-fm03-state.mjs';
import {siteIssueCatalog} from './site-issue-catalog-contract.mjs';
import {siteIssueTables} from './site-issue-schema-contract.mjs';
test('explicit lsof PID/descriptor records accept exactly the recorded process',()=>{
  assert.equal(hasSoleListenerPid('p72\nf19',72),true);
  assert.equal(hasSoleListenerPid('p72\nf19\nf24\n',72),true);
  for(const output of ['', 'p72', 'p73\nf19', 'p72\nf19\np73\nf20',
    'p72\nf19\np72\nf20', 'f19\np72', 'p72\nf19\ncnode', 'p72\nf19\nn*:33071',
    'p72\nf19\n\nf20', 'p72\nf-1', 'p72\nf19\nf19', 'p72\nf19\nPRIVATE_UNEXPECTED_FIELD'])
    assert.equal(hasSoleListenerPid(output,72),false);
  for(const pid of [0,-1,72.5,'72',NaN,Infinity])assert.equal(hasSoleListenerPid('p72\nf19',pid),false);
  for(const output of [null,undefined,{},72])assert.equal(hasSoleListenerPid(output,72),false);
});
test('actual lsof explicit PID/descriptor selection rejects the old exact-text assumption',async()=>{
  const server=createServer();
  try{
    await new Promise((ok,no)=>{server.once('error',no);server.listen(0,'127.0.0.1',ok);});
    const port=server.address().port;
    const {stdout}=await promisify(execFile)('lsof',['-nP','-iTCP:'+port,'-sTCP:LISTEN','-Fpf'],
      {encoding:'utf8',timeout:5000,maxBuffer:65536});
    assert.notEqual(stdout.trim(),'p'+process.pid);
    assert.equal(hasSoleListenerPid(stdout,process.pid),true);
    assert.equal(hasSoleListenerPid(stdout,process.pid+1),false);
  }finally{await new Promise(ok=>server.close(ok));}
});
test('the Mac package refuses application/schema drift, renamed files and arbitrary later operator code',()=>{
  const c={status:'ahead',files:[{filename:'deploy/uat/prototype-fm03-upgrade.mjs',status:'added'}]};
  assert.equal(validUpgradeDelta(c),true);
  for(const mutate of [x=>x.status='identical',x=>x.files=[],x=>x.files.push({filename:'apps/api/prisma/schema.prisma',status:'modified'}),
    x=>x.files.push({filename:'apps/api/src/main.ts',status:'modified'}),x=>x.files[0].status='removed',
    x=>x.files[0].previous_filename='another-file.mjs']){
    const bad=structuredClone(c);mutate(bad);assert.equal(validUpgradeDelta(bad),false);
  }
});
test('paired preservation includes empty folders, signed bytes and external keys; tampering, symlinks and hardlinks fail',async()=>{
  const root=await mkdtemp(join(tmpdir(),'fm03-preservation-'));
  try{
    const source=join(root,'source'),copy=join(root,'copy');await mkdir(source,{mode:0o700});
    await mkdir(join(source,'empty-uploads'),{mode:0o700});
    await writeFile(join(source,'signed.bin'),Buffer.from([0,255,1,2]),{mode:0o600});
    await writeFile(join(source,'keyring.json'),'{"synthetic":"external-key-fixture"}',{mode:0o600});
    const before=await privateInventory(source);await cp(source,copy,{recursive:true,errorOnExist:true,force:false});
    assert.deepEqual(await privateInventory(copy),before);
    await writeFile(join(copy,'signed.bin'),Buffer.from([0,255,1,3]));assert.notDeepEqual(await privateInventory(copy),before);
    await symlink(join(source,'signed.bin'),join(copy,'redirect'));
    await assert.rejects(privateInventory(copy),e=>e.safeCode==='FM03_UNSAFE_PRESERVATION_ENTRY');
    await rm(join(copy,'redirect'));await link(join(source,'signed.bin'),join(copy,'hardlink'));
    await assert.rejects(privateInventory(copy),e=>e.safeCode==='FM03_PRESERVATION_HARDLINK_REFUSED');
  }finally{await rm(root,{recursive:true,force:true});}
});
test('migration admits only the exact empty FM03 table/catalog addition and immutable prior rows/grants',()=>{
  const before={permissions:[],_prisma_migrations:[{id:'original',migration_name:'old',checksum:'a'}],
    stock_transactions:[{id:'retained',quantity:'20.0000'}],role_permissions:[{id:'old-grant',permission_id:'old'}]};
  const after={...structuredClone(before),permissions:siteIssueCatalog.map(p=>({...p,created_at:'2026-11-15T00:00:00Z'})),
    _prisma_migrations:[...before._prisma_migrations,{id:'new',migration_name:'20261114140000_fm03_site_issue_lifecycle',finished_at:'2026-11-15T00:00:00Z',rolled_back_at:null}],
    ...Object.fromEntries(siteIssueTables.map(t=>[t,[]]))};
  verifyFm03Migration(before,after);
  for(const change of [x=>x.stock_transactions[0].quantity='0.0000',x=>x.role_permissions=[],
    x=>x.role_permissions.push({id:'unapproved-grant'}),x=>x.permissions.pop(),x=>x.site_issues.push({id:'prepopulated'}),
    x=>x.unexpected_table=[],x=>x._prisma_migrations[0].checksum='rewritten']){
    const bad=structuredClone(after);change(bad);assert.throws(()=>verifyFm03Migration(before,bad));
  }
});
test('Document recovery pairs every retained row with exact ordinary, signed or encrypted file bytes',()=>{
  const key='df73e6aa-76d3-4c14-81bd-dae91754d627',checksum='a'.repeat(64);
  const rows=[{storage_provider:'LOCAL',storage_key:key,file_size_bytes:4,checksum}];
  verifyDocumentInventory(rows,[['','directory'],[key,4,checksum]]);
  for(const entries of [[],[[key,3,checksum]],[[key,4,'b'.repeat(64)]],[[key,'directory']]])
    assert.throws(()=>verifyDocumentInventory(rows,entries),e=>e.safeCode==='FM03_DOCUMENT_BYTES_NOT_RECOVERABLE');
  for(const change of [d=>d.storage_provider='REMOTE',d=>d.storage_key='../escape',d=>d.checksum=null]){
    const bad=structuredClone(rows);change(bad[0]);assert.throws(()=>verifyDocumentInventory(bad,[[key,4,checksum]]));
  }
});
test('the coordinator has no Linux execution or configurable database/source escape hatch',async()=>{
  if(process.platform!=='darwin')await assert.rejects(upgrade(),e=>e.safeCode==='FM03_NONROOT_MAC_REQUIRED');
});

test('database preservation retains exact PostgreSQL numeric bytes beyond JavaScript precision',async()=>{
  const read=bytes=>fm03Snapshot({$queryRawUnsafe:async sql=>sql.includes('pg_tables')?[{tablename:'payments'}]:[{bytes}]});
  const first=await read('{"id":"preserved","amount":9007199254740992.0001}');
  const changed=await read('{"id":"preserved","amount":9007199254740992.0002}');
  assert.equal(first.payments[0].amount,changed.payments[0].amount);
  assert.notEqual(digest(first),digest(changed));
});

test('R16 session epoch requires observed authentication and cleared commit markers',()=>{
  const row=(company,epoch,writer=null)=>({company_id:company,epoch:Number(epoch),last_writer_tx:writer,
    __fm03_exact_row_json:'{"epoch":'+epoch+',"company_id":'+JSON.stringify(company)+',"last_writer_tx":'+JSON.stringify(writer)+'}'});
  const table='xp_company_authority_epoch',own='synthetic',foreign='foreign';
  const sortRows=v=>v[table].sort((a,b)=>JSON.stringify(Object.fromEntries(Object.entries(a).sort())).localeCompare(JSON.stringify(Object.fromEntries(Object.entries(b).sort()))));
  const snapshot=(epoch,writer=null,foreignEpoch='4')=>{
    const v={[table]:[row(own,epoch,writer),row(foreign,foreignEpoch)]};sortRows(v);return v;
  };
  const before=snapshot('9007199254740992');
  const good=snapshot('9007199254741013');
  normalizeFm03SessionEpoch(before,good,own,9,3);assert.deepEqual(good,before);
  const noRotations=snapshot('9007199254741010');
  normalizeFm03SessionEpoch(before,noRotations,own,9,0);assert.deepEqual(noRotations,before);
  for(const epoch of ['9007199254741012','9007199254741014','9007199254740992'])
    assert.throws(()=>normalizeFm03SessionEpoch(before,snapshot(epoch),own,9,3),e=>e.safeCode==='FM03_AUTHORITY_EPOCH_UNEXPECTED_DELTA');
  assert.throws(()=>normalizeFm03SessionEpoch(before,snapshot('9007199254741010','10'),own,9,0));
  assert.throws(()=>normalizeFm03SessionEpoch(snapshot('9007199254740992','10'),snapshot('9007199254741010'),own,9,0));
  for(const count of [undefined,-1,0.5])assert.throws(()=>normalizeFm03SessionEpoch(before,snapshot('9007199254741010'),own,9,count));
  const foreignChanged=snapshot('9007199254741010',null,'5');
  normalizeFm03SessionEpoch(before,foreignChanged,own,9,0);assert.notDeepEqual(foreignChanged,before);
  assert.throws(()=>normalizeFm03SessionEpoch(before,{[table]:[]},own,9,0));
  assert.throws(()=>normalizeFm03SessionEpoch(before,snapshot('9007199254741010'),own,0,0));
  normalizeFm03SessionEpoch({}, {},own,9);
  const old={...snapshot('0'),user_sessions:[{id:'old',user_id:'actor',revoked_at:'old'}]};
  const current=()=>({...snapshot('3'),user_sessions:[...old.user_sessions,{id:'new',user_id:'actor',revoked_at:'new'}]});
  const evidence={login:1,logout:1,csrf:1},valid=current();
  normalizeObservedAuthEpoch(old,valid,own,['actor'],evidence);assert.deepEqual(valid[table],old[table]);
  for(const bad of [undefined,{login:2,logout:1,csrf:1},{login:1,logout:0,csrf:1},{login:1,logout:1,csrf:0}])
    assert.throws(()=>normalizeObservedAuthEpoch(old,current(),own,['actor'],bad));
  for(const change of [r=>r.user_sessions[1].user_id='foreign',r=>r.user_sessions[1].revoked_at=null,
    r=>r.user_sessions[1].id='old',r=>r.user_sessions.shift()])
    {const bad=current();change(bad);assert.throws(()=>normalizeObservedAuthEpoch(old,bad,own,['actor'],evidence));}
  normalizeObservedAuthEpoch({}, {},own,[],undefined);
});
test('native auth observer counts completed responses once and rejects ambiguous evidence',()=>{
  function request(o,method,path,status,events=['finish','close']){
    const callbacks={};let next=0;
    const res={statusCode:status,once:(k,fn)=>callbacks[k]=fn};
    o.middleware({method,path},res,()=>next++);
    assert.equal(next,1);for(const e of events)callbacks[e]?.();
    return e=>callbacks[e]?.();
  }
  const o=createAuthEpochObserver();
  request(o,'POST','/api/v1/auth/login',201);request(o,'POST','/api/v1/auth/logout',204);
  const cursor=o.checkpoint();
  request(o,'POST','/api/v1/auth/login',201);
  const done=request(o,'GET','/api/v1/auth/csrf',200);done('finish');done('close');
  request(o,'GET','/api/v1/auth/csrf',401);request(o,'OPTIONS','/api/v1/auth/csrf',204);
  request(o,'GET','/api/v1/projects',200);request(o,'POST','/api/v1/auth/logout',204);
  assert.deepEqual(o.since(cursor),{login:1,logout:1,csrf:1});
  assert.deepEqual(o.since(0),{login:2,logout:2,csrf:1});
  for(const c of [-1,99,0.5,undefined])assert.throws(()=>o.since(c));
  const pending=createAuthEpochObserver(),finish=request(pending,'GET','/api/v1/auth/csrf',200,[]);
  assert.throws(()=>pending.checkpoint());finish('finish');assert.equal(pending.since(0).csrf,1);
  for(const args of [['GET','/api/v1/auth/csrf',200,['close']],['GET','/api/v1/auth/csrf',500],
    ['GET','/api/v1/auth/csrf',204],['GET','/api/v1/AUTH/csrf/',200]]){
    const bad=createAuthEpochObserver();request(bad,...args);assert.throws(()=>bad.checkpoint());
  }
});
