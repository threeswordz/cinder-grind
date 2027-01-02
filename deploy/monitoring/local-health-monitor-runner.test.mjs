import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,readFile,rm,realpath,symlink,link,chmod,unlink,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import {encryptedCopyEvidence} from '../recovery/encrypted-copy-evidence.mjs';
import {runLocalHealthMonitor,readLocalHealthMonitor} from './local-health-monitor-runner.mjs';
const release={commit:'a'.repeat(40),tree:'b'.repeat(40)};
const cli=fileURLToPath(new URL('./local-health-monitor-runner.mjs',import.meta.url));
const stateFile='incident-state.json',pendingFile='.incident-pending',lockFile='.incident-lock';
const quiet=state=>assert.equal(state.productionAuthorized,false);
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {resolve,promise};};
async function copy(root,{ageMs=1000,releaseCommit=release.commit}={}){
 await mkdir(root,{mode:0o700});
 for(const name of ['database.enc','documents.enc','manifest.enc','ready.enc'])await writeFile(join(root,name),'SYNTHETIC:'+name,{mode:0o600});
 const receipt=JSON.stringify({version:1,releaseCommit,capturedAt:new Date(Date.now()-ageMs).toISOString().replace(/\.000Z$/u,'Z')});
 await writeFile(join(root,'receipt.json'),receipt,{mode:0o600});
 const receiptSha256=createHash('sha256').update(receipt).digest('hex');
 const {fingerprint:expectedFingerprint}=await encryptedCopyEvidence({root,receiptSha256});
 return {root,receiptSha256,expectedFingerprint};
}
async function server(control,fn){
 const s=createServer(async(req,res)=>{
  control.requests++;
  // Tests can pause actual requests while the runner holds its own exclusive lock.
  if(control.pause){control.pause.enter.resolve();await control.pause.release.promise;}
  if(res.destroyed)return;
  const ready=req.url.endsWith('/ready'),mode=ready?control.ready:control.live;
  res.setHeader('content-type','application/json');
  if(mode==='http'){res.writeHead(503).end('PRIVATE_BODY');return;}
  const row={status:'ok',timestamp:new Date(Date.now()-(mode==='stale'?300001:0)).toISOString()};
  if(ready){
   Object.assign(row,{database:'ok',documentStorage:'ok'});
   if(mode!=='legacy')row.release=mode==='wrong'?{commit:'c'.repeat(40),tree:release.tree}:release;
  }
  if(mode==='malformed')row.private='PRIVATE_BODY';
  res.end(JSON.stringify(row));
 });
 await new Promise((ok,fail)=>{s.once('error',fail);s.listen(0,'127.0.0.1',ok);});
 try{return await fn('http://127.0.0.1:'+s.address().port);}
 finally{s.closeAllConnections();await new Promise(r=>s.close(r));}
}
async function fixture(fn,copyOptions){
 const root=await mkdtemp(join(await realpath(tmpdir()),'erp-inf05-private-'));
 const stateDir=join(root,'state');
 await mkdir(stateDir,{mode:0o700});
 const backupCopy=await copy(join(root,'copy'),copyOptions);
 const control={live:'ok',ready:'ok',requests:0,pause:null};
 try{return await server(control,origin=>fn({root,stateDir,control,backupCopy,config:{synthetic:true,stateDir,origin,expectedRelease:release,backupCopy}}));}
 finally{await rm(root,{recursive:true,force:true});}
}
const tick=(config,expectedRevision,extra={})=>runLocalHealthMonitor({...config,expectedRevision,...extra});
const bytes=dir=>readFile(join(dir,stateFile),'utf8');
const args=(c,mode,rev)=>['--synthetic',mode,c.stateDir,c.origin,c.expectedRelease.commit,c.expectedRelease.tree,c.backupCopy.root,c.backupCopy.receiptSha256,c.backupCopy.expectedFingerprint,...(rev===undefined?[]:[String(rev)])];
async function launch(c,mode,rev,rest=[]){
 return launchCommand(cli,[...args(c,mode,rev),...rest]);
}
async function launchCommand(entry,argv){
 const child=spawn(process.execPath,[entry,...argv],{stdio:['ignore','pipe','pipe']});
 let stdout='',stderr='';child.stdout.setEncoding('utf8').on('data',x=>stdout+=x);child.stderr.setEncoding('utf8').on('data',x=>stderr+=x);
 return {child,done:once(child,'close').then(([code,signal])=>({code,signal,result:stdout?JSON.parse(stdout):null,stderr}))};
}
function noLeak(value,config){
 const json=JSON.stringify(value);
 for(const marker of [config.origin,config.stateDir,config.backupCopy.root,config.backupCopy.receiptSha256,config.backupCopy.expectedFingerprint,release.commit,release.tree,'PRIVATE_BODY'])assert(!json.includes(marker));
 quiet(value);
}
test('actual CLI processes preserve incident continuity, deduplication, unknown and fresh recovery across restart',()=>fixture(async({config,control,stateDir})=>{
 let p=await (await launch(config,'run',0)).done;assert.equal(p.code,0);assert.equal(p.result.revision,1);assert.equal(p.result.status,'SYNTHETIC_HEALTH_VERIFIED');noLeak(p.result,config);
 control.live='http';
 p=await (await launch(config,'run',1)).done;assert.equal(p.code,1);assert.equal(p.result.status,'SYNTHETIC_HOLD');assert.equal(p.result.conditions.health.incident.openedRevision,2);
 control.live='http';p=await (await launch(config,'run',2)).done;assert.equal(p.result.conditions.health.incident.failureCount,2);assert.equal(p.result.history.filter(e=>e.condition==='health'&&e.action==='OPENED').length,1);
 control.live='malformed';p=await (await launch(config,'run',3)).done;assert.equal(p.result.conditions.health.code,'HEALTH_RESPONSE_INVALID');assert.equal(p.result.history.at(-1).action,'CHANGED');noLeak(p.result,config);
 control.live='ok';control.ready='wrong';p=await (await launch(config,'run',4)).done;assert.equal(p.result.conditions.health.status,'UNKNOWN');assert.equal(p.result.conditions.health.incident.openedRevision,2);assert.equal(p.result.conditions.release.code,'HEALTH_RELEASE_MISMATCH');noLeak(p.result,config);
 const count=control.requests,prior=await bytes(stateDir);p=await (await launch(config,'read')).done;
 assert.equal(p.code,1);assert.equal(p.result.status,'HISTORICAL_READBACK');assert.equal(p.result.currentObservation,false);assert.equal(control.requests,count);assert.equal(await bytes(stateDir),prior);
 control.ready='ok';p=await (await launch(config,'run',5)).done;assert.equal(p.code,0);assert.equal(p.result.status,'SYNTHETIC_RECOVERED');assert.deepEqual(p.result.recoveredOnLastObservation,['health','release']);assert.equal(p.result.ongoing.length,0);noLeak(p.result,config);
 assert.deepEqual(await readdir(stateDir),[stateFile]);
 const state=await bytes(stateDir);for(const marker of [config.origin,config.stateDir,config.backupCopy.root,config.backupCopy.receiptSha256,config.backupCopy.expectedFingerprint,release.commit,release.tree,'PRIVATE_BODY'])assert(!state.includes(marker));
}));
test('stale and unstamped health cannot clear an ongoing readiness failure; actual fresh expected release can',()=>fixture(async({config,control})=>{
 control.ready='http';let r=await tick(config,0);assert.equal(r.conditions.readiness.code,'HEALTH_HTTP_FAILURE');
 control.ready='stale';r=await tick(config,1);assert.equal(r.conditions.readiness.code,'HEALTH_RESPONSE_INVALID');assert.equal(r.conditions.readiness.incident.openedRevision,1);
 control.ready='legacy';r=await tick(config,2);assert.equal(r.conditions.release.code,'HEALTH_RELEASE_MISSING');assert.equal(r.conditions.readiness.status,'UNKNOWN');assert.equal(r.conditions.readiness.incident.openedRevision,1);
 control.ready='ok';r=await tick(config,3);assert.deepEqual(r.recoveredOnLastObservation,['readiness','release']);assert.equal(r.status,'SYNTHETIC_RECOVERED');
}));
test('actual pinned ciphertext tamper opens backup incident; identical verified bytes restore without repin',()=>fixture(async({config,backupCopy})=>{
 let r=await tick(config,0);assert.equal(r.status,'SYNTHETIC_HEALTH_VERIFIED');
 const p=join(backupCopy.root,'database.enc'),original=await readFile(p);
 await writeFile(p,'TAMPERED');r=await tick(config,1);assert.equal(r.conditions.backup.code,'FRESHNESS_COPY_UNVERIFIED');assert.equal(r.conditions.backup.incident.openedRevision,2);
 await writeFile(p,original);r=await tick(config,2);assert.equal(r.status,'SYNTHETIC_RECOVERED');assert.deepEqual(r.recoveredOnLastObservation,['backup']);assert.equal(r.copyPinReplacedOnLastObservation,false);noLeak(r,config);
}));
test('canonical and symlink CLI entry share the exact lifecycle and fail closed for invalid input',()=>fixture(async({config,root,stateDir,control})=>{
 const alias=join(root,'monitor-link.mjs');await symlink(cli,alias);
 let p=await (await launch(config,'run',0)).done;
 assert.equal(p.code,0);assert.equal(p.result.status,'SYNTHETIC_HEALTH_VERIFIED');assert.equal(p.result.revision,1);
 p=await (await launchCommand(alias,args(config,'run',1))).done;
 assert.equal(p.code,0);assert(p.result,'symlink CLI must emit its observation');assert.equal(p.result.status,'SYNTHETIC_HEALTH_VERIFIED');assert.equal(p.result.revision,2);
 noLeak(p.result,config);assert.equal(p.stderr,'');
 const prior=await bytes(stateDir),count=control.requests;
 for(const entry of [cli,alias]){
  const invalid=args(config,'run',2);invalid[0]='--not-synthetic';
  p=await (await launchCommand(entry,invalid)).done;
  assert.equal(p.code,1);assert.equal(p.result.status,'SYNTHETIC_HOLD');assert.equal(p.result.code,'MONITOR_INPUT_INVALID');
  noLeak(p.result,config);assert.equal(p.stderr,'');
  assert.equal(control.requests,count);assert.equal(await bytes(stateDir),prior);assert.deepEqual(await readdir(stateDir),[stateFile]);
 }
}));
test('import-only entry with complete CLI arguments never probes, prints, or writes',()=>fixture(async({config,root,stateDir,control})=>{
 const wrapper=join(root,'import-only.mjs');
 await writeFile(wrapper,'import '+JSON.stringify(new URL('./local-health-monitor-runner.mjs',import.meta.url).href)+';\n',{mode:0o600});
 const p=await (await launchCommand(wrapper,args(config,'run',0))).done;
 assert.equal(p.code,0);assert.equal(p.result,null);assert.equal(p.stderr,'');
 const evaluated=await (await launchCommand('--input-type=module',['--eval',await readFile(wrapper,'utf8')])).done;
 assert.equal(evaluated.code,0);assert.equal(evaluated.result,null);assert.equal(evaluated.stderr,'');
 assert.equal(control.requests,0);assert.deepEqual(await readdir(stateDir),[]);
}));
test('stale 24h copy stays open; ordinary retry refuses repin; explicit CAS replacement needs old pins and fresh new proof',()=>fixture(async({config,root,stateDir,control})=>{
 let r=await tick(config,0);assert.equal(r.conditions.backup.code,'FRESHNESS_24H_EXCEEDED');assert.equal(r.conditions.backup.incident.openedRevision,1);
 const initial=await bytes(stateDir),newCopy=await copy(join(root,'fresh'));
 const next={...config,backupCopy:newCopy},wrong={...config.backupCopy,receiptSha256:'e'.repeat(64)};
 const count=control.requests;
 r=await tick(next,1);assert.equal(r.code,'MONITOR_PIN_MISMATCH');assert.equal(control.requests,count);
 r=await tick(next,1,{priorBackupCopy:wrong});assert.equal(r.code,'MONITOR_PIN_MISMATCH');assert.equal(await bytes(stateDir),initial);
 r=await tick(next,0,{priorBackupCopy:config.backupCopy});assert.equal(r.code,'MONITOR_INPUT_INVALID');
 const staleReplacement=await copy(join(root,'stale-replacement'),{ageMs:86400000+5000});
 r=await tick({...config,backupCopy:staleReplacement},1,{priorBackupCopy:config.backupCopy});assert.equal(r.code,'MONITOR_REPLACEMENT_UNVERIFIED');assert.equal(await bytes(stateDir),initial);
 const foreign=await copy(join(root,'foreign'),{releaseCommit:'c'.repeat(40)});
 r=await tick({...config,backupCopy:foreign},1,{priorBackupCopy:config.backupCopy});assert.equal(r.code,'MONITOR_REPLACEMENT_UNVERIFIED');assert.equal(await bytes(stateDir),initial);
 const p=await (await launch(next,'replace-copy',1,[config.backupCopy.root,config.backupCopy.receiptSha256,config.backupCopy.expectedFingerprint])).done;
 r=p.result;assert.equal(p.code,0);assert.equal(r.status,'SYNTHETIC_RECOVERED');assert.deepEqual(r.recoveredOnLastObservation,['backup']);assert.equal(r.copyPinReplacedOnLastObservation,true);
 assert.equal((await readLocalHealthMonitor(config)).code,'MONITOR_PIN_MISMATCH');assert.equal((await readLocalHealthMonitor(next)).status,'HISTORICAL_READBACK');
 r=await tick(next,1,{priorBackupCopy:config.backupCopy});assert.equal(r.code,'MONITOR_REVISION_MISMATCH');
 noLeak(p.result,next);assert(!JSON.stringify(p.result).includes(config.backupCopy.receiptSha256));
},{ageMs:86400000+5000}));
test('wrong address, wrong release, sibling state, stale revision, missing state and legacy inputs never probe or overwrite',()=>fixture(async({config,root,stateDir,control})=>{
 assert.equal((await tick(config,1)).code,'MONITOR_STATE_MISSING');
 assert.equal((await readLocalHealthMonitor(config)).code,'MONITOR_STATE_MISSING');assert.equal(control.requests,0);
 await tick(config,0);const prior=await bytes(stateDir),count=control.requests;
 for(const [input,rev,code] of [[config,0,'MONITOR_STATE_ALREADY_EXISTS'],[config,2,'MONITOR_REVISION_MISMATCH'],
  [{...config,expectedRelease:{...release,tree:'c'.repeat(40)}},1,'MONITOR_PIN_MISMATCH'],[{...config,origin:'http://127.0.0.1:1'},1,'MONITOR_PIN_MISMATCH'],
  [{...config,origin:'http://localhost:1'},1,'MONITOR_INPUT_INVALID'],[{...config,synthetic:false},1,'MONITOR_INPUT_INVALID'],
  [{...config,backupCopy:undefined},1,'MONITOR_INPUT_INVALID'],[{...config,observation:{status:'LOCAL_HEALTH_PASS'}},1,'MONITOR_INPUT_INVALID']]){
  const r=await tick(input,rev);assert.equal(r.code,code);
 }
 assert.equal(control.requests,count);assert.equal(await bytes(stateDir),prior);
 const sibling=join(root,'sibling');await mkdir(sibling,{mode:0o700});await writeFile(join(sibling,stateFile),prior,{mode:0o600});
 assert.equal((await tick({...config,stateDir:sibling},1)).code,'MONITOR_PIN_MISMATCH');assert.equal(await bytes(sibling),prior);
 // A different real loopback instance with the same expected release cannot
 // adopt the previous instance's state just by reporting the same stamp.
 await server({requests:0,live:'ok',ready:'ok'},async origin=>assert.equal((await tick({...config,origin},1)).code,'MONITOR_PIN_MISMATCH'));
 assert.equal(control.requests,count);
}));
test('concurrent processes have a single writer, readback holds, stale replay denied after commit',()=>fixture(async({config,stateDir,control})=>{
 await tick(config,0);const prior=await bytes(stateDir);
 control.pause={enter:deferred(),release:deferred()};
 const first=await launch(config,'run',1);
 try{
  await control.pause.enter.promise;
  const second=await (await launch(config,'run',1)).done;assert.equal(second.result.code,'MONITOR_BUSY_OR_INTERRUPTED');
  assert.equal((await readLocalHealthMonitor(config)).code,'MONITOR_BUSY_OR_INTERRUPTED');
  assert.equal(await bytes(stateDir),prior);
 }finally{control.pause.release.resolve();}
 const settled=await first.done;assert.equal(settled.code,0);assert.equal(settled.result.revision,2);
 assert.equal((await tick(config,1)).code,'MONITOR_REVISION_MISMATCH');assert.equal((await readLocalHealthMonitor(config)).revision,2);
 assert.deepEqual(await readdir(stateDir),[stateFile]);
}));
test('interrupted process and partial pending observation never auto-clear, repin, or overwrite prior state',()=>fixture(async({config,stateDir,control})=>{
 await tick(config,0);const prior=await bytes(stateDir);
 control.pause={enter:deferred(),release:deferred()};
 const first=await launch(config,'run',1);
 try{
  await control.pause.enter.promise;assert(await readFile(join(stateDir,lockFile)).then(()=>true));
  first.child.kill('SIGKILL');const result=await first.done;assert.equal(result.signal,'SIGKILL');
 }finally{control.pause.release.resolve();control.pause=null;}
 assert.equal(await bytes(stateDir),prior);assert.equal((await tick(config,1)).code,'MONITOR_BUSY_OR_INTERRUPTED');
 // Disposable fixture operator verifies child has exited and removes only its
 // lock. A partial pending file is independent evidence of interruption.
 await unlink(join(stateDir,lockFile));await writeFile(join(stateDir,pendingFile),'{"state":',{mode:0o600});
 assert.equal((await tick(config,1)).code,'MONITOR_BUSY_OR_INTERRUPTED');assert.equal(await bytes(stateDir),prior);
 assert.equal(await readFile(join(stateDir,pendingFile),'utf8'),'{"state":');
 assert.equal((await readLocalHealthMonitor(config)).code,'MONITOR_BUSY_OR_INTERRUPTED');
 await unlink(join(stateDir,pendingFile));
 const retry=await tick(config,1);assert.equal(retry.revision,2);assert.equal(retry.copyPinReplacedOnLastObservation,false);assert.deepEqual(await readdir(stateDir),[stateFile]);
}));
test('corrupt, public, linked, oversized and unrelated files fail closed; explicit private fixture restoration permits safe retry',()=>fixture(async({config,stateDir,root,control})=>{
 await tick(config,0);const p=join(stateDir,stateFile),prior=await bytes(stateDir),count=control.requests;
 await writeFile(p,prior.replace('WITHIN_24H_RPO','PRIVATE_BODY'));assert.equal((await tick(config,1)).code,'MONITOR_STATE_OR_OBSERVATION_INVALID');assert.equal((await readLocalHealthMonitor(config)).code,'MONITOR_STATE_OR_OBSERVATION_INVALID');
 await writeFile(p,prior);await chmod(p,0o644);assert.equal((await tick(config,1)).code,'MONITOR_STATE_UNSAFE');await chmod(p,0o600);
 const alias=join(root,'alias');await link(p,alias);assert.equal((await tick(config,1)).code,'MONITOR_STATE_UNSAFE');await unlink(alias);
 await unlink(p);await writeFile(alias,prior,{mode:0o600});await symlink(alias,p);assert.equal((await tick(config,1)).code,'MONITOR_STATE_UNSAFE');assert.equal(await readFile(alias,'utf8'),prior);
 await unlink(p);await writeFile(p,'x'.repeat(65537),{mode:0o600});assert.equal((await tick(config,1)).code,'MONITOR_STATE_UNSAFE');
 await writeFile(p,prior);await writeFile(join(stateDir,'unrelated'),'PRIVATE_BODY',{mode:0o600});assert.equal((await tick(config,1)).code,'MONITOR_UNEXPECTED_FILE');assert.equal(await readFile(join(stateDir,'unrelated'),'utf8'),'PRIVATE_BODY');await unlink(join(stateDir,'unrelated'));
 await chmod(stateDir,0o755);assert.equal((await tick(config,1)).code,'MONITOR_DIRECTORY_HOLD');await chmod(stateDir,0o700);
 const dirAlias=join(root,'dir-alias');await symlink(stateDir,dirAlias);assert.equal((await tick({...config,stateDir:dirAlias},1)).code,'MONITOR_DIRECTORY_HOLD');
 assert.equal(control.requests,count);assert.equal(await bytes(stateDir),prior);
 assert.equal((await tick(config,1)).revision,2);
}));
test('state changed outside the cooperating lock during sampling is never overwritten; retained revision detects rollback',()=>fixture(async({config,stateDir,control})=>{
 await tick(config,0);const first=await bytes(stateDir);
 await tick(config,1);const second=await bytes(stateDir);assert.notEqual(first,second);
 control.pause={enter:deferred(),release:deferred()};
 const inFlight=tick(config,2);
 try{
  await control.pause.enter.promise;
  // An independent fixture operator intentionally restores an older valid
  // state before publication. The runner must not overwrite this change.
  await writeFile(join(stateDir,stateFile),first);
 }finally{control.pause.release.resolve();}
 const r=await inFlight;control.pause=null;
 assert.equal(r.code,'MONITOR_REVISION_MISMATCH');assert.equal(await bytes(stateDir),first);
 assert.equal((await tick(config,2)).code,'MONITOR_REVISION_MISMATCH');
 assert.equal((await readLocalHealthMonitor(config)).revision,1);
 // The fixture owner restores its independently retained exact valid state.
 await writeFile(join(stateDir,stateFile),second);
 assert.equal((await tick(config,2)).revision,3);
}));
