import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {mkdtempSync,realpathSync,writeFileSync,readFileSync,rmSync,symlinkSync,linkSync,chmodSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
const exec=promisify(execFile),cli=fileURLToPath(new URL('./r8-readiness.mjs',import.meta.url));
const hash=b=>createHash('sha256').update(b).digest('hex'),raw=v=>Buffer.from(JSON.stringify(v)+'\n');
const mount=Buffer.from('20 19 8:1 / / rw - ext4 /dev/root rw\n22 20 8:2 / /srv/synthetic rw - ext4 /dev/data rw\n');
async function fixture(t,behavior){
 const root=mkdtempSync(join(realpathSync(tmpdir()),'erp-infra-r8-synthetic-'));let requests=[];
 const write=(name,b)=>writeFileSync(join(root,name),b,{mode:0o600});
 const server=createServer((q,s)=>{
  requests.push(q.url);if(behavior?.(q,s,write))return;
  s.setHeader('content-type','application/json');s.end(JSON.stringify({status:'ok',timestamp:new Date().toISOString(),...(q.url.endsWith('/ready')?{database:'ok',documentStorage:'ok'}:{})}));
 });
 await new Promise((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',ok);});
 t.after(async()=>{server.closeAllConnections();await new Promise(ok=>server.close(ok));rmSync(root,{recursive:true,force:true});});
 const releaseCommit='a'.repeat(40),storageDeploymentId='SYN_test',identity='b'.repeat(64);
 const manifest=raw({version:1,recoverySetId:'SYN-123',releaseCommit,storageDeploymentId,createdAt:'2026-12-01T00:00:00Z',documentFileCount:3,artifacts:{database:{file:'database.dump',bytes:100,sha256:'d'.repeat(64)},documents:{file:'documents.tar.gz',bytes:200,sha256:'e'.repeat(64)}}});
 const physical=raw({version:1,environment:'drill',startedAt:'2026-12-01T01:00:00Z',completedAt:'2026-12-01T01:30:00Z',durationSeconds:1800,databaseRestore:'PASS',migrationStatus:'PASS',documentMetadataContentConsistency:'PASS',documentRuntimeOwnership:'PASS',xpRuntimeRoleAdmission:'PENDING_SEPARATE_VERIFICATION',xpRestoreIdentitySha256:identity,recoveryManifestSha256:hash(manifest)});
 const runtime=raw({status:'XP_RESTORED_RUNTIME_PREFLIGHT_PASS',xpRestoreIdentitySha256:identity,verifiedAt:'2026-12-01T02:00:00.000Z',fullSecurityAdmission:false,recoveryManifestSha256:hash(manifest),physicalReceiptSha256:hash(physical)});
 const cfg={version:1,purpose:'synthetic-infra-readiness',mount:{mountId:'22',device:'8:2',root:'/',mountPoint:'/srv/synthetic',fsType:'ext4'},mountSha256:hash(mount),restore:{releaseCommit,storageDeploymentId,manifestSha256:hash(manifest),physicalSha256:hash(physical),runtimeSha256:hash(runtime),notBefore:'2026-12-01T01:00:00Z',observedAt:'2026-12-01T03:00:00Z'},origin:'http://127.0.0.1:'+server.address().port,timeoutMs:1000};
 write('mountinfo.txt',mount);write('manifest.json',manifest);write('restore-drill-evidence.json',physical);write('restored-runtime.json',runtime);
 const repin=()=>{const b=raw(cfg);write('expectation.json',b);return hash(b);};let pin=repin();
 const run=async(over=pin)=>{try{const r=await exec(process.execPath,[cli,root,over],{timeout:5000});assert.equal(r.stderr,'');return {exit:0,result:JSON.parse(r.stdout)};}catch(e){if(typeof e.code!=='number')throw e;assert.equal(e.stderr,'');return {exit:e.code,result:JSON.parse(e.stdout)};}};
 return {root,write,cfg,requests,run,repin:()=>{pin=repin();return pin;}};
}
const expectHold=(r,stage,code)=>{assert.equal(r.exit,1);assert.deepEqual(r.result,{status:'HOLD',stage,code,productionAuthorized:false,hostExecutionVerified:false,rtoVerified:false,fullSecurityAdmission:false});};
test('CLI composes actual file reads and two HTTP probes, with no production admission',async t=>{
 const f=await fixture(t),r=await f.run();assert.equal(r.exit,0);assert.equal(r.result.status,'SYNTHETIC_READINESS_COMPOSED_PASS');assert.equal(r.result.productionAuthorized,false);assert.equal(r.result.rtoVerified,false);assert.equal(r.result.fullSecurityAdmission,false);assert.deepEqual(f.requests.sort(),['/api/v1/health/live','/api/v1/health/ready']);
});
test('incorrect out-of-band expectation pin blocks all HTTP',async t=>{const f=await fixture(t);expectHold(await f.run('f'.repeat(64)),'fixture','EXPECTATION_PIN_MISMATCH');assert.deepEqual(f.requests,[]);});
test('mount bytes changed or repinned wrong topology blocks all HTTP',async t=>{const f=await fixture(t);const b=Buffer.from(mount.toString().replace('8:2','8:3'));f.write('mountinfo.txt',b);expectHold(await f.run(),'mount','MOUNT_PIN_MISMATCH');f.cfg.mountSha256=hash(b);f.repin();expectHold(await f.run(),'mount','MOUNT_IDENTITY_MISMATCH');assert.deepEqual(f.requests,[]);});
test('wrong restore receipt pin blocks all HTTP',async t=>{const f=await fixture(t);f.write('restored-runtime.json',Buffer.from('{}'));expectHold(await f.run(),'restore','RESTORE_BYTES_PIN_MISMATCH');assert.deepEqual(f.requests,[]);});
test('repinned physical-only runtime declaration blocks all HTTP',async t=>{const f=await fixture(t);const b=raw({status:'PHYSICAL_ONLY'});f.write('restored-runtime.json',b);f.cfg.restore.runtimeSha256=hash(b);f.repin();expectHold(await f.run(),'restore','RESTORE_RUNTIME_INCOMPLETE');assert.deepEqual(f.requests,[]);});
test('symlink, hardlink and nonprivate input fail before health',async t=>{const f=await fixture(t);const p=join(f.root,'manifest.json'),q=join(f.root,'copy');const b=readFileSync(p);f.write('copy',b);rmSync(p);symlinkSync(q,p);expectHold(await f.run(),'restore','INPUT_OR_READ_FAILED');rmSync(p);linkSync(q,p);expectHold(await f.run(),'restore','INPUT_OR_READ_FAILED');rmSync(p);f.write('manifest.json',b);chmodSync(p,0o644);expectHold(await f.run(),'restore','INPUT_OR_READ_FAILED');assert.deepEqual(f.requests,[]);});
test('nonloopback or credential-bearing origin is rejected before HTTP',async t=>{const f=await fixture(t);for(const origin of ['http://192.0.2.1:1234','http://user:pass@127.0.0.1:1234','http://127.0.0.1:1234/path']){f.cfg.origin=origin;f.repin();expectHold(await f.run(),'fixture','NON_LOOPBACK_TARGET');}assert.deepEqual(f.requests,[]);});
test('actual readiness failure holds even when liveness and receipts pass',async t=>{const f=await fixture(t,(q,s)=>{if(q.url.endsWith('/ready')){s.statusCode=503;s.end('down');return true;}});expectHold(await f.run(),'health','LOCAL_HEALTH_HOLD');assert.equal(f.requests.length,2);});
test('actual redirect is not followed and readiness holds',async t=>{const f=await fixture(t,(q,s)=>{if(q.url.endsWith('/ready')){s.writeHead(302,{location:'/unexpected'});s.end();return true;}});expectHold(await f.run(),'health','LOCAL_HEALTH_HOLD');assert.equal(f.requests.includes('/unexpected'),false);});
test('actual health timeout holds',async t=>{const f=await fixture(t,(q,s)=>{if(q.url.endsWith('/ready'))return true;});f.cfg.timeoutMs=100;f.repin();expectHold(await f.run(),'health','LOCAL_HEALTH_HOLD');});
test('post-probe mutation invalidates otherwise successful readiness',async t=>{const f=await fixture(t,(q,s,write)=>{if(q.url.endsWith('/ready'))write('restored-runtime.json',Buffer.from('{}'));});expectHold(await f.run(),'readback','FIXTURE_CHANGED');assert.equal(f.requests.length,2);});
test('oversized file and missing receipt are held before HTTP',async t=>{const f=await fixture(t);f.write('manifest.json',Buffer.alloc(128*1024+1));expectHold(await f.run(),'restore','INPUT_OR_READ_FAILED');rmSync(join(f.root,'manifest.json'));expectHold(await f.run(),'restore','INPUT_OR_READ_FAILED');assert.deepEqual(f.requests,[]);});
