import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import test from 'node:test';
import {createServer} from 'node:http';
import {fileURLToPath} from 'node:url';
import {probeLocalHealth,assessDeclaredBackupFreshness} from './local-health-probe.mjs';
const health=ready=>({status:'ok',...(ready?{database:'ok',documentStorage:'ok'}:{}),timestamp:new Date().toISOString()});
const send=(res,row,status=200)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(row));};
async function server(handler,work){
 const s=createServer(handler);await new Promise(resolve=>s.listen(0,'127.0.0.1',resolve));
 try{await work('http://127.0.0.1:'+s.address().port);}finally{s.closeAllConnections();await new Promise(resolve=>s.close(resolve));}
}
test('real disposable HTTP liveness and readiness pass separately',()=>server((req,res)=>send(res,health(req.url.endsWith('/ready'))),async origin=>{
 const result=await probeLocalHealth({origin});assert.equal(result.status,'LOCAL_HEALTH_PASS');assert.equal(result.productionAuthorized,false);
}));
test('database/storage readiness failure does not mislabel liveness',()=>server((req,res)=>req.url.endsWith('/ready')?send(res,{secret:'PRIVATE'},503):send(res,health(false)),async origin=>{
 const result=await probeLocalHealth({origin});assert.equal(result.status,'HOLD');assert.equal(result.liveness.ok,true);assert.equal(result.readiness.ok,false);assert.ok(!JSON.stringify(result).includes('PRIVATE'));
}));
test('rejects invalid shape, future clock and oversized payload',()=>server((req,res)=>req.url.endsWith('/ready')?send(res,{...health(true),timestamp:'2099-01-01T00:00:00.000Z'}):send(res,{...health(false),extra:'x'.repeat(5000)}),async origin=>{
 const result=await probeLocalHealth({origin});assert.equal(result.status,'HOLD');assert.equal(result.liveness.ok,false);assert.equal(result.readiness.ok,false);
}));
test('timeout and redirect fail closed',()=>server((req,res)=>{if(req.url.endsWith('/live')){res.writeHead(302,{location:'/api/v1/health/ready'});res.end();}else{res.writeHead(200,{'content-type':'application/json'});res.write('{');}},async origin=>{
 const result=await probeLocalHealth({origin,timeoutMs:100});assert.equal(result.status,'HOLD');assert.equal(result.readiness.code,'HEALTH_TIMEOUT');assert.equal(result.liveness.ok,false);
}));
test('non-loopback, credentials and unsafe target rejected before any network request',async()=>{
 for(const origin of ['https://example.invalid','http://localhost:1234','http://u:p@127.0.0.1:1234','http://127.0.0.1:1234/path'])assert.equal((await probeLocalHealth({origin})).liveness.code,'INVALID_LOCAL_TARGET');
});
test('24h declared backup freshness never substitutes for independent offsite proof',()=>{
 const now=Date.parse('2026-11-30T00:00:00.000Z'),r={capturedAt:'2026-11-29T00:00:00.000Z',encryptedSetVerified:true,offsiteCopyVerified:true};
 const result=assessDeclaredBackupFreshness(r,now);assert.equal(result.status,'DECLARED_FRESHNESS_ONLY');assert.equal(result.independentBackupVerified,false);
 assert.equal(assessDeclaredBackupFreshness(r,now+1).code,'BACKUP_DECLARED_CAPTURE_STALE');
 assert.equal(assessDeclaredBackupFreshness({...r,capturedAt:'2026-11-29T00:00:00Z'},now).status,'DECLARED_FRESHNESS_ONLY');
 assert.equal(assessDeclaredBackupFreshness({...r,capturedAt:'2026-11-29T08:00:00+08:00'},now).code,'BACKUP_RECEIPT_INVALID');
 assert.equal(assessDeclaredBackupFreshness({...r,offsiteCopyVerified:false},now).code,'BACKUP_DECLARATION_INCOMPLETE');
 assert.equal(assessDeclaredBackupFreshness({...r,capturedAt:'2027-01-01T00:00:00.000Z'},now).code,'BACKUP_RECEIPT_INVALID');
});

test('CLI reports health and a bounded optional backup declaration without treating it as verification',()=>server(
 (req,res)=>send(res,health(req.url.endsWith('/ready'))),
 async origin=>{
  async function run(input){
   const script=fileURLToPath(new URL('./local-health-probe.mjs',import.meta.url));
   const child=spawn(process.execPath,[script,origin,'--backup-declaration'],{stdio:['pipe','pipe','ignore']});
   let stdout='';child.stdout.setEncoding('utf8').on('data',chunk=>{stdout+=chunk;});
   child.stdin.end(JSON.stringify(input));
   const [exitCode]=await once(child,'close');
   assert(!stdout.includes('PRIVATE_MARKER'));
   return {exitCode,result:JSON.parse(stdout)};
  }
  const capturedAt=new Date(Date.now()-60000).toISOString().replace(/\.\d{3}Z$/u,'Z');
  const declaration={capturedAt,encryptedSetVerified:true,offsiteCopyVerified:true,details:'PRIVATE_MARKER'};
  const fresh=await run(declaration);
  assert.equal(fresh.exitCode,0);
  assert.equal(fresh.result.backup.status,'DECLARED_FRESHNESS_ONLY');
  assert.equal(fresh.result.backup.independentBackupVerified,false);
  const incomplete=await run({...declaration,offsiteCopyVerified:false});
  assert.equal(incomplete.exitCode,1);
  assert.equal(incomplete.result.readiness.ok,true);
  assert.equal(incomplete.result.backup.code,'BACKUP_DECLARATION_INCOMPLETE');
  const oversized=await run({...declaration,details:'PRIVATE_MARKER'.repeat(800)});
  assert.equal(oversized.exitCode,1);
  assert.equal(oversized.result.backup.code,'BACKUP_RECEIPT_INVALID');
 },
));

test('CLI emits a hold when a backup declaration stream stalls', {timeout:8000}, ()=>server(
 (req,res)=>send(res,health(req.url.endsWith('/ready'))),
 async origin=>{
  const script=fileURLToPath(new URL('./local-health-probe.mjs',import.meta.url));
  const child=spawn(process.execPath,[script,origin,'--backup-declaration'],{stdio:['pipe','pipe','ignore']});
  try{
   let stdout='';
   child.stdout.setEncoding('utf8').on('data',chunk=>{stdout+=chunk;});
   child.stdin.write('{"capturedAt":"PRIVATE_PARTIAL_INPUT');
   const [exitCode]=await once(child,'close');
   assert.equal(exitCode,1);
   assert.doesNotMatch(stdout,/PRIVATE_PARTIAL_INPUT/u);
   const result=JSON.parse(stdout);
   assert.equal(result.status,'HOLD');
   assert.equal(result.liveness.ok,true);
   assert.equal(result.readiness.ok,true);
   assert.equal(result.backup.code,'BACKUP_DECLARATION_TIMEOUT');
  }finally{
   child.stdin.destroy();
   if(child.exitCode===null)child.kill();
  }
 },
));

const release={commit:'a'.repeat(40),tree:'b'.repeat(40)};
test('R14 stamped readiness accepts only the exact optional release identity shape',()=>server((req,res)=>send(res,req.url.endsWith('/ready')?{...health(true),release}:health(false)),async origin=>{
 const result=await probeLocalHealth({origin});assert.deepEqual(result,{status:'LOCAL_HEALTH_PASS',liveness:{ok:true,code:'OK'},readiness:{ok:true,code:'OK'},productionAuthorized:false});
 // Shape compatibility is diagnostic, not verification against an independent pin.
 assert.equal(Object.hasOwn(result,'releaseIdentityVerified'),false);
}));
test('R14 malformed stamped readiness is rejected without exposing supplied fields',async()=>{
 for(const malformed of [null,[],true,'PRIVATE_MARKER',{}, {commit:release.commit}, {tree:release.tree}, {...release,commit:'A'.repeat(40)}, {...release,tree:'0'.repeat(39)}, {...release,tree:42}, {...release,commit:release.commit+'\n'}, {...release,extra:'PRIVATE_MARKER'}]){
  await server((req,res)=>send(res,req.url.endsWith('/ready')?{...health(true),release:malformed}:health(false)),async origin=>{
   const result=await probeLocalHealth({origin});assert.equal(result.status,'HOLD');assert.equal(result.liveness.ok,true);assert.equal(result.readiness.code,'HEALTH_RESPONSE_INVALID');assert.equal(result.productionAuthorized,false);assert.doesNotMatch(JSON.stringify(result),/PRIVATE_MARKER/);
  });
 }
});
test('R14 unknown top-level readiness fields or a release on liveness still fail closed',async()=>{
 await server((req,res)=>send(res,req.url.endsWith('/ready')?{...health(true),release,extra:'PRIVATE_MARKER'}:{...health(false),release}),async origin=>{
  const result=await probeLocalHealth({origin});assert.equal(result.status,'HOLD');assert.equal(result.liveness.code,'HEALTH_RESPONSE_INVALID');assert.equal(result.readiness.code,'HEALTH_RESPONSE_INVALID');assert.equal(result.productionAuthorized,false);
 });
});
test('R14 unstamped readiness and CLI output remain compatible',()=>server((req,res)=>send(res,health(req.url.endsWith('/ready'))),async origin=>{
 const child=spawn(process.execPath,[fileURLToPath(new URL('./local-health-probe.mjs',import.meta.url)),origin],{stdio:['ignore','pipe','ignore']});let stdout='';child.stdout.setEncoding('utf8').on('data',c=>stdout+=c);const [code]=await once(child,'close');assert.equal(code,0);assert.deepEqual(JSON.parse(stdout),{status:'LOCAL_HEALTH_PASS',liveness:{ok:true,code:'OK'},readiness:{ok:true,code:'OK'},productionAuthorized:false});
}));
