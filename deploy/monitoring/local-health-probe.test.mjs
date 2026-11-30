import assert from 'node:assert/strict';
import test from 'node:test';
import {createServer} from 'node:http';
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
 assert.equal(assessDeclaredBackupFreshness({...r,offsiteCopyVerified:false},now).code,'BACKUP_DECLARATION_INCOMPLETE');
 assert.equal(assessDeclaredBackupFreshness({...r,capturedAt:'2027-01-01T00:00:00.000Z'},now).code,'BACKUP_RECEIPT_INVALID');
});
