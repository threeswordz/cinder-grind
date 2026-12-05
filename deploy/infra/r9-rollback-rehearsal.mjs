// Disposable rollback integration. Never accepts a host path, command, URL,
// credential or actual release. All writes and child processes are fixtures.
import {createHash} from 'node:crypto';
import {mkdtempSync,realpathSync,lstatSync,mkdirSync,writeFileSync,readFileSync,readlinkSync,symlinkSync,renameSync,rmSync} from 'node:fs';
import {join,dirname,basename} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {fork} from 'node:child_process';
import {createServer} from 'node:http';
import {verifyArtifactInventory} from './r6-release-evidence.mjs';
import {probeLocalHealth} from '../monitoring/local-health-probe.mjs';
import {rehearseRollbackCompatibility} from './r13-rollback-compatibility.mjs';
const names=['release.json','migration.sql','web.txt'];
const prefix='erp-infra-r9-rollback-';
const deadline=3000;
const hash=b=>createHash('sha256').update(b).digest('hex');
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===[...keys].sort().join(',');
const sha=v=>typeof v==='string'&&/^[a-f0-9]{40}$/u.test(v);
const pin=v=>exact(v,['commit','tree'])&&sha(v.commit)&&sha(v.tree);
const same=(a,b)=>pin(a)&&pin(b)&&a.commit===b.commit&&a.tree===b.tree;
const flags={productionAuthorized:false,hostExecutionVerified:false,httpsSmokeVerified:false,databaseCompatibilityVerified:false,rtoVerified:false};
const need=(ok,code)=>{if(!ok)throw Error(code);};
function metadata(bytes){
 const v=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
 need(exact(v,['source','ready'])&&pin(v.source)&&typeof v.ready==='boolean','FIXTURE_METADATA_INVALID');return v;
}
function prepare(root,fixture){
 need(exact(fixture,['manifest','files'])&&exact(fixture.manifest,['source','files'])&&pin(fixture.manifest.source)&&exact(fixture.files,names),'FIXTURE_SHAPE_INVALID');
 const m=fixture.manifest;
 need(Array.isArray(m.files)&&m.files.length===names.length&&m.files.every(e=>exact(e,['path','bytes','sha256'])&&names.includes(e.path))&&new Set(m.files.map(e=>e.path)).size===names.length,'FIXTURE_MANIFEST_INVALID');
 for(const n of names)need(Buffer.isBuffer(fixture.files[n])&&fixture.files[n].length>0&&fixture.files[n].length<=65536,'FIXTURE_BYTES_INVALID');
 const manifest=structuredClone(m),path=join(root,'releases',manifest.source.commit);mkdirSync(path,{mode:0o700});
 for(const n of names)writeFileSync(join(path,n),fixture.files[n],{mode:0o600,flag:'wx'});
 const observed=metadata(readFileSync(join(path,'release.json'))).source;
 need(verifyArtifactInventory(path,manifest,observed).status==='CANDIDATE_ARTIFACT_BYTES_MATCH','FIXTURE_ARTIFACT_HOLD');
 return {path,manifest};
}
function readback(root,release){
 const target='releases/'+release.manifest.source.commit,link=join(root,'current');
 need(lstatSync(link).isSymbolicLink()&&readlinkSync(link)===target&&realpathSync(link)===release.path,'POINTER_READBACK_HOLD');
 const observed=metadata(readFileSync(join(link,'release.json'))).source;
 need(verifyArtifactInventory(release.path,release.manifest,observed).status==='CANDIDATE_ARTIFACT_BYTES_MATCH','FIXTURE_ARTIFACT_HOLD');
}
function receive(child,kind,send){
 return new Promise((resolve,reject)=>{
  let timer;
  const clean=()=>{clearTimeout(timer);child.off('message',msg);child.off('exit',exit);child.off('error',error);};
  const done=(err,value)=>{clean();err?reject(err):resolve(value);};
  const msg=v=>{if(v?.kind===kind)done(null,v);else done(Error('FIXTURE_PROTOCOL_HOLD'));};
  const exit=()=>done(Error('FIXTURE_CHILD_EXITED'));const error=()=>done(Error('FIXTURE_CHILD_ERROR'));
  child.on('message',msg);child.once('exit',exit);child.once('error',error);
  timer=setTimeout(()=>done(Error('FIXTURE_CHILD_TIMEOUT')),deadline);
  if(send)try{child.send(send,e=>{if(e)done(Error('FIXTURE_CHILD_ERROR'));});}catch{done(Error('FIXTURE_CHILD_ERROR'));}
 });
}
async function stop(child){
 if(!child||child.exitCode!==null||child.signalCode!==null||!child.pid)return;
 await new Promise((resolve,reject)=>{
  let forced=false;
  const kill=setTimeout(()=>{forced=true;child.kill('SIGKILL');},deadline);
  const limit=setTimeout(()=>{child.off('exit',exited);clearTimeout(kill);reject(Error('FIXTURE_STOP_TIMEOUT'));},deadline*2);
  const exited=()=>{clearTimeout(kill);clearTimeout(limit);forced?reject(Error('FIXTURE_STOP_FORCED')):resolve();};
  child.once('exit',exited);child.kill('SIGTERM');
 });
}
async function smoke(origin,release){
 const health=await probeLocalHealth({origin,timeoutMs:deadline});
 need(health.status==='LOCAL_HEALTH_PASS','FIXTURE_HEALTH_HOLD');
 const res=await fetch(origin+'/',{redirect:'error',signal:AbortSignal.timeout(deadline)});
 const expected=release.manifest.files.find(e=>e.path==='web.txt');
 if(res.status!==200||res.headers.get('x-fixture-release')!==release.manifest.source.commit||res.headers.get('content-length')!==String(expected.bytes)){await res.body?.cancel();throw Error('FIXTURE_WEB_HOLD');}
 const reader=res.body.getReader();const h=createHash('sha256');let count=0;
 try{for(;;){const {done,value}=await reader.read();if(done)break;count+=value.byteLength;need(count<=expected.bytes,'FIXTURE_WEB_HOLD');h.update(value);}}
 finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
 need(count===expected.bytes&&h.digest('hex')===expected.sha256,'FIXTURE_WEB_HOLD');
}
// Input consists only of tiny synthetic fixture bytes and caller-provided
// manifests. These are not independently attested Git or real migration data.
export async function rehearseDisposableRollback(input){
 let root,child,stage='fixture',result;const completed=[];
 try{
  need(exact(input,['purpose','current','previous'])&&input.purpose==='synthetic-rollback-rehearsal','FIXTURE_SHAPE_INVALID');
  root=mkdtempSync(join(realpathSync(tmpdir()),prefix));mkdirSync(join(root,'releases'),{mode:0o700});
  const current=prepare(root,input.current);
  need(input.previous?.manifest?.source?.commit!==current.manifest.source.commit,'FIXTURE_SOURCE_COLLISION');
  const previous=prepare(root,input.previous);
  completed.push('artifacts-verified');
  stage='compatibility';
  const compatibility=rehearseRollbackCompatibility(readFileSync(join(previous.path,'migration.sql')),readFileSync(join(current.path,'migration.sql')));
  need(compatibility.code!=='MIGRATION_HISTORY_HOLD','FIXTURE_MIGRATION_BYTES_DIFFER');
  need(compatibility.status==='DISPOSABLE_ROLLBACK_OPERATOR_GIT_PASS','FIXTURE_ROLLBACK_OPERATOR_HOLD');
  completed.push('fixture-migration-bytes-equal','fixture-rollback-operator-git-pass');
  const start=async release=>{
   readback(root,release);
   child=fork(fileURLToPath(import.meta.url),['--fixture-child'],{cwd:root,execArgv:[],env:{TMPDIR:dirname(root)},stdio:['ignore','ignore','ignore','ipc']});
   // Consume errors even if outside the specific IPC wait window.
   child.on('error',()=>{});
   const msg=await receive(child,'started');
   need(same(msg.source,release.manifest.source)&&Number.isInteger(msg.port)&&msg.port>0&&msg.port<=65535,'FIXTURE_START_IDENTITY_HOLD');
   return 'http://127.0.0.1:'+msg.port;
  };
  stage='current';symlinkSync('releases/'+current.manifest.source.commit,join(root,'current'));
  const origin=await start(current);await smoke(origin,current);completed.push('current-smoke-pass');
  stage='offline';await receive(child,'offline',{kind:'offline'});
  const health=await probeLocalHealth({origin,timeoutMs:deadline});
  const web=await fetch(origin+'/',{redirect:'error',signal:AbortSignal.timeout(deadline)});const status=web.status;await web.body?.cancel();
  need(health.liveness.ok===true&&health.readiness.code==='HEALTH_HTTP_FAILURE'&&status===503,'FIXTURE_OFFLINE_HOLD');
  completed.push('current-traffic-held');
  stage='stop';need(child.exitCode===null&&child.signalCode===null,'FIXTURE_CHILD_EXITED');await stop(child);child=null;completed.push('current-process-exited');
  stage='switch';
  readback(root,current);
  need(verifyArtifactInventory(previous.path,previous.manifest,metadata(readFileSync(join(previous.path,'release.json'))).source).status==='CANDIDATE_ARTIFACT_BYTES_MATCH','FIXTURE_ARTIFACT_HOLD');
  symlinkSync('releases/'+previous.manifest.source.commit,join(root,'next'));
  renameSync(join(root,'next'),join(root,'current'));readback(root,previous);completed.push('atomic-pointer-readback');
  stage='previous';const rollbackOrigin=await start(previous);await smoke(rollbackOrigin,previous);readback(root,previous);completed.push('previous-smoke-pass');
  result={status:'DISPOSABLE_ROLLBACK_REHEARSAL_PASS',completed,source:previous.manifest.source,compatibility,...flags};
 }catch(e){result={status:'HOLD',stage,code:typeof e.message==='string'&&/^FIXTURE_[A-Z_]+$|^POINTER_READBACK_HOLD$/u.test(e.message)?e.message:'FIXTURE_EXECUTION_HOLD',completed,...flags};}
 finally{
  try{await stop(child);}catch{result={status:'HOLD',stage:'cleanup',code:'FIXTURE_STOP_HOLD',completed,...flags};}
  if(root)try{rmSync(root,{recursive:true,force:true});}catch{result={status:'HOLD',stage:'cleanup',code:'FIXTURE_CLEANUP_HOLD',completed,...flags};}
 }
 return result;
}
function runFixtureChild(){
 const root=process.cwd();
 need(typeof process.send==='function'&&dirname(root)===realpathSync(tmpdir())&&basename(root).startsWith(prefix)&&realpathSync(root)===root,'FIXTURE_CHILD_SCOPE');
 const s=lstatSync(root);need(s.isDirectory()&&s.uid===process.getuid()&&!(s.mode&0o077),'FIXTURE_CHILD_SCOPE');
 const link=readlinkSync(join(root,'current'));need(/^releases\/[a-f0-9]{40}$/u.test(link)&&realpathSync(join(root,'current'))===join(root,link),'FIXTURE_CHILD_SCOPE');
 const m=metadata(readFileSync(join(root,link,'release.json'))),body=readFileSync(join(root,link,'web.txt'));
 need(link==='releases/'+m.source.commit&&body.length>0&&body.length<=65536,'FIXTURE_CHILD_SCOPE');let online=true;
 const server=createServer((q,r)=>{
  if(q.method!=='GET'){r.writeHead(405).end();return;}
  if(q.url==='/api/v1/health/live'||q.url==='/api/v1/health/ready'){
   const ready=q.url.endsWith('/ready');
   if(ready&&(!online||!m.ready)){r.writeHead(503).end();return;}
   r.setHeader('content-type','application/json');r.end(JSON.stringify({status:'ok',timestamp:new Date().toISOString(),...(ready?{database:'ok',documentStorage:'ok'}:{})}));return;
  }
  if(q.url==='/'&&online){r.writeHead(200,{'content-length':body.length,'x-fixture-release':m.source.commit});r.end(body);return;}
  r.writeHead(q.url==='/'?503:404).end();
 });
 process.on('disconnect',()=>{server.closeAllConnections();server.close(()=>process.exit(0));});
 process.on('message',v=>{if(v?.kind==='offline'){online=false;process.send({kind:'offline'});}});
 server.listen(0,'127.0.0.1',()=>process.send({kind:'started',source:m.source,port:server.address().port}));
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 if(process.argv.length===3&&process.argv[2]==='--fixture-child')runFixtureChild();else process.exitCode=2;
}
